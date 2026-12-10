// The per-tab log. Every part writes plain JSON entries; the checks (milestone 1 on) and the
// panel only ever read this log, so a log built from a HAR file runs through the same code.

import type { DecodedBody, Params, SetCookie } from './decode.ts';
import type { Region, RequestKind } from './dy.ts';

/** A page load started in the tab (a main-frame request). */
export interface PageEntry {
  k: 'page';
  t: number;
  /** webRequest's request ID, so the page's Cookie header can be added once it is sent. */
  id?: string;
  url: string;
  /** The URL first asked for, when the server redirected the page. */
  redirectedFrom?: string;
  /** DY cookie names the browser sent with the page request. */
  sentDyCookies: string[];
}

/** A request to a DY host, seen by Chrome's webRequest API. */
export interface DyRequestEntry {
  k: 'dy';
  t: number;
  id: string;
  url: string;
  method: string;
  kind: RequestKind;
  host: string;
  path: string;
  region: Region;
  type: string;
  params: Params;
  body: DecodedBody | null;
  /** Names of cookies sent to DY's host (DY's own third-party cookies, if any). */
  sentCookies?: string[];
  status?: number;
  fromCache?: boolean;
  error?: string;
  tEnd?: number;
  setCookies?: SetCookie[];
  /** Bytes sent, from Content-Length (DY's scripts only). */
  bytes?: number;
}

/** A response from the customer's own site that set DY cookies. */
export interface SiteSetCookieEntry {
  k: 'site-set-cookie';
  t: number;
  url: string;
  type: string;
  status?: number;
  cookies: SetCookie[];
}

export interface CookieInfo {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: string;
  session: boolean;
  /** Seconds since the epoch. */
  expirationDate?: number;
}

/** The DY cookies on the page, read once the page has loaded. */
export interface CookieSnapshotEntry {
  k: 'cookies';
  t: number;
  url: string;
  cookies: CookieInfo[];
}

/** One DY cookie changed in the browser's cookie store. */
export interface CookieChangeEntry {
  k: 'cookie-change';
  t: number;
  cookie: CookieInfo;
  removed: boolean;
  cause: string;
}

/** What the page watcher saw inside the page. */
export interface NoteEntry {
  k: 'note';
  t: number;
  url: string;
  kind: string;
  data: unknown;
}

export type LogEntry =
  | PageEntry
  | DyRequestEntry
  | SiteSetCookieEntry
  | CookieSnapshotEntry
  | CookieChangeEntry
  | NoteEntry;

export const MAX_ENTRIES = 3000;

export function logKey(tabId: number): string {
  return `log:${tabId}`;
}

/** Append entries, keeping the newest MAX_ENTRIES. */
export function appendEntries(log: LogEntry[], add: LogEntry[], max = MAX_ENTRIES): LogEntry[] {
  const next = log.concat(add);
  return next.length > max ? next.slice(next.length - max) : next;
}

/**
 * Merge later facts (status, end time, cookies sent) into the entry with the same request ID.
 * A page whose URL changes was redirected by the server: the first URL is kept as redirectedFrom.
 */
export function patchEntry(log: LogEntry[], id: string, patch: Record<string, unknown>): boolean {
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if ((e.k === 'dy' || e.k === 'page') && e.id === id) {
      if (e.k === 'page' && typeof patch.url === 'string' && patch.url !== e.url) e.redirectedFrom ??= e.url;
      Object.assign(e, patch);
      return true;
    }
  }
  return false;
}

/** Split the log into page loads, the way the panel and the checks read it. */
export interface PageGroup {
  page: PageEntry | null;
  entries: LogEntry[];
}

/** How long after a new page starts a beacon from the page before it can still arrive. */
export const UNLOAD_WINDOW_MS = 5000;

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** The page a DY request says it was sent from: dpx bodies carry url, batch bodies md.rurl. */
export function sentFromUrl(e: LogEntry): string | null {
  if (e.k !== 'dy') return null;
  const v = obj(e.body?.value);
  if (!v) return null;
  if (typeof v.url === 'string') return v.url;
  const rurl = obj(v.md)?.rurl;
  return typeof rurl === 'string' ? rurl : null;
}

function sameUrl(a: string, b: string): boolean {
  return a.split('#')[0] === b.split('#')[0];
}

/** Origin and path, without the query: a page that changes its query (sort, filters) is the same page. */
function samePath(a: string, b: string): boolean {
  const key = (u: string) => {
    try {
      const x = new URL(u);
      return x.origin + x.pathname;
    } catch {
      return u.split(/[?#]/)[0];
    }
  };
  return key(a) === key(b);
}

/** Every URL a page load had: the one it loaded, and each one a single-page site moved to. */
function urlsOf(g: PageGroup): string[] {
  const out = g.page ? [g.page.url] : [];
  for (const e of g.entries) {
    if (e.k === 'note' && e.kind === 'url-change') {
      const url = obj(e.data)?.url;
      if (typeof url === 'string') out.push(url);
    }
  }
  return out;
}

/** Whether a URL belongs to a page load: exactly, else by its path. */
function isFrom(url: string, g: PageGroup): boolean {
  const urls = urlsOf(g);
  return urls.some((u) => sameUrl(url, u)) || urls.some((u) => samePath(url, u));
}

export function groupByPage(log: LogEntry[]): PageGroup[] {
  const groups: PageGroup[] = [];
  let current: PageGroup = { page: null, entries: [] };
  const sorted = [...log].sort((a, b) => a.t - b.t);
  for (const e of sorted) {
    if (e.k === 'page') {
      if (current.page || current.entries.length) groups.push(current);
      current = { page: e, entries: [] };
    } else {
      current.entries.push(e);
    }
  }
  if (current.page || current.entries.length) groups.push(current);

  // Leaving a page, DY sends its last events (such as a click on a product tile) as beacons that
  // land after the next page has started. Their body names the page they came from: put them there,
  // looking back past a page request Chrome replaced before it loaded.
  for (let i = 1; i < groups.length; i++) {
    const cur = groups[i];
    if (!cur.page) continue;
    const stay: LogEntry[] = [];
    for (const e of cur.entries) {
      const from = e.t - cur.page.t < UNLOAD_WINDOW_MS ? sentFromUrl(e) : null;
      let home: PageGroup | null = null;
      if (from && !isFrom(from, cur)) {
        for (let j = i - 1; j >= 0; j--) {
          const prev = groups[j];
          if (!prev.page) break;
          if (isFrom(from, prev)) {
            home = prev;
            break;
          }
          // Look further back only past a page the watcher never saw start.
          if (prev.entries.some((x) => x.k === 'note' && x.kind === 'start')) break;
        }
      }
      if (home) home.entries.push(e);
      else stay.push(e);
    }
    cur.entries = stay;
  }
  return groups;
}

/** Milliseconds from the start of the page load, as shown in the log. */
export function sinceStart(e: LogEntry, page: PageEntry | null): string {
  if (!page) return '';
  const ms = Math.round(e.t - page.t);
  return `${ms >= 0 ? '+' : ''}${ms} ms`;
}
