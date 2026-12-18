// Crafted logs for the check tests: one page load as DY's guidance says, with a knob for each
// rule a check looks at. Every value here is made up.

import { compactApiNote } from '../src/shared/api.ts';
import { classifyDyUrl } from '../src/shared/dy.ts';
import { readDyId } from '../src/shared/dyids.ts';
import { hash53 } from '../src/shared/hash.ts';
import type { CookieInfo, DyRequestEntry, LogEntry, NoteEntry, PageEntry } from '../src/shared/log.ts';

export const T0 = Date.parse('2026-12-10T12:00:00Z');
export const SITE = 'https://www.example.com';
export const SECTION = '9876543';
export const DYN = `https://cdn-eu.dynamicyield.com/api/${SECTION}/api_dynamic.js`;
export const STAT = `https://cdn-eu.dynamicyield.com/api/${SECTION}/api_static.js`;
export const DYID = '1234567890123456789';
export const YEAR_S = 31556926;
const PRECONNECTS = ['cdn-eu', 'st-eu', 'rcom-eu'].map((h) => `https://${h}.dynamicyield.com/`);

let ids = 0;

export function page(t: number, url = `${SITE}/`, sentDyCookies: string[] = []): PageEntry {
  return { k: 'page', t, id: `p${++ids}`, url, sentDyCookies };
}

export function note(t: number, kind: string, data: unknown, url = `${SITE}/`): NoteEntry {
  return { k: 'note', t, url, kind, data };
}

export function req(t: number, url: string, extra: Partial<DyRequestEntry> = {}): DyRequestEntry {
  const info = classifyDyUrl(url)!;
  return {
    k: 'dy', t, id: `r${++ids}`, url, method: 'GET', kind: info.kind, host: info.host, path: info.path, region: info.region,
    type: 'script', params: {}, body: null, ...extra,
  };
}

export function cookie(name: string, value: string, extra: Partial<CookieInfo> = {}): CookieInfo {
  return {
    name, value, domain: '.example.com', path: '/', secure: true, httpOnly: false, sameSite: 'lax', session: false,
    expirationDate: (T0 + 365 * 86_400_000) / 1000, ...extra,
  };
}

export interface LoadOptions {
  t0?: number;
  url?: string;
  /** Cookie names the page request sent. */
  sent?: string[];
  watcher?: boolean;
  files?: Array<'dynamic' | 'static'>;
  dynamicUrl?: string;
  staticUrl?: string;
  tag?: Partial<Record<'async' | 'defer' | 'asyncAttr' | 'deferAttr' | 'inHead', boolean>> & { insertedBy?: string[] | null | 'absent' };
  twice?: boolean;
  /** Who added the second copy of api_dynamic.js (with twice), when not the same as the first. */
  twiceBy?: string[] | null;
  /** The second copy ran too (with twice). */
  twiceRan?: boolean;
  /** The request for api_dynamic.js failed with this error. */
  blocked?: string;
  /** Scripts came from the memory cache: no request, only resource timing. */
  memory?: boolean;
  preconnects?: string[];
  /** Head index of the first preconnect; scripts sit at 4 and 5. */
  preconnectIndex?: number;
  headCount?: number;
  /** ms from the start; null for none. */
  contextAt?: number | null;
  contextBy?: string;
  contextValue?: unknown;
  consentAt?: number | null;
  consentValue?: unknown;
  consentBy?: string;
  hasDYO?: boolean;
  storage?: { local: string[]; session: string[]; ids?: Record<string, string> };
  /** Extra entries, at ms from the start. */
  extra?: Array<(t0: number) => LogEntry>;
}

