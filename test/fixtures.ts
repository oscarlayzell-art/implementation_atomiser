// Crafted logs for the check tests: one page load as DY's guidance says, with a knob for each
// rule a check looks at. Every value here is made up.

import { classifyDyUrl } from '../src/shared/dy.ts';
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
      if (tag.insertedBy !== 'absent') data.insertedBy = tag.insertedBy ?? null;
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

function jsonBody(value: unknown) {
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
