// The per-tab log. Every part writes plain JSON entries; the checks (milestone 1 on) and the
// panel only ever read this log, so a log built from a HAR file runs through the same code.

import type { DecodedBody, Params, SetCookie } from './decode.ts';
import type { Region, RequestKind } from './dy.ts';

/** A page load started in the tab (a main-frame request). */
/** A page's Content Security Policies, one string each, cut to the directives DY needs. */
export interface PageCsp {
  enforce: string[];
  report: string[];
}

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
  /**
   * Chrome asked for the page ahead of a click (its Sec-Purpose header): 'prefetch' only fetched
   * it, 'prerender' may also have run it out of sight. The tab kept showing the page it was on, so
   * this is no page load, unless the watcher started in that page (a prerender).
   */
  speculative?: 'prefetch' | 'prerender';
  /**
   * The page's Content Security Policy headers, with only the directives that matter to DY. Set
   * from 0.4.0 whenever the response arrived, empty when the page sent none.
   */
  csp?: PageCsp;
  /**
   * Built from a HAR file, not watched in a tab: the page's network requests are all there is, so
   * nothing that happened inside the page (the watcher's notes) can be known.
   */
  from?: 'har';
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
  /** Experience API calls: a fingerprint (hash53) of the whole body, to pair the watcher's answer. */
  bodyHash?: string;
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
  /**
   * Only its name and value are known: read from a request's Cookie header in a HAR file, which
   * says nothing of its domain, expiry, Secure or SameSite. The other fields are placeholders.
   */
  unknown?: boolean;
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
  /** On the browser's clock, like every other entry (see alignNotes). */
  t: number;
  url: string;
  kind: string;
  data: unknown;
  /**
   * How far ahead the page's own clock was (ms; t + cs is the page's time for the note). Set from
   * 0.2.1, with doc, the page document the note came from.
   */
  cs?: number;
  doc?: string;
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

/** The findings the TAM has opened in a tab, by key: the alert dots and the toolbar count leave them out. */
export function seenKey(tabId: number): string {
  return `seen:${tabId}`;
}

/** The go-live QA journey running in a tab: when it started, and the steps the TAM skipped. */
export function qaKey(tabId: number): string {
  return `qa:${tabId}`;
}