/** One page load. Scripts run at +90 ms (api_dynamic.js) and +130 ms (api_static.js). */
export function load(o: LoadOptions = {}): LogEntry[] {
  const t0 = o.t0 ?? T0;
  const url = o.url ?? `${SITE}/`;
  const at = (ms: number) => t0 + ms;
  const files = o.files ?? ['dynamic', 'static'];
  const dyn = o.dynamicUrl ?? DYN;
  const stat = o.staticUrl ?? STAT;
  const out: LogEntry[] = [page(t0, url, o.sent ?? [])];
  const watcher = o.watcher ?? true;
  if (watcher) out.push(note(at(5), 'start', { timeOrigin: t0, readyState: 'loading', referrer: '' }, url));
  const pre = o.preconnects ?? PRECONNECTS;
  if (watcher) for (const href of pre) out.push(note(at(10), 'link', { rel: 'preconnect', href, inHead: true }, url));
  if (watcher && o.consentAt !== null) {
    out.push(note(at(o.consentAt ?? 15), 'consent', { value: o.consentValue ?? { accepted: true }, by: [o.consentBy ?? `${url}:11:3`], script: { src: null, inHead: true } }, url));
  }
  if (watcher && o.contextAt !== null) {
    out.push(note(at(o.contextAt ?? 20), 'context', { value: o.contextValue ?? { type: 'HOMEPAGE' }, by: [o.contextBy ?? `${url}:12:5`], script: { src: null, inHead: true } }, url));
  }
  const tag = o.tag ?? {};
  const scriptUrls = files.map((f) => (f === 'dynamic' ? dyn : stat));
  scriptUrls.forEach((src, i) => {
    const copies = o.twice && i === 0 ? 2 : 1;
    for (let c = 0; c < copies; c++) {
      if (!watcher) continue;
      const data: Record<string, unknown> = {
        src, async: tag.async ?? false, defer: tag.defer ?? false, asyncAttr: tag.asyncAttr ?? false, deferAttr: tag.deferAttr ?? false,
        type: '', inHead: tag.inHead ?? true, headIndex: 4 + i, headCount: 5 + i,
      };
      if (tag.insertedBy !== 'absent') data.insertedBy = c === 1 && o.twiceBy !== undefined ? o.twiceBy : (tag.insertedBy ?? null);
      if (tag.insertedBy === 'absent') { delete data.asyncAttr; delete data.deferAttr; }
      out.push(note(at(30 + i), 'script-tag', data, url));
    }
    const failed = i === 0 && o.blocked;
    if (o.memory) {
      if (watcher) out.push(note(at(400), 'resource', { url: src, initiatorType: 'script', startTime: 25, responseEnd: 25, duration: 0, transferSize: 0, encodedBodySize: 0, decodedBodySize: 0 }, url));
    } else {
      out.push(req(at(32 + i), src, failed ? { error: o.blocked, tEnd: at(40) } : { status: 200, tEnd: at(80 + 40 * i), bytes: i ? 90_000 : 3_000 }));
    }
    if (watcher) out.push(note(at(failed ? 41 : 90 + 40 * i), failed ? 'script-error' : 'script-load', { src }, url));
    if (watcher && o.twice && o.twiceRan && i === 0) out.push(note(at(95), 'script-load', { src }, url));
  });
  if (files.length && !o.blocked) out.push(req(at(200), 'https://async-px-eu.dynamicyield.com/uia?sec=' + SECTION, { type: 'xmlhttprequest', status: 200, tEnd: at(240) }));
  if (watcher) {
    const p = o.preconnectIndex ?? 1;
    out.push(note(at(300), 'dom-ready', {
      head: {
        count: o.headCount ?? 30,
        dy: scriptUrls.map((src, i) => ({ src, index: 4 + i })),
        links: pre.map((href, i) => ({ rel: 'preconnect', href, index: p + i })),
        context: 3,
        consent: 2,
      },
    }, url));
    out.push(note(at(500), 'load', {
      hasDY: files.length > 0 && !o.blocked, hasDYO: o.hasDYO ?? (files.length > 0 && !o.blocked), dyKeys: [],
      storage: o.storage ?? { local: ['_dy_device'], session: ['_dyaud_sess'] },
    }, url));
  }
  for (const f of o.extra ?? []) out.push(f(t0));
  return out;
}

