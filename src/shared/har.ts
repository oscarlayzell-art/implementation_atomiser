// Opening a file in the panel: a HAR a customer sends, or a log the Atomiser saved. A HAR becomes
// the same log the tab's watcher builds, so the same checks read it. It holds the network side
// only: page requests, DY's requests and their answers, headers and cookies (unless it was saved
// sanitized). What happened inside the page (when the context was set, consent, which tags the
// page added) isn't in it, so the checks that need it stay unknown and say why.

import { keepForDy } from '../checks/csp.ts';
import { API_KINDS, compactApiNote, MAX_API_RESPONSE } from './api.ts';
import { decodeText, parseSetCookie, queryParams, type SetCookie } from './decode.ts';
import { classifyDyUrl, isDyName } from './dy.ts';
import { findDyIds, mayHoldDyId } from './dyids.ts';
import { hash53 } from './hash.ts';
import { headOf } from './html-head.ts';
import type { CookieChangeEntry, CookieInfo, DyRequestEntry, LogEntry, NoteEntry, PageEntry, SiteSetCookieEntry } from './log.ts';
import { hostOf, hostOnSite, isIpOrLocal, siteOf } from './site.ts';

/** What the panel says about an opened file. */
export interface FileSummary {
  kind: 'har' | 'log';
  /** The tool that saved it: "Chrome", "Firefox 133.0", "Implementation Atomiser 0.5.0"… */
  savedBy: string;
  site: string | null;
  /** Page loads in it. */
  pages: number;
  /** Requests in a HAR (all of them), entries in a saved log. */
  requests: number;
  /** DY's requests kept in the log. */
  dyRequests: number;
  /** A HAR saved without cookies: Chrome's default "sanitized" export drops Cookie and Set-Cookie. */
  noCookies: boolean;
  /** A HAR saved without the answers' content, so Choose answers can't be read. */
  noContent: boolean;
  first: number | null;
  last: number | null;
}

export type FileResult = { ok: true; log: LogEntry[]; summary: FileSummary } | { ok: false; error: string };

/** Bigger files would hold the panel up for long, or run it out of memory. */
export const MAX_FILE_BYTES = 200 * 1024 * 1024;

interface HarHeader {
  name: string;
  value: string;
}

interface HarCookie {
  name: string;
  value: string;
  path?: string;
  domain?: string;
  expires?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
}