export interface QaState {
  since: number;
  skipped: string[];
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

/** A page clock that moves by more than this has been set again: it isn't a slow message. */
export const CLOCK_JUMP_MS = 1000;

/**
 * Put the watcher's notes on the browser's clock, the one network requests are timed by.
 *
 * A page's own clock (both Date and performance) can run seconds apart from the browser's, and
 * differently in each of Chrome's page processes. So each batch of notes arrives with how far ahead
 * the page's clock looked (cs: the page's time as it was sent, less the browser's time as it
 * arrived), which is the page's lead less however long the message took. Per page document, the
 * largest of these is the closest to the truth, and one lead for the whole document keeps the order
 * and gaps between its own notes exactly as the page saw them. A lead that rises by more than
 * CLOCK_JUMP_MS, or falls by that much for two batches running, means the page's clock was set
 * again: a new lead from there. One low batch alone was only a slow message.
 */
export function alignNotes(log: LogEntry[]): LogEntry[] {
  const docs = new Map<string, NoteEntry[]>();
  for (const e of log) {
    if (e.k !== 'note' || typeof e.cs !== 'number' || !e.doc) continue;
    const list = docs.get(e.doc);
    if (list) list.push(e);
    else docs.set(e.doc, [e]);
  }
  if (!docs.size) return log;
  const moved = new Map<NoteEntry, NoteEntry>();
  // In the order the batches arrived (the log's own order): a clock set back would muddle any other.
  for (const ordered of docs.values()) {
    const epochs: NoteEntry[][] = [];
    let current: NoteEntry[] = [];
    let lead = -Infinity;
    for (let i = 0; i < ordered.length; i++) {
      const s = ordered[i].cs!;
      if (current.length && s !== ordered[i - 1].cs) {
        // A new batch: was the page's clock set again?
        const next = ordered.slice(i).find((n) => n.cs !== s);
        const up = s > lead + CLOCK_JUMP_MS;
        const down = s < lead - CLOCK_JUMP_MS && next !== undefined && next.cs! < lead - CLOCK_JUMP_MS;
        if (up || down) {
          epochs.push(current);
          current = [];
          lead = -Infinity;
        }
      }
      current.push(ordered[i]);
      // A slow message makes a batch look further behind than the page was, so the largest lead wins.
      lead = Math.max(lead, s);
    }
    epochs.push(current);
    for (const epoch of epochs) {
      const top = Math.max(...epoch.map((n) => n.cs!));
      for (const n of epoch) if (n.cs !== top) moved.set(n, { ...n, t: n.t + n.cs! - top, cs: top });
    }
  }
  return moved.size ? log.map((e) => (e.k === 'note' && moved.get(e)) || e) : log;
}

/** A time a note carries in its data, on the page's own clock, put on the browser's like the note. */
export function fromPageClock(n: NoteEntry, pageTime: number): number {
  return pageTime - (n.cs ?? 0);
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
export function samePath(a: string, b: string): boolean {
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
  const starts = sorted.filter((e): e is NoteEntry => e.k === 'note' && e.kind === 'start');
  // A page Chrome asked for ahead of a click starts a load only once the watcher runs in it.
  const ranAhead = (p: PageEntry): boolean =>
    p.speculative === 'prerender' &&
    starts.some((s) => s.t > p.t && samePath(s.url, p.url) && !sorted.some((x) => x.k === 'page' && !x.speculative && x.t > p.t && x.t < s.t));
  // Each page document's notes stay with its load, even those that arrive after the next began.
  const homes = new Map<string, PageGroup>();
  for (const e of sorted) {
    if (e.k === 'page' && (!e.speculative || ranAhead(e))) {
      if (current.page || current.entries.length) groups.push(current);
      current = { page: e, entries: [] };
      continue;
    }
    const home = e.k === 'note' && e.doc ? homes.get(e.doc) : undefined;
    if (home) {
      home.entries.push(e);
      continue;
    }
    if (e.k === 'note' && e.doc) homes.set(e.doc, current);
    current.entries.push(e);
  }
  if (current.page || current.entries.length) groups.push(current);

  // Leaving a page, DY sends its last events (such as a click on a product tile) as beacons that
  // land after the next page has started. Their body names the page they came from: put them there,
  // looking back past a page request Chrome replaced before it loaded.
  for (let i = 1; i < groups.length; i++) {
    const cur = groups[i];
    if (!cur.page) continue;
    const stay: LogEntry[] = [];
    const unseen: LogEntry[] = [];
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
      else if (from && !isFrom(from, cur) && beforeStart(e, cur)) unseen.push(e);
      else stay.push(e);
    }
    cur.entries = stay;
    // Sent before this document ran a line, from a page that is neither this one nor an earlier
    // one: a page the browser passed through on the way here (a sign-in redirect), whose start the
    // watcher never saw. It goes in a load of its own with no page, so this load isn't judged on it.
    if (unseen.length) {
      groups.splice(i, 0, { page: null, entries: unseen });
      i++;
    }
  }
  return groups;
}

/** Whether a request came before the load's own document started: it can't have sent it. */
function beforeStart(e: LogEntry, g: PageGroup): boolean {
  const start = g.entries.find((x) => x.k === 'note' && x.kind === 'start');
  return !!start && e.t < start.t;
}

/**
 * One page a visitor saw within a page load. A single-page site moves to new pages without loading
 * one (pushState or popstate), so one load can hold several: each starts when the path changes.
 * A replaceState to the same path, or a change to the query alone (sort, filters), is the same page.
 */
export interface PageMove {
  url: string;
  t: number;
  /** Reached without a page load: the site moved here in the page. */
  moved: boolean;
  entries: LogEntry[];
}

/** How long before the URL change an event may still be sent naming the new page. */
const MOVE_LEAD_MS = 2000;

/**
 * Split a page load into the pages the visitor saw in it. DY's page views, events and /batch
 * requests name the page they were sent from, so they go to that page; everything else by time.
 */
export function pagesOf(group: PageGroup): PageMove[] {
  const sorted = [...group.entries].sort((a, b) => a.t - b.t);
  const firstUrl = group.page?.url ?? sorted.map(sentFromUrl).find((x): x is string => !!x) ?? '';
  const pages: PageMove[] = [{ url: firstUrl, t: group.page?.t ?? sorted[0]?.t ?? 0, moved: false, entries: [] }];
  for (const e of sorted) {
    if (e.k !== 'note' || e.kind !== 'url-change') continue;
    const url = obj(e.data)?.url;
    if (typeof url !== 'string' || !url) continue;
    const last = pages[pages.length - 1];
    if (!last.url) last.url = url;
    else if (!samePath(url, last.url)) pages.push({ url, t: e.t, moved: true, entries: [] });
  }
  if (pages.length === 1) {
    pages[0].entries = sorted;
    return pages;
  }
  for (const e of sorted) {
    let i = pageIndexAt(pages, e.t);
    const from = sentFromUrl(e);
    if (from && !samePath(from, pages[i].url)) {
      // The page it names: the latest such page begun by then (or just after, as a site can send
      // the new page's events before it changes the URL); else the time decides.
      let best = -1;
      for (let j = 0; j < pages.length; j++) if (pages[j].t <= e.t + MOVE_LEAD_MS && samePath(from, pages[j].url)) best = j;
      if (best >= 0) i = best;
    }
    pages[i].entries.push(e);
  }
  return pages;
}

/** Which of a load's pages a time falls in. */
export function pageIndexAt(pages: Array<{ t: number }>, t: number): number {
  let i = 0;
  while (i + 1 < pages.length && pages[i + 1].t <= t) i++;
  return i;
}

/** Milliseconds from the start of the page load, as shown in the log. */
export function sinceStart(e: LogEntry, page: PageEntry | null): string {
  if (!page) return '';
  const ms = Math.round(e.t - page.t);
  return `${ms >= 0 ? '+' : ''}${ms} ms`;
}

/**
 * Cookie reads that came back empty though the site had DY cookies: the page request just before
 * sent some, or Chrome had reported one set and not removed. Chrome answers a read from another
 * cookie store (an incognito tab's cookies live in their own) or without the site's access with
 * nothing at all, and an empty read must not wipe out the cookies Chrome reported.
 *
 * Also a read that names another value for an ID cookie (_dyid, _dyid_server, _dyjsession) than
 * the one Chrome reported setting more than 200 ms before: before 0.6.2 the reads came from the
 * profile's own store while an incognito tab's cookies changed in its own, so the read shows an
 * older visit's IDs. Returns the times of those reads.
 */
export function blindCookieReads(log: LogEntry[]): Set<number> {
  const sorted = [...log].sort((a, b) => a.t - b.t);
  const live = new Set<string>();
  const key = (c: CookieInfo) => `${c.name}|${c.domain.replace(/^\./, '')}|${c.path}`;
  /** The value Chrome last reported setting for each ID cookie, and when. */
  const changed = new Map<string, { v: string; t: number }>();
  let sent: string[] = [];
  const blind = new Set<number>();
  for (const e of sorted) {
    if (e.k === 'page' && !e.speculative && e.from !== 'har') sent = e.sentDyCookies ?? [];
    else if (e.k === 'cookie-change') {
      if (e.removed) {
        live.delete(key(e.cookie));
        changed.delete(key(e.cookie));
      } else {
        live.add(key(e.cookie));
        if (READ_CHECKED.has(e.cookie.name)) changed.set(key(e.cookie), { v: e.cookie.value, t: e.t });
      }
    } else if (e.k === 'cookies') {
      const stale = e.cookies.some((c) => {
        const last = changed.get(key(c));
        return !!last && last.v !== c.value && e.t - last.t > 200;
      });
      if (stale || (!e.cookies.length && (live.size > 0 || sent.length > 0))) blind.add(e.t);
      else {
        live.clear();
        for (const c of e.cookies) live.add(key(c));
      }
    }
  }
  return blind;
}

const READ_CHECKED: ReadonlySet<string> = new Set(['_dyid', '_dyid_server', '_dyjsession']);

/** The newest cookie read came back empty though the site had DY cookies: see blindCookieReads. */
export function cookiesUnread(log: LogEntry[]): boolean {
  const blind = blindCookieReads(log);
  if (!blind.size) return false;
  const last = log.filter((e) => e.k === 'cookies').reduce((m, e) => Math.max(m, e.t), -Infinity);
  return blind.has(last);
}