/** The page response's Set-Cookie for _dyid_server, as DY's guidance says, and the change it makes. */
export function serverSets(t: number, value = DYID, attrs = `Max-Age=${YEAR_S}; Domain=.example.com; Path=/; Secure`, url = `${SITE}/`): LogEntry[] {
  const c: Record<string, unknown> = { name: '_dyid_server', value, secure: /secure/i.test(attrs), httpOnly: false };
  for (const part of attrs.split(';')) {
    const [k, v] = part.split('=').map((s) => s.trim());
    if (/^max-age$/i.test(k)) c.maxAge = Number(v);
    if (/^domain$/i.test(k)) c.domain = v;
    if (/^path$/i.test(k)) c.path = v;
    if (/^expires$/i.test(k)) c.expires = v;
  }
  const maxAge = c.maxAge as number | undefined;
  const removed = maxAge !== undefined && maxAge <= 0;
  return [
    { k: 'site-set-cookie', t, url, type: 'main_frame', status: 200, cookies: [c as never] },
    {
      k: 'cookie-change', t: t + 3, removed, cause: removed ? 'explicit' : 'explicit',
      cookie: cookie('_dyid_server', value, {
        domain: (c.domain as string | undefined) ?? 'www.example.com', path: (c.path as string | undefined) ?? '/', secure: !!c.secure,
        session: maxAge === undefined && !c.expires, expirationDate: maxAge === undefined ? undefined : (t + maxAge * 1000) / 1000,
      }),
    },
  ];
}

/** A script's document.cookie write, and the change it makes. */
export function scriptWrites(t: number, raw: string, by: string, url = `${SITE}/`): LogEntry[] {
  const [first] = raw.split(';');
  const [name, value] = first.split('=');
  const maxAge = /max-age=(-?\d+)/i.exec(raw)?.[1];
  const domain = /domain=([^;]+)/i.exec(raw)?.[1]?.trim();
  return [
    note(t, 'cookie-write', { raw, by: [by] }, url),
    {
      k: 'cookie-change', t: t + 2, removed: false, cause: 'explicit',
      cookie: cookie(name.trim(), value.trim(), {
        domain: domain ?? 'www.example.com', secure: /secure/i.test(raw),
        session: !maxAge, expirationDate: maxAge ? (t + Number(maxAge) * 1000) / 1000 : undefined,
      }),
    },
  ];
}

export function snapshot(t: number, cookies: CookieInfo[]): LogEntry {
  return { k: 'cookies', t, url: `${SITE}/`, cookies };
}

const PX = 'https://async-px-eu.dynamicyield.com';

export function jsonBody(value: unknown) {
  const text = JSON.stringify(value);
  return { format: 'json' as const, value, text, bytes: text.length, truncated: false };
}

/** A uia page view carrying a context, as DY's script posts it. */
export function uia(t: number, ctx: unknown, url = `${SITE}/`): DyRequestEntry {
  return req(t, `${PX}/uia?cnst=1&sec=${SECTION}`, { method: 'POST', type: 'xmlhttprequest', status: 200, tEnd: t + 40, body: jsonBody({ ctx, url, title: 'Example' }) });
}

/** A dpx event as DY's script beacons it: props travel as a JSON string. */
export function dpx(t: number, name: string, props: Record<string, unknown> | null, url = `${SITE}/`): DyRequestEntry {
  return req(t, `${PX}/dpx?cnst=1`, { method: 'POST', type: 'ping', status: 200, tEnd: t + 30, body: jsonBody({ name, url, props: props === null ? undefined : JSON.stringify(props) }) });
}

/** A context change found by the watcher's poll (an in-place change, its caller unseen). */
export function ctxSeen(t: number, value: unknown, since: number, url = `${SITE}/`): NoteEntry {
  return note(t, 'context-changed', { value, how: 'seen', since }, url);
}

// ---- Experience API calls -----------------------------------------------------------------------

export const CHOOSE_URL = 'https://direct.dy-api.eu/v2/serve/user/choose';
export const ENGAGEMENT_URL = 'https://direct-collect.dy-api.eu/v2/collect/user/engagement';
export const SESSION = 'sess-0001';

