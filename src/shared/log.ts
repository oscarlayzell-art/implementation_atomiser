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

/** Merge later facts (status, end time, cookies sent) into the entry with the same request ID. */
export function patchEntry(log: LogEntry[], id: string, patch: Record<string, unknown>): boolean {
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if ((e.k === 'dy' || e.k === 'page') && e.id === id) {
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
  return groups;
}

/** Milliseconds from the start of the page load, as shown in the log. */
export function sinceStart(e: LogEntry, page: PageEntry | null): string {
  if (!page) return '';
  const ms = Math.round(e.t - page.t);
  return `${ms >= 0 ? '+' : ''}${ms} ms`;
}