interface HarEntry {
  startedDateTime: string;
  time?: number;
  pageref?: string;
  _resourceType?: string;
  _fromCache?: string;
  _initiator?: { type?: string };
  request: {
    method: string;
    url: string;
    headers?: HarHeader[];
    cookies?: HarCookie[];
    postData?: { mimeType?: string; text?: string; params?: Array<{ name: string; value?: string }> };
  };
  response?: {
    status?: number;
    headers?: HarHeader[];
    cookies?: HarCookie[];
    content?: { size?: number; mimeType?: string; text?: string; encoding?: string };
    redirectURL?: string;
    bodySize?: number;
    _error?: string | null;
    _transferSize?: number;
  };
  timings?: Record<string, number>;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function headers(list: HarHeader[] | undefined, name: string): string[] {
  return (list ?? []).filter((h) => typeof h?.name === 'string' && h.name.toLowerCase() === name).map((h) => String(h.value ?? ''));
}

/** Cookie names a request sent: its Cookie header, else the cookies the HAR lists for it. */
function sentNames(e: HarEntry): string[] {
  const fromHeader = headers(e.request.headers, 'cookie')
    .flatMap((v) => v.split(';'))
    .map((c) => c.split('=')[0].trim())
    .filter(Boolean);
  return fromHeader.length ? fromHeader : (e.request.cookies ?? []).map((c) => String(c?.name ?? '')).filter(Boolean);
}

/** The cookies a response set: its Set-Cookie headers, else the cookies the HAR lists for it. */
function setCookiesOf(e: HarEntry): SetCookie[] {
  const raw = headers(e.response?.headers, 'set-cookie').flatMap((v) => v.split('\n'));
  if (raw.length) return raw.map(parseSetCookie).filter((c): c is SetCookie => !!c);
  return (e.response?.cookies ?? [])
    .filter((c) => typeof c?.name === 'string' && c.name)
    .map((c) => ({
      name: c.name,
      value: String(c.value ?? ''),
      ...(c.domain ? { domain: c.domain } : {}),
      ...(c.path ? { path: c.path } : {}),
      ...(c.expires ? { expires: c.expires } : {}),
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
      ...(c.sameSite ? { sameSite: c.sameSite } : {}),
    }));
}

/** The text a response carried, decoded from base64 when the HAR stored it that way. */
function contentText(e: HarEntry): string | null {
  const c = e.response?.content;
  if (!c || typeof c.text !== 'string') return null;
  if (c.encoding !== 'base64') return c.text;
  try {
    const bin = atob(c.text);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

/** The body a request sent, as text, or null for none. */
function postText(e: HarEntry): string | null {
  const p = e.request.postData;
  if (!p) return null;
  if (typeof p.text === 'string') return p.text;
  if (Array.isArray(p.params) && p.params.length) return new URLSearchParams(p.params.map((x) => [String(x.name), String(x.value ?? '')])).toString();
  return null;
}

/** What the browser fetched it as: Sec-Fetch-Dest, which Chrome and Firefox send on every request. */
function destOf(e: HarEntry): string | null {
  return headers(e.request.headers, 'sec-fetch-dest')[0]?.toLowerCase() ?? null;
}

/**
 * A request for a page in the tab itself, not a frame inside it. Sec-Fetch-Dest says so when the
 * HAR kept it; without it, a document Chrome didn't load for another document (a frame is loaded
 * by its parent's parser), or an HTML answer that a page of the HAR is named after.
 */
function isPageRequest(e: HarEntry, pageUrls: Set<string>): boolean {
  if (e.request.method !== 'GET' && e.request.method !== 'POST') return false;
  if (!hostOf(e.request.url)) return false;
  const dest = destOf(e);
  if (dest) return dest === 'document';
  if (e._resourceType) return e._resourceType === 'document' && e._initiator?.type !== 'parser';
  const mime = e.response?.content?.mimeType ?? '';
  return /text\/html/i.test(mime) && pageUrls.has(e.request.url);
}

/** 'prefetch' or 'prerender' when the browser asked for the page ahead of a click. */
function aheadOf(e: HarEntry): 'prefetch' | 'prerender' | null {
  const purpose = [...headers(e.request.headers, 'sec-purpose'), ...headers(e.request.headers, 'purpose')].join(';').toLowerCase();
  if (!purpose.includes('prefetch')) return null;
  return purpose.includes('prerender') ? 'prerender' : 'prefetch';
}

/** webRequest's name for what kind of request it was, as the live log keeps it. */
function typeOf(e: HarEntry): string {
  const t = (e._resourceType ?? '').toLowerCase();
  if (t === 'xhr' || t === 'fetch') return 'xmlhttprequest';
  if (t === 'document') return 'main_frame';
  if (t === 'eventsource' || t === 'preflight' || t === 'manifest' || t === 'signed-exchange' || t === 'texttrack' || t === 'wasm') return 'other';
  if (t) return t;
  const dest = destOf(e);
  if (dest === 'script' || dest === 'image' || dest === 'style' || dest === 'font') return dest === 'style' ? 'stylesheet' : dest;
  if (dest === 'document') return 'main_frame';
  return dest === 'empty' ? 'xmlhttprequest' : 'other';
}

/** When the answer's headers arrived: the request's start plus every phase up to the first byte. */
function headersAt(e: HarEntry, t: number): number {
  const tm = e.timings ?? {};
  let ms = 0;
  for (const k of ['blocked', 'dns', 'connect', 'send', 'wait']) if (typeof tm[k] === 'number' && tm[k] > 0) ms += tm[k];
  return t + ms;
}

function locationOf(e: HarEntry): string | null {
  const to = e.response?.redirectURL || headers(e.response?.headers, 'location')[0];
  if (!to) return null;
  try {
    return new URL(to, e.request.url).href;
  } catch {
    return null;
  }
}

function savedByOf(creator: unknown): string {
  const c = obj(creator);
  const name = typeof c?.name === 'string' ? c.name : '';
  const version = typeof c?.version === 'string' ? c.version : '';
  // Chrome's DevTools sign their HARs as WebInspector, with WebKit's version.
  if (name === 'WebInspector') return 'Chrome';
  return [name, version].filter(Boolean).join(' ') || 'an unknown tool';
}

/** chrome.cookies' names for SameSite. */
function sameSiteOf(v: string | undefined): string {
  const m = (v ?? '').toLowerCase();
  return m === 'strict' ? 'strict' : m === 'lax' ? 'lax' : m === 'none' ? 'no_restriction' : 'unspecified';
}

/** A cookie's path when Set-Cookie gives none: the request path up to its last slash. */
function defaultPath(url: string): string {
  try {
    const p = new URL(url).pathname;
    const cut = p.lastIndexOf('/');
    return cut > 0 ? p.slice(0, cut) : '/';
  } catch {
    return '/';
  }
}

/** The cookie a Set-Cookie header left in the browser, as chrome.cookies would describe it. */
function cookieFromHeader(c: SetCookie, url: string, t: number): { cookie: CookieInfo; removed: boolean } {
  const host = (hostOf(url) ?? '').toLowerCase();
  let exp: number | undefined;
  if (c.maxAge !== undefined && !Number.isNaN(c.maxAge)) exp = t / 1000 + c.maxAge;
  else if (c.expires) {
    const x = Date.parse(c.expires);
    if (!Number.isNaN(x)) exp = x / 1000;
  }
  return {
    cookie: {
      name: c.name,
      value: c.value,
      domain: c.domain ? `.${c.domain.replace(/^\./, '').toLowerCase()}` : host,
      path: c.path?.startsWith('/') ? c.path : defaultPath(url),
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: sameSiteOf(c.sameSite),
      session: exp === undefined,
      ...(exp !== undefined ? { expirationDate: exp } : {}),
    },
    removed: exp !== undefined && exp * 1000 <= t,
  };
}

/** DY's cookies a request to the site carried, by name, from its Cookie header or the HAR's list. */
function sentPairs(e: HarEntry): Array<[string, string]> {
  const header = headers(e.request.headers, 'cookie').flatMap((v) => v.split(';'));
  const pairs: Array<[string, string]> = header.length
    ? header.map((c) => {
      const eq = c.indexOf('=');
      return (eq < 0 ? [c.trim(), ''] : [c.slice(0, eq).trim(), c.slice(eq + 1).trim()]) as [string, string];
    })
    : (e.request.cookies ?? []).map((c) => [String(c?.name ?? ''), String(c?.value ?? '')] as [string, string]);
  return pairs.filter(([name]) => name && isDyName(name));
}

/**
 * The site's DY cookies over the visit, as cookie changes: each Set-Cookie from the site's
 * servers, and each new value a request to the site sent that no Set-Cookie explains (a script
 * wrote it, or it was there before the HAR began), with only its name and value known.
 */
class CookieJar {
  private jar = new Map<string, CookieInfo>();
  private out: LogEntry[];
  constructor(out: LogEntry[]) {
    this.out = out;
  }

  private key(c: CookieInfo): string {
    return `${c.name}|${c.domain.replace(/^\./, '')}|${c.path}`;
  }

  set(cookies: SetCookie[], url: string, t: number): void {
    for (const c of cookies) {
      const { cookie, removed } = cookieFromHeader(c, url, t);
      const had = this.jar.get(this.key(cookie));
      if (removed && !had) continue;
      if (removed) this.jar.delete(this.key(cookie));
      else this.jar.set(this.key(cookie), cookie);
      const change: CookieChangeEntry = { k: 'cookie-change', t, cookie, removed, cause: removed ? 'expired_overwrite' : 'explicit' };
      this.out.push(change);
    }
  }

  sent(e: HarEntry, t: number): void {
    const host = hostOf(e.request.url);
    if (!host) return;
    for (const [name, value] of sentPairs(e)) {
      const copies = [...this.jar.values()].filter((c) => c.name === name);
      if (copies.some((c) => c.value === value)) continue;
      const like = copies.find((c) => c.domain.startsWith('.')) ?? copies[0];
      const site = siteOf(host);
      const cookie: CookieInfo = {
        name,
        value,
        domain: like?.domain ?? (isIpOrLocal(site) ? host : `.${site}`),
        path: like?.path ?? '/',
        secure: false,
        httpOnly: false,
        sameSite: 'unspecified',
        session: true,
        unknown: true,
      };
      this.jar.set(this.key(cookie), cookie);
      // Just before the request that first carried it: it was set at some point before then.
      this.out.push({ k: 'cookie-change', t: t - 1, cookie, removed: false, cause: 'har' });
    }
  }
}

/** As the watcher: at most this many of the site's answers per page, and this much of each. */
const MAX_ANSWERS = 300;
const MAX_SCANNED = 2 * 1024 * 1024;

/**
 * DY decision and slot IDs in the page's HTML and in the site's own answers to the page's fetch
 * and XHR calls, as the watcher and the page scan find them: a sign of Choose on the customer's
 * server. Each ID once per page.
 */
class IdScan {
  private seen = new Set<string>();
  private answers = 0;
  private out: LogEntry[];
  constructor(out: LogEntry[]) {
    this.out = out;
  }

  /** A new page: a new document, as the watcher starts again on each. */
  reset(): void {
    this.seen.clear();
    this.answers = 0;
  }

  scan(text: string, t: number, pageUrl: string, source: 'page' | 'response', url: string): void {
    if (source === 'response' && this.answers++ >= MAX_ANSWERS) return;
    if (!mayHoldDyId(text)) return;
    const found = findDyIds(text.length > MAX_SCANNED ? text.slice(0, MAX_SCANNED) : text, 200).filter((x) => !this.seen.has(x.hash));
    if (!found.length) return;
    for (const x of found) this.seen.add(x.hash);
    if (source === 'page') {
      for (let i = 0; i < found.length; i += 100) {
        this.out.push({ k: 'note', t, url: pageUrl, kind: 'dy-ids', data: { source: 'page', how: 'html', items: found.slice(i, i + 100).map((x) => ({ ...x, where: 'the page’s HTML' })) } });
      }
      return;
    }
    let where = url;
    try {
      const u = new URL(url);
      where = u.origin + u.pathname;
    } catch {
      // keep it as it was
    }
    this.out.push({ k: 'note', t, url: pageUrl, kind: 'dy-ids', data: { source: 'response', url: where, items: found.slice(0, 100) } });
  }
}

/** A fetch or XHR answer the watcher would have read: JSON, HTML or text. */
function scannableAnswer(e: HarEntry): boolean {
  const type = (e._resourceType ?? '').toLowerCase();
  const mime = e.response?.content?.mimeType ?? '';
  if (type) return (type === 'xhr' || type === 'fetch') && (!mime || /json|html|text|javascript/i.test(mime));
  return /json/i.test(mime);
}

/** Turn a HAR (parsed JSON) into the log the checks read. */
export function logFromHar(file: unknown): FileResult {
  const har = obj(obj(file)?.log);
  if (!har || !Array.isArray(har.entries)) return { ok: false, error: 'This isn’t a HAR file: it has no list of requests.' };
  const all = (har.entries as unknown[])
    .map((x, i) => ({ e: x as HarEntry, i, t: Date.parse(String(obj(x)?.startedDateTime ?? '')) }))
    .filter(({ e, t }) => Number.isFinite(t) && typeof obj(e?.request)?.url === 'string' && typeof obj(e?.request)?.method === 'string')
    .sort((a, b) => a.t - b.t || a.i - b.i);
  if (!all.length) return { ok: false, error: 'This HAR file holds no requests.' };
  const pageUrls = new Set(((har.pages as unknown[]) ?? []).map((p) => String(obj(p)?.title ?? '')));
  // When each of the HAR's pages started and its DOMContentLoaded fired (Chrome keeps one per page load).
  const pageTimes = new Map<string, { start: number; contentLoad: number }>();
  for (const p of (har.pages as unknown[]) ?? []) {
    const o = obj(p);
    const start = Date.parse(String(o?.startedDateTime ?? ''));
    const contentLoad = Number(obj(o?.pageTimings)?.onContentLoad);
    if (typeof o?.id === 'string' && Number.isFinite(start)) pageTimes.set(o.id, { start, contentLoad: Number.isFinite(contentLoad) ? contentLoad : -1 });
  }
  // When the last request ended. A loop, not a spread: a HAR can hold more requests than a call takes arguments.
  const harEnd = all.reduce((m, x) => Math.max(m, x.t + (typeof x.e.time === 'number' && x.e.time > 0 ? x.e.time : 0)), all[0].t);
  // Each tab's page loads, in order. A DOMContentLoaded after the tab's next page load, or after the
  // HAR ends, is a time the HAR got wrong (Playwright stamps a tab's pages when the tab closes).
  const docStarts = new Map<string, number[]>();
  for (const { e, t } of all) {
    if (!e.pageref || aheadOf(e) || !isPageRequest(e, pageUrls)) continue;
    const list = docStarts.get(e.pageref);
    if (list) list.push(t);
    else docStarts.set(e.pageref, [t]);
  }

  const log: LogEntry[] = [];
  const jar = new CookieJar(log);
  const ids = new IdScan(log);
  let page: PageEntry | null = null;
  let redirectTo: string | null = null;
  let anyCookie = false;
  let anyContent = false;
  let dyCount = 0;
  let pages = 0;

  for (const { e, i, t } of all) {
    const url = e.request.url;
    const id = `har:${i}`;
    if (headers(e.request.headers, 'cookie').length || (e.request.cookies ?? []).length || headers(e.response?.headers, 'set-cookie').length || (e.response?.cookies ?? []).length) anyCookie = true;
    if (typeof e.response?.content?.text === 'string' && e.response.content.text.length) anyContent = true;
    const status = typeof e.response?.status === 'number' ? e.response.status : 0;

    if (isPageRequest(e, pageUrls)) {
      const ahead = aheadOf(e);
      const sent = sentNames(e).filter(isDyName);
      const csp = {
        enforce: headers(e.response?.headers, 'content-security-policy').flatMap(keepForDy),
        report: headers(e.response?.headers, 'content-security-policy-report-only').flatMap(keepForDy),
      };
      if (page && redirectTo === url && !ahead) {
        // The server redirected the page: one page load, the first URL kept.
        page.redirectedFrom ??= page.url;
        page.url = url;
        page.sentDyCookies = sent;
        page.csp = csp;
      } else {
        const next: PageEntry = { k: 'page', t, id, url, sentDyCookies: sent, csp, from: 'har', ...(ahead ? { speculative: ahead } : {}) };
        log.push(next);
        if (!ahead) {
          page = next;
          pages++;
          ids.reset();
        }
      }
      redirectTo = status >= 300 && status < 400 && !ahead ? locationOf(e) : null;
      if (!ahead) jar.sent(e, t);
      const dyCookies = setCookiesOf(e).filter((c) => isDyName(c.name));
      if (dyCookies.length) {
        log.push(siteSet(e, t, ahead ? 'prefetch' : 'main_frame', status, dyCookies));
        if (!ahead) jar.set(dyCookies, url, headersAt(e, t));
      }
      if (!ahead && page) {
        const readyBy = (e.pageref ? docStarts.get(e.pageref)?.find((s) => s > t) : undefined) ?? harEnd;
        htmlNotes(log, e, t, page, pageTimes, ids, readyBy);
      }
      continue;
    }

    const info = classifyDyUrl(url);
    if (info) {
      if (e.request.method === 'OPTIONS' || e._resourceType === 'preflight') continue;
      dyCount++;
      const text = postText(e);
      const sent = sentNames(e);
      const cookies = setCookiesOf(e);
      const error = e.response?._error || (status === 0 ? 'net::ERR_FAILED' : undefined);
      const length = Number(headers(e.response?.headers, 'content-length')[0]);
      const bytes = length > 0 ? length : (e.response?.bodySize ?? 0) > 0 ? e.response!.bodySize! : 0;
      const entry: DyRequestEntry = {
        k: 'dy',
        t,
        id,
        url,
        method: e.request.method,
        kind: info.kind,
        host: info.host,
        path: info.path,
        region: info.region,
        type: typeOf(e),
        params: queryParams(url),
        body: text === null ? null : decodeText(text),
        ...(text !== null && API_KINDS.has(info.kind) ? { bodyHash: hash53(text) } : {}),
        ...(sent.length ? { sentCookies: sent } : {}),
        ...(status > 0 ? { status } : {}),
        ...(e._fromCache ? { fromCache: true } : {}),
        ...(error ? { error } : {}),
        ...(typeof e.time === 'number' && e.time >= 0 ? { tEnd: t + e.time } : {}),
        ...(cookies.length ? { setCookies: cookies } : {}),
        ...((info.kind === 'script-dynamic' || info.kind === 'script-static') && bytes > 0 ? { bytes } : {}),
      };
      log.push(entry);
      // The answer to an Experience API call, as the watcher would have read it in the page.
      const answer = API_KINDS.has(info.kind) ? contentText(e) : null;
      if (answer !== null && (answer || status < 200 || status >= 300)) {
        const note: NoteEntry = {
          k: 'note',
          t: entry.tEnd ?? t,
          url: page?.url ?? url,
          kind: (e._resourceType ?? '').toLowerCase() === 'xhr' ? 'xhr-response' : 'fetch-response',
          data: compactApiNote({
            url,
            method: e.request.method,
            status,
            ...(typeof e.time === 'number' ? { ms: Math.round(e.time) } : {}),
            body: answer.length > MAX_API_RESPONSE ? answer.slice(0, MAX_API_RESPONSE) : answer,
            bytes: answer.length,
            ...(answer.length > MAX_API_RESPONSE ? { cut: true } : {}),
            ...(text !== null ? { reqHash: hash53(text), reqBytes: text.length } : {}),
          }),
        };
        log.push(note);
      }
      continue;
    }

    // The site's own requests: the DY cookies they carried, and those their answers set (such as
    // _dyid_server). Only on the page's own site, as the tab's log keeps them.
    if (!page) continue;
    const host = hostOf(url);
    const pageHost = hostOf(page.url);
    if (!host || !pageHost || !hostOnSite(host, siteOf(pageHost))) continue;
    jar.sent(e, t);
    if (status >= 200 && status < 300 && scannableAnswer(e)) {
      const answer = contentText(e);
      if (answer) ids.scan(answer, t + Math.max(0, e.time ?? 0), page.url, 'response', url);
    }
    const dyCookies = setCookiesOf(e).filter((c) => isDyName(c.name));
    if (!dyCookies.length) continue;
    log.push(siteSet(e, t, typeOf(e), status, dyCookies));
    jar.set(dyCookies, url, headersAt(e, t));
  }

  log.sort((a, b) => a.t - b.t);
  const firstPage = log.find((x): x is PageEntry => x.k === 'page');
  const host = firstPage ? hostOf(firstPage.url) : null;
  return {
    ok: true,
    log,
    summary: {
      kind: 'har',
      savedBy: savedByOf(har.creator),
      site: host ? siteOf(host) : null,
      pages,
      requests: all.length,
      dyRequests: dyCount,
      noCookies: !anyCookie,
      noContent: !anyContent,
      first: all[0].t,
      last: harEnd,
    },
  };
}

/**
 * What the page's HTML says about DY's snippet, as notes like the watcher's: DY's script tags and
 * preconnects as the server sent them, and the head's layout when the HTML was parsed. Marked as
 * the HTML only (html: true), since tags a script adds later aren't in it.
 */
function htmlNotes(log: LogEntry[], e: HarEntry, t: number, page: PageEntry, pageTimes: Map<string, { start: number; contentLoad: number }>, ids: IdScan, readyBy: number): void {
  const status = e.response?.status ?? 0;
  if (status < 200 || status >= 300 || !/html/i.test(e.response?.content?.mimeType ?? '')) return;
  const html = contentText(e);
  if (!html) return;
  const h = headOf(html, e.request.url);
  const arrived = headersAt(e, t) + 1;
  for (const s of h.scripts) {
    log.push({
      k: 'note', t: arrived, url: page.url, kind: 'script-tag',
      data: { src: s.src, async: s.async, defer: s.defer, asyncAttr: s.async, deferAttr: s.defer, type: s.type, inHead: s.inHead, headIndex: s.headIndex, headCount: s.headCount, insertedBy: null },
    });
  }
  for (const l of h.dyLinks) log.push({ k: 'note', t: arrived, url: page.url, kind: 'link', data: { rel: l.rel, href: l.href, inHead: l.inHead } });
  const p = e.pageref ? pageTimes.get(e.pageref) : undefined;
  const ready = p && p.contentLoad > 0 && Math.abs(p.start - t) < 1000 && p.start + p.contentLoad <= readyBy ? p.start + p.contentLoad : t + Math.max(0, e.time ?? 0);
  const csp = h.csp.flatMap(keepForDy).slice(0, 4);
  log.push({
    k: 'note', t: Math.max(ready, arrived), url: page.url, kind: 'dom-ready',
    data: {
      head: { count: h.count, dy: h.dy, links: h.links, context: h.context, consent: h.consent, ...(h.count <= 400 ? { kinds: h.kinds } : {}) },
      page: { lang: h.lang ?? '', breadcrumb: [], ...(csp.length ? { csp } : {}) },
      html: true,
    },
  });
  // The IDs the server wrote into the page, as the page scan finds them once the page is ready.
  ids.scan(html, Math.max(ready, arrived), page.url, 'page', e.request.url);
}

function siteSet(e: HarEntry, t: number, type: string, status: number, cookies: SetCookie[]): SiteSetCookieEntry {
  return { k: 'site-set-cookie', t: headersAt(e, t), url: e.request.url, type, ...(status ? { status } : {}), cookies };
}

/** A log the Atomiser saved (Download log), as it was exported. */
export function logFromExport(file: unknown): FileResult {
  const f = obj(file);
  if (!f || !Array.isArray(f.entries)) return { ok: false, error: 'This isn’t a log the Atomiser saved.' };
  const log = (f.entries as unknown[]).filter((e): e is LogEntry => {
    const o = obj(e);
    return !!o && typeof o.k === 'string' && typeof o.t === 'number' && Number.isFinite(o.t);
  });
  if (!log.length) return { ok: false, error: 'This log holds no entries.' };
  const firstPage = log.find((x): x is PageEntry => x.k === 'page');
  const url = firstPage?.url ?? (typeof f.url === 'string' ? f.url : null);
  const host = url ? hostOf(url) : null;
  return {
    ok: true,
    log,
    summary: {
      kind: 'log',
      savedBy: [typeof f.tool === 'string' ? f.tool : 'Implementation Atomiser', typeof f.version === 'string' ? f.version : ''].filter(Boolean).join(' '),
      site: host ? siteOf(host) : null,
      pages: log.filter((e) => e.k === 'page' && !e.speculative).length,
      requests: log.length,
      dyRequests: log.filter((e) => e.k === 'dy').length,
      noCookies: false,
      noContent: false,
      // A loop, not a spread: a long log has more entries than a call can take as arguments.
      first: log.reduce((m, e) => Math.min(m, e.t), Infinity),
      last: log.reduce((m, e) => Math.max(m, e.t), -Infinity),
    },
  };
}

/** Read an opened file's text: a HAR, or a log the Atomiser saved. */
export function openFile(text: string): FileResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'This file isn’t JSON, so it can’t be a HAR or a saved log.' };
  }
  const o = obj(parsed);
  if (obj(o?.log) && Array.isArray(obj(o?.log)?.entries)) return logFromHar(parsed);
  if (o && Array.isArray(o.entries)) return logFromExport(parsed);
  return { ok: false, error: 'This file is neither a HAR nor a log the Atomiser saved.' };
}