export interface Ids {
  dyid?: string;
  dyid_server?: string;
  session?: string;
  /** user.active_consent_accepted: true unless given; null leaves it out. */
  consent?: boolean | null;
}

/** The IDs a returning visitor's calls send, from their cookies. */
export const IDS: Ids = { dyid: DYID, dyid_server: DYID, session: SESSION };

function idBody(ids: Ids | null): Record<string, unknown> {
  const consent = ids && 'consent' in ids ? ids.consent : true;
  const user: Record<string, unknown> = consent === null || consent === undefined ? {} : { active_consent_accepted: consent };
  if (ids?.dyid) user.dyid = ids.dyid;
  if (ids?.dyid_server) user.dyid_server = ids.dyid_server;
  return ids?.session ? { user, session: { dy: ids.session } } : { user };
}

export function decision(name: string, decisionId: string, variation = 'Variation B', id = 1000001): Record<string, unknown> {
  return {
    id, name, type: 'DECISION', decisionId, groups: [],
    variations: [{ id: 2000001, payload: { type: 'CUSTOM_JSON', data: { title: 'Hello' } }, analyticsMetadata: { campaignId: id, campaignName: name, variationId: 2000001, variationName: variation } }],
  };
}

export function recs(name: string, decisionId: string, slots: Array<[string, string]>, id = 1000002): Record<string, unknown> {
  return {
    id, name, type: 'RECS_DECISION', decisionId, groups: [],
    variations: [{ id: 2000002, payload: { type: 'RECS', data: { custom: {}, slots: slots.map(([sku, slotId]) => ({ sku, slotId, productData: { name: `Product ${sku}` } })) } } }],
  };
}

export function noDecision(name: string, id = 1000003): Record<string, unknown> {
  return { id, name, type: 'NO_DECISION', groups: [], variations: [] };
}

export function answer(choices: unknown[], cookies: Array<{ name: string; value: string; maxAge: number }> = []): Record<string, unknown> {
  return { choices, cookies };
}

export interface ChooseCall {
  ids?: Ids | null;
  names?: string[];
  pageType?: string;
  pageData?: string[];
  answer?: unknown;
  status?: number;
  /** ms the call took. */
  ms?: number;
  /** Leave out the body fingerprints, as builds before 0.3.0 did. */
  noHash?: boolean;
  /** The answer as a build before 0.3.0 kept it: cut at 32 KB, not read into api. */
  cutAt?: number;
  url?: string;
}

/** A Choose call: Chrome's request entry, and the answer the page watcher saw (trimmed as the background does). */
export function choose(t: number, o: ChooseCall = {}): LogEntry[] {
  const body = {
    ...idBody(o.ids === undefined ? IDS : o.ids),
    context: { page: { type: o.pageType ?? 'HOMEPAGE', data: o.pageData ?? [], location: o.url ?? `${SITE}/`, locale: 'en_GB' }, device: { userAgent: 'test' } },
    selector: { names: o.names ?? ['Hero banner'] },
  };
  const text = JSON.stringify(body);
  const ms = o.ms ?? 80;
  const hash = o.noHash ? undefined : hash53(text);
  const request = req(t, CHOOSE_URL, { method: 'POST', type: 'xmlhttprequest', status: o.status ?? 200, tEnd: t + ms, body: jsonBody(body), ...(hash ? { bodyHash: hash } : {}) });
  const reply = JSON.stringify(o.answer ?? answer([decision('Hero banner', 'dec-1')]));
  const raw = { url: CHOOSE_URL, method: 'POST', status: o.status ?? 200, ms, body: o.cutAt ? `${reply.slice(0, o.cutAt)}… (cut)` : reply, ...(hash ? { reqHash: hash, reqBytes: text.length, bytes: reply.length } : {}) };
  const data = o.cutAt ? raw : compactApiNote(raw);
  return [request, note(t + ms + 2, 'fetch-response', data, o.url ?? `${SITE}/`)];
}

