// One line for each log entry, as the panel shows it. Pure functions, so they're tested in Node.

import { daysToExpiry, type SetCookie } from '../shared/decode.ts';
import { DY_HOSTS, classifyDyUrl, sectionIdFromScriptUrl, regionOfSection, tagOf, type Region } from '../shared/dy.ts';
import type { CookieInfo, DyRequestEntry, LogEntry } from '../shared/log.ts';

export type TagStyle = 'dpx' | 'uia' | 'api' | 'click' | 'plain';

export interface Summary {
  tag: string;
  style: TagStyle;
  text: string;
  sub?: string;
}

function fileOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.split('/').filter(Boolean).pop() ?? u.hostname;
  } catch {
    return url;
  }
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + (u.search.length > 1 ? u.search.slice(0, 60) + (u.search.length > 60 ? '…' : '') : '');
  } catch {
    return url;
  }
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Look through a decoded body for a likely event name, as dpx may carry it under one of these keys. */
export function guessEventName(value: unknown, depth = 0): string | null {
  if (depth > 4) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = guessEventName(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const o = obj(value);
  if (!o) return null;
  for (const key of ['dyType', 'eventName', 'name', 'event', 'type']) {
    const v = o[key];
    if (typeof v === 'string' && v.length < 80) return v;
  }
  for (const v of Object.values(o)) {
    const found = guessEventName(v, depth + 1);
    if (found) return found;
  }
  return null;
}

/** What a Choose request asked for, from its JSON body. */
export function describeChoose(body: unknown): string {
  const o = obj(body);
  if (!o) return 'Choose';
  const names = (obj(o.selector)?.names as unknown[] | undefined) ?? [];
  const page = obj(obj(o.context)?.page);
  const user = obj(o.user) ?? {};
  const session = obj(o.session) ?? {};
  const ids = [
    user.dyid ? 'dyid' : null,
    user.dyid_server ? 'dyid_server' : null,
    session.dy ? 'session dy' : null,
  ].filter(Boolean);
  const parts = [
    `${names.length} selector${names.length === 1 ? '' : 's'}`,
    page?.type ? String(page.type) : null,
    ids.length ? `sent ${ids.join(', ')}` : 'sent no IDs',
  ].filter(Boolean);
  return `Choose: ${parts.join(' · ')}`;
}

/** What a /batch beacon carried: counts of each item type, such as imp ×9. */
export function describeBatch(body: unknown): string {
  const data = obj(body)?.data;
  if (!Array.isArray(data) || !data.length) return 'Batch';
  const counts = new Map<string, number>();
  for (const item of data) {
    const type = String(obj(item)?.type ?? '?');
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return `Batch: ${[...counts].map(([t, n]) => `${t} ×${n}`).join(', ')}`;
}

/** What a /var beacon reported: its type (t) and the experience and variation it names. */
export function describeVar(body: unknown): string {
  const o = obj(body);
  if (!o) return 'Engagement with DY content';
  let variations = '';
  try {
    const va = typeof o.va === 'string' ? JSON.parse(o.va) : o.va;
    variations = Array.isArray(va) ? va.join(', ') : '';
  } catch {
    variations = String(o.va ?? '');
  }
  const parts = [o.e ? `experience ${String(o.e)}` : null, variations ? `variation ${variations}` : null].filter(Boolean);
  return `var${o.t ? ` ${String(o.t)}` : ''}${parts.length ? `: ${parts.join(', ')}` : ''}`;
}

/** What an /imp beacon reported: how many experiences it lists. */
export function describeImp(body: unknown): string {
  const o = obj(body);
  let exps: unknown = o?.exps;
  try {
    if (typeof exps === 'string') exps = JSON.parse(exps);
  } catch {
    exps = null;
  }
  return Array.isArray(exps) ? `imp: ${exps.length} experience${exps.length === 1 ? '' : 's'}` : 'Engagement with monitored content';
}

/** What an Engagement request reported, from its JSON body. */
export function describeEngagement(body: unknown): string {
  const list = obj(body)?.engagements;
  if (!Array.isArray(list) || !list.length) return 'Engagement';
  const types = list.map((x) => String(obj(x)?.type ?? '?'));
  return `Engagement: ${types.join(', ')}`;
}

/** A cookie's remaining life in words: 30 min, 5 h, 365 days. */
export function lifeLabel(ms: number): string {
  if (ms <= 0) return 'expired';
  const min = ms / 60000;
  if (min < 90) return `${Math.max(1, Math.round(min))} min`;
  const hours = min / 60;
  if (hours < 48) return `${Math.round(hours)} h`;
  return `${Math.round(hours / 24)} days`;
}

function cookieLine(c: SetCookie, now: number): string {
  const days = daysToExpiry(c, now);
  const bits = [c.secure ? 'Secure' : 'not Secure', days === null ? 'session' : lifeLabel(days * 86400000)];
  if (c.domain) bits.push(c.domain);
  return `${c.name} (${bits.join(', ')})`;
}

const API_KINDS = new Set<string>(['choose', 'engagement-api', 'collect-api', 'api-other']);

const RESPONSE_TYPE: Record<string, string> = {
  main_frame: 'page response',
  sub_frame: 'frame response',
  xmlhttprequest: 'XHR or fetch response',
  script: 'script response',
  image: 'image response',
  ping: 'beacon response',
  other: 'response',
};

function dyRequest(e: DyRequestEntry): Summary {
  const tag = tagOf(e.kind);
  const style: TagStyle = e.kind === 'event' ? 'dpx' : e.kind === 'pageview' ? 'uia' : API_KINDS.has(e.kind) ? 'api' : 'plain';
  const status = e.error ? e.error : e.status ? `${e.status}` : 'pending';
  const ms = e.tEnd ? ` · ${Math.round(e.tEnd - e.t)} ms` : '';
  let text: string;
  switch (e.kind) {
    case 'pageview': text = 'Page view'; break;
    case 'event': {
      const name = guessEventName(e.body?.value) ?? guessEventName(e.params);
      text = name ? `Event ${name}` : 'Event';
      break;
    }
    case 'choose': text = describeChoose(e.body?.value); break;
    case 'engagement-api': text = describeEngagement(e.body?.value); break;
    case 'engagement': text = describeVar(e.body?.value); break;
    case 'monitored': text = describeImp(e.body?.value); break;
    case 'batch': text = describeBatch(e.body?.value); break;
    case 'script-dynamic':
    case 'script-static': text = `${fileOf(e.url)}${e.fromCache ? ' (from cache)' : ''}`; break;
    case 'recommend': text = 'Recommendations'; break;
    case 'script-data': text = 'Script data'; break;
    default: text = `${e.method} ${e.host}`;
  }
  return { tag, style, text, sub: `${e.method} ${e.host}${pathOf(e.url).slice(0, 80)} · ${status}${ms}` };
}

function storedCookieLine(c: CookieInfo, now: number): string {
  const life = c.session || !c.expirationDate ? 'session' : lifeLabel(c.expirationDate * 1000 - now);
  return `${c.name} ${c.secure ? 'Secure' : 'not Secure'}, ${life}`;
}

export function summarize(e: LogEntry, now = Date.now()): Summary {
  switch (e.k) {
    case 'page':
      return {
        tag: 'page',
        style: 'plain',
        text: e.redirectedFrom ? `Page load, redirected from ${pathOf(e.redirectedFrom)}` : 'Page load',
        sub: e.sentDyCookies.length ? `sent ${e.sentDyCookies.join(', ')}` : 'sent no DY cookies',
      };
    case 'dy':
      return dyRequest(e);
    case 'site-set-cookie':
      return {
        tag: 'set-cookie',
        style: 'plain',
        text: `Site's server set ${e.cookies.map((c) => cookieLine(c, now)).join('; ')}`,
        sub: `${RESPONSE_TYPE[e.type] ?? e.type} ${pathOf(e.url)}`,
      };
    case 'cookies':
      return {
        tag: 'cookies',
        style: 'plain',
        text: e.cookies.length ? `DY cookies now: ${e.cookies.map((c) => c.name).join(', ')}` : 'No DY cookies on this page',
        sub: e.cookies.length ? e.cookies.map((c) => storedCookieLine(c, now)).join(' · ') : undefined,
      };
    case 'cookie-change':
      return {
        tag: 'cookie',
        style: 'plain',
        text: `${e.cookie.name} ${e.removed ? 'removed' : 'set'}${e.removed ? '' : e.cookie.secure ? ', Secure' : ', not Secure'}`,
        sub: [
          e.cause === 'explicit' ? null : e.cause,
          e.removed ? null : e.cookie.expirationDate ? `${lifeLabel(e.cookie.expirationDate * 1000 - now)} left` : 'session',
        ].filter(Boolean).join(' · ') || undefined,
      };
    case 'note':
      return noteSummary(e.kind, e.data, e.url);
  }
}

/**
 * Who made a change, from a stack URL such as https://cdn.example.com/app.js:12:5.
 * The page's own inline scripts show up as the page URL.
 */
export function callerLabel(stackUrl: string, pageUrl: string): string {
  const m = /^(.*?):(\d+):\d+$/.exec(stackUrl);
  const url = m ? m[1] : stackUrl;
  const line = m ? m[2] : null;
  const strip = (u: string) => u.split('#')[0];
  if (strip(url) === strip(pageUrl)) return `by an inline script${line ? ` (line ${line})` : ''}`;
  const file = fileOf(url);
  const host = hostOf(url);
  const pageHost = hostOf(pageUrl);
  return `by ${file}${host !== pageHost ? ` from ${host}` : ''}${line ? ` (line ${line})` : ''}`;
}

function noteSummary(kind: string, data: unknown, pageUrl: string): Summary {
  const d = obj(data) ?? {};
  const by = Array.isArray(d.by) && d.by.length ? callerLabel(String(d.by[0]), pageUrl) : undefined;
  switch (kind) {
    case 'start': return { tag: 'watch', style: 'plain', text: 'Watcher started before the page scripts' };
    case 'dy-object': return { tag: 'DY', style: 'plain', text: `DY object ${String(d.how ?? 'set')}`, sub: by };
    case 'context': {
      const v = obj(d.value);
      const data = Array.isArray(v?.data) ? (v?.data as unknown[]).join(', ') : '';
      return { tag: 'context', style: 'uia', text: `Context set: ${String(v?.type ?? '?')}${data ? ` [${data}]` : ''}`, sub: by };
    }
    case 'context-changed': {
      const v = obj(d.value);
      return { tag: 'context', style: 'uia', text: `Context changed in place: ${String(v?.type ?? '?')}` };
    }
    case 'consent':
    case 'consent-changed':
      return { tag: 'consent', style: 'plain', text: `Consent set: ${JSON.stringify(d.value)}`, sub: by };
    case 'script-tag': {
      const where = d.inHead ? `in head, ${Number(d.headIndex) + 1} of ${String(d.headCount)}` : 'not in head';
      const how = d.async ? 'async' : d.defer ? 'defer' : 'sync';
      return { tag: 'script', style: 'plain', text: `${fileOf(String(d.src))} tag added (${where}, ${how})`, sub: String(d.src) };
    }
    case 'script-load': return { tag: 'script', style: 'plain', text: `${fileOf(String(d.src))} loaded` };
    case 'script-error': return { tag: 'script', style: 'plain', text: `${fileOf(String(d.src))} failed to load` };
    case 'link': return { tag: 'link', style: 'plain', text: `${String(d.rel)} to ${hostOf(String(d.href))}` };
    case 'resource': {
      // A script that took no time and no bytes came from the browser's memory cache, which
      // Chrome's request log never sees: this note is then its only record.
      const cached = d.initiatorType === 'script' && Number(d.duration ?? Number(d.responseEnd) - Number(d.startTime)) < 1 && Number(d.transferSize) === 0;
      return {
        tag: 'timing',
        style: 'plain',
        text: `${fileOf(String(d.url))} ${cached ? 'came from the memory cache' : 'timing'}`,
        sub: `${String(d.initiatorType)} · ${String(d.startTime)}–${String(d.responseEnd)} ms · ${hostOf(String(d.url))}`,
      };
    }
    case 'fetch':
    case 'xhr':
    case 'beacon': return { tag: kind, style: 'plain', text: `${String(d.method ?? 'POST')} ${hostOf(String(d.url))}${pathOf(String(d.url))}`, sub: d.body ? String(d.body).slice(0, 120) : undefined };
    case 'fetch-response':
    case 'xhr-response': return { tag: 'response', style: 'plain', text: describeResponse(d), sub: `${String(d.status)} from ${hostOf(String(d.url))}${d.ms !== undefined ? ` in ${String(d.ms)} ms` : ''}` };
    case 'fetch-error': return { tag: 'fetch', style: 'plain', text: `Failed: ${String(d.error)}` };
    case 'cookie-write': return { tag: 'cookie', style: 'plain', text: `Script wrote ${String(d.raw).split(';')[0].split('=')[0]}`, sub: by ?? String(d.raw).slice(0, 120) };
    case 'url-change': return { tag: 'url', style: 'plain', text: `URL changed (${String(d.how)})`, sub: String(d.url) };
    case 'dom-ready': return { tag: 'page', style: 'plain', text: 'DOM ready' };
    case 'load': return { tag: 'page', style: 'plain', text: `Page loaded${d.hasDY ? '' : ', no DY object'}${d.hasDYO ? ', DYO present' : ''}` };
    case 'user-click': return { tag: 'you', style: 'click', text: `You clicked ${clickName(d)}`, sub: d.selector ? String(d.selector) : 'no unique selector' };
    case 'click-test':
      return {
        tag: 'script',
        style: 'click',
        text: d.found ? `Scripted click on ${clickName(d)}${d.shown === false ? ' (hidden element)' : ''}` : `Scripted click: nothing matches ${String(d.selector)}`,
        sub: d.error ? String(d.error) : String(d.selector ?? ''),
      };
    default: return { tag: kind, style: 'plain', text: JSON.stringify(data).slice(0, 120) };
  }
}

function clickName(d: Record<string, unknown>): string {
  const text = String(d.text ?? '').trim();
  return `${String(d.tag ?? 'element')}${text ? ` "${text}"` : ''}`;
}

/** What a response the page received said, as far as the spike can tell. */
export function describeResponse(d: Record<string, unknown>): string {
  const url = String(d.url ?? '');
  const info = classifyDyUrl(url);
  const label = info ? KIND_LABEL[info.kind] ?? 'DY' : 'Response';
  let parsed: unknown = null;
  try {
    parsed = typeof d.body === 'string' && d.body ? JSON.parse(d.body) : null;
  } catch {
    parsed = null;
  }
  const o = obj(parsed);
  if (info?.kind === 'choose' && o) {
    const choices = Array.isArray(o.choices) ? (o.choices as unknown[]).map((c) => obj(c) ?? {}) : [];
    const cookies = Array.isArray(o.cookies) ? (o.cookies as unknown[]).map((c) => String(obj(c)?.name ?? '?')) : [];
    const names = choices.map((c) => String(c.name ?? '?'));
    const parts = [`${choices.length} choice${choices.length === 1 ? '' : 's'}${names.length ? ` (${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''})` : ''}`];
    parts.push(cookies.length ? `cookies to set: ${cookies.join(', ')}` : 'no cookies to set');
    return `Choose answered: ${parts.join(' · ')}`;
  }
  return `${label} answered${typeof d.body === 'string' && d.body ? '' : ' with no body'}`;
}

const KIND_LABEL: Partial<Record<string, string>> = {
  choose: 'Choose',
  'engagement-api': 'Engagement',
  'collect-api': 'Collect',
  event: 'dpx',
  pageview: 'uia',
  engagement: 'var',
  recommend: 'Recommendations',
};

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/**
 * Rows the view leaves out because webRequest already logged the same request: timing notes for
 * known DY hosts, and (outside Page notes) the watcher's copy of each fetch, XHR and beacon.
 */
export function isNoise(e: LogEntry, inNotesView = false): boolean {
  if (e.k !== 'note') return false;
  const url = String(obj(e.data)?.url ?? '');
  const known = (DY_HOSTS as readonly string[]).includes(hostOf(url));
  if (e.kind === 'resource') return known;
  if (e.kind === 'fetch' || e.kind === 'xhr' || e.kind === 'beacon') return known && !inNotesView;
  // An empty answer adds nothing to the request row above it.
  if (e.kind === 'fetch-response' || e.kind === 'xhr-response') return known && !inNotesView && !obj(e.data)?.body;
  return false;
}

export interface PageFacts {
  sectionId: string | null;
  region: Region | null;
  scripts: string[];
  context: string | null;
  /** Data centres of the DY hosts this page called. */
  hostRegions: Region[];
  pageviews: number;
  events: number;
  chooses: number;
  /** The page's dpx events by name, in the order first seen, such as [['Add to Cart', 3]]. */
  eventNames: Array<[string, number]>;
}

/** Quick facts for one page load, shown above the log. */
export function pageFacts(entries: LogEntry[]): PageFacts {
  const facts: PageFacts = { sectionId: null, region: null, scripts: [], context: null, hostRegions: [], pageviews: 0, events: 0, chooses: 0, eventNames: [] };
  const names = new Map<string, number>();
  for (const e of entries) {
    if (e.k === 'dy') {
      if (!facts.hostRegions.includes(e.region)) facts.hostRegions.push(e.region);
      if (e.kind === 'script-dynamic' || e.kind === 'script-static') {
        facts.sectionId ??= sectionIdFromScriptUrl(e.url);
        const f = fileOf(e.url);
        if (!facts.scripts.includes(f)) facts.scripts.push(f);
      }
      if (e.kind === 'pageview') facts.pageviews++;
      if (e.kind === 'event') {
        facts.events++;
        const name = guessEventName(e.body?.value) ?? guessEventName(e.params) ?? 'unnamed';
        names.set(name, (names.get(name) ?? 0) + 1);
      }
      if (e.kind === 'choose') facts.chooses++;
    } else if (e.k === 'note') {
      const d = obj(e.data);
      if (e.kind === 'script-tag') {
        // Chrome's request log misses scripts served from the memory cache; the tag is always seen.
        const src = String(d?.src ?? '');
        facts.sectionId ??= sectionIdFromScriptUrl(src);
        const info = classifyDyUrl(src);
        if (info && (info.kind === 'script-dynamic' || info.kind === 'script-static') && !facts.scripts.includes(fileOf(src))) facts.scripts.push(fileOf(src));
      }
      if ((e.kind === 'context' || e.kind === 'context-changed') && obj(d?.value)?.type) facts.context = String(obj(d?.value)?.type);
    }
  }
  facts.region = facts.sectionId ? regionOfSection(facts.sectionId) : null;
  facts.eventNames = [...names];
  return facts;
}