/** An Engagement call reporting these engagements, answered 204. */
export function engagement(t: number, engagements: unknown[], ids: Ids | null = IDS): DyRequestEntry {
  const body = { ...idBody(ids), engagements };
  return req(t, ENGAGEMENT_URL, { method: 'POST', type: 'xmlhttprequest', status: 204, tEnd: t + 30, body: jsonBody(body), bodyHash: hash53(JSON.stringify(body)) });
}

/** A cookie Chrome saw change, with the life it was set with. */
export function cookieChange(t: number, name: string, value: string, maxAgeS: number | null): LogEntry {
  return {
    k: 'cookie-change', t, removed: false, cause: 'explicit',
    cookie: cookie(name, value, maxAgeS === null ? { session: true, expirationDate: undefined } : { expirationDate: (t + maxAgeS * 1000) / 1000 }),
  };
}

// ---- DY's decision and slot IDs, made up in their shape ------------------------------------------

/** MessagePack for the values DY's IDs hold: nil, booleans, small integers, strings, arrays and maps. */
export function pack(v: unknown): Uint8Array {
  const out: number[] = [];
  const put = (x: unknown): void => {
    if (x === null || x === undefined) out.push(0xc0);
    else if (x === true || x === false) out.push(x ? 0xc3 : 0xc2);
    else if (typeof x === 'number') {
      if (Number.isInteger(x) && x >= 0 && x < 128) out.push(x);
      else if (Number.isInteger(x) && x < 0 && x >= -32) out.push(0x100 + x);
      else if (Number.isInteger(x) && x >= 0 && x < 2 ** 32) out.push(0xce, (x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255);
      else throw new Error(`pack: ${x}`);
    } else if (typeof x === 'string') {
      const b = Buffer.from(x, 'utf8');
      if (b.length < 32) out.push(0xa0 | b.length);
      else out.push(0xd9, b.length);
      out.push(...b);
    } else if (Array.isArray(x)) {
      out.push(0x90 | x.length);
      x.forEach(put);
    } else {
      const entries = Object.entries(x as Record<string, unknown>);
      out.push(0x80 | entries.length);
      for (const [k, val] of entries) {
        put(k);
        put(val);
      }
    }
  };
  put(v);
  return Uint8Array.from(out);
}

/** A decision ID in DY's shape: 13 values, the variation IDs sixth. The contents are made up. */
export function decisionIdFor(variations: number[], seed = 1): string {
  return Buffer.from(pack([`-424242424242424242${seed % 10}`, 1000000 + seed, '100000000', 3, [], variations, '12345', null, `${'f'.repeat(31)}${seed % 10}`, '1111111111111111111', null, null, null])).toString('base64');
}

/** A slot ID in DY's shape: 10 values with the SKU sixth, then '*', then its decision's ID. */
export function slotIdFor(sku: string, decisionId: string, slot = 1): string {
  const head = Buffer.from(pack([{ type: 'PRODUCT', data: [sku], lng: 'en_GB', location: `${SITE}/` }, slot, 2, true, 4, sku, 6, 7, 8, null])).toString('base64');
  return `${head}*${decisionId}`;
}

/** The watcher's note of DY IDs found in the page (or, with source 'response', in a site answer). */
export function idsNote(t: number, ids: string[], where: string, source: 'page' | 'response' = 'page', answerUrl = `${SITE}/api/recs`): NoteEntry {
  const items = ids.map((id) => ({ ...readDyId(id)!, where, attr: 'data-dy' }));
  return note(t, 'dy-ids', source === 'page' ? { source, how: 'dom-ready', items } : { source, url: answerUrl, items });
}

/** A click the TAM made, with the DY IDs of the content it landed in. */
export function userClick(
  t: number,
  text: string,
  dy?: { hashes: string[]; decisions: string[]; count: number; where: string; slot?: { id: string; sku: string | null } },
  url = `${SITE}/`,
  attrs?: Record<string, string>,
): NoteEntry {
  return note(t, 'user-click', { selector: '#clicked', tag: 'button', text, ...(attrs ? { attrs } : {}), ...(dy ? { dy } : {}) }, url);
}
