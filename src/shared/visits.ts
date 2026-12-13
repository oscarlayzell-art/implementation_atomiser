// Earlier visits: each tab's journey on a site, kept in chrome.storage.local so it outlives the tab,
// an incognito window and a browser restart. A visit runs from the tab's first page on a site until
// the tab closes, moves to another site the TAM allowed, or its log is cleared (New visitor, Clear
// log). The background saves it as it grows, so a crash loses at most the last few seconds.
//
// Storage (chrome.storage.local, shared with incognito windows: the extension runs in one process):
//   visits:<site>  SiteVisits, the index, newest first (small)
//   visit:<id>     LogEntry[], the visit's whole journey, removed with its index entry
//   visitSites     string[], the sites with saved visits, for the overall cap
//   openVisits     OpenVisit[], visits still being written, so a restart can close them
// Pure helpers only: the background does the reading and writing.

import type { LogEntry, QaState } from './log.ts';
import { hostOf, siteOf } from './site.ts';

/** Why a visit ended. Absent while the tab is still on it. */
export type VisitEnd = 'tab-closed' | 'left-site' | 'new-visitor' | 'cleared' | 'restart';

export interface VisitMeta {
  /** `${tabId}-${since}`: unique, and stable while the visit is written. */
  id: string;
  site: string;
  tabId: number;
  incognito: boolean;
  /** The first page load's time, and the newest entry's. */
  since: number;
  until: number;
  endedBy?: VisitEnd;
  /** Page loads the tab showed (not Chrome's prefetches), and DY requests. */
  pages: number;
  dyRequests: number;
  entries: number;
  /** The Atomiser build that saved it. */
  version: string;
  /** The go-live QA run in this visit, as the tab held it (the latest, when it ran more than one). */
  qa?: QaState;
  /** The request ID of the page load the visit starts at, to find it again in the tab's log. */
  start: string;
}

export interface SiteVisits {
  site: string;
  visits: VisitMeta[];
}

/** A visit still being written: enough to find its stretch of the tab's log again. */
export interface OpenVisit {
  id: string;
  site: string;
  tabId: number;
  start: string;
  since: number;
  incognito: boolean;
}

export const visitsKey = (site: string): string => `visits:${site}`;
export const visitLogKey = (id: string): string => `visit:${id}`;
export const VISIT_SITES_KEY = 'visitSites';
export const OPEN_VISITS_KEY = 'openVisits';
/** chrome.storage.session: set once per browser session, so the background can tell a restart. */
export const VISITS_SESSION_KEY = 'visitsSession';

/** Visits kept per site, and in all. The oldest ended visit goes first; a visit still open never does. */
export const MAX_VISITS = 10;
export const MAX_ALL_VISITS = 100;
/** A visit keeps this many entries, three tabs' worth: the tab's own log keeps 3,000. */
export const MAX_VISIT_ENTRIES = 9000;
/** How often an open visit is written while it grows. */
export const VISIT_SAVE_MS = 10_000;

/** A stretch of a tab's log on one site: from a page load on it to the first page load on another. */
export interface Segment {
  site: string;
  /** The first page load's request ID ('' when the page had none) and time. */
  start: string;
  since: number;
  entries: LogEntry[];
}

function pageSite(url: string): string | null {
  const host = hostOf(url);
  return host ? siteOf(host) : null;
}

/**
 * The tab's log cut into visits by site. Entries before the first page load go with it; a page
 * Chrome only fetched ahead of a click never starts a visit, since the tab stayed where it was.
 */
export function segmentsOf(log: LogEntry[]): Segment[] {
  const out: Segment[] = [];
  let lead: LogEntry[] = [];
  for (const e of log) {
    const site = e.k === 'page' && !e.speculative ? pageSite(e.url) : null;
    const cur = out[out.length - 1];
    if (site && (!cur || cur.site !== site)) {
      out.push({ site, start: e.k === 'page' ? e.id ?? '' : '', since: e.t, entries: [...lead, e] });
      lead = [];
      continue;
    }
    if (cur) cur.entries.push(e);
    else lead.push(e);
  }
  return out;
}

/** An entry's identity across saves: its kind, time and request ID or URL. Later patches don't change it. */
function entryId(e: LogEntry): string {
  const ref = e.k === 'page' || e.k === 'dy' ? e.id ?? e.url : e.k === 'note' ? `${e.kind}|${e.url}` : e.k === 'site-set-cookie' || e.k === 'cookies' ? e.url : e.cookie.name;
  return `${e.k}|${Math.round(e.t * 10)}|${ref}`;
}

/**
 * What was saved before, joined to the tab's log now. The tab keeps only its newest entries, so the
 * start of a long visit is in the saved copy alone; entries in both are taken from the tab, which
 * has their later details (status, cookies sent).
 */
export function mergeVisitLog(saved: LogEntry[], current: LogEntry[], max = MAX_VISIT_ENTRIES): LogEntry[] {
  let merged: LogEntry[];
  if (!saved.length || !current.length) merged = current.length ? current : saved;
  else {
    const first = entryId(current[0]);
    // Where the tab's log begins in the saved copy: never further back than the tab's log could reach.
    let at = -1;
    for (let i = Math.max(0, saved.length - current.length); i < saved.length; i++) {
      if (entryId(saved[i]) === first) {
        at = i;
        break;
      }
    }
    if (at === -1) {
      // Not in the saved copy: either the tab's log still holds the whole visit, or it moved on past it.
      const head = saved.findIndex((e) => entryId(e) === first);
      merged = head !== -1 ? current : saved.concat(current);
    } else merged = saved.slice(0, at).concat(current);
  }
  return merged.length > max ? merged.slice(merged.length - max) : merged;
}

/** The index entry for a stretch of log. */
export function visitMeta(
  seg: Segment,
  log: LogEntry[],
  base: Pick<VisitMeta, 'tabId' | 'incognito' | 'version'> & { id?: string; since?: number; qa?: QaState; endedBy?: VisitEnd },
): VisitMeta {
  const since = base.since ?? seg.since;
  let until = since;
  let pages = 0;
  let dy = 0;
  for (const e of log) {
    if (e.t > until) until = e.t;
    if (e.k === 'page' && !e.speculative) pages++;
    else if (e.k === 'dy') dy++;
  }
  return {
    id: base.id ?? `${base.tabId}-${Math.round(since)}`,
    site: seg.site,
    tabId: base.tabId,
    incognito: base.incognito,
    since,
    until,
    ...(base.endedBy ? { endedBy: base.endedBy } : {}),
    pages,
    dyRequests: dy,
    entries: log.length,
    version: base.version,
    ...(base.qa ? { qa: base.qa } : {}),
    start: seg.start,
  };
}

/** The tab's QA run, for a stretch of its log: not when it began after the stretch ended. */
export function qaFor(qa: QaState | null | undefined, next: Segment | undefined): QaState | undefined {
  if (!qa) return undefined;
  if (next && qa.since >= next.since) return undefined;
  return qa;
}

/**
 * The site's index with one visit put in (replacing the one with its ID), newest first, and the IDs
 * pushed out: past MAX_VISITS, the oldest visits that have ended. An open visit is never dropped.
 */
export function putVisit(index: SiteVisits | null, meta: VisitMeta, max = MAX_VISITS): { index: SiteVisits; dropped: string[] } {
  const others = (index?.visits ?? []).filter((v) => v.id !== meta.id);
  const visits = [meta, ...others].sort((a, b) => b.since - a.since);
  const dropped: string[] = [];
  for (let i = visits.length - 1; i >= 0 && visits.length > max; i--) {
    if (visits[i].endedBy) {
      dropped.push(visits[i].id);
      visits.splice(i, 1);
    }
  }
  return { index: { site: meta.site, visits }, dropped };
}

/** Over the overall cap: the oldest ended visits across every site, to delete. */
export function overCap(indexes: SiteVisits[], max = MAX_ALL_VISITS): VisitMeta[] {
  const all = indexes.flatMap((x) => x.visits);
  if (all.length <= max) return [];
  return all
    .filter((v) => v.endedBy)
    .sort((a, b) => a.until - b.until)
    .slice(0, all.length - max);
}

/** How a visit ended, in a few words. */
export function endText(v: VisitMeta, here: boolean): string {
  switch (v.endedBy) {
    case 'tab-closed':
      return 'Tab closed';
    case 'left-site':
      return 'Moved to another site';
    case 'new-visitor':
      return 'Ended with New visitor';
    case 'cleared':
      return 'Log cleared';
    case 'restart':
      return 'Chrome or the Atomiser restarted';
    default:
      return here ? 'This tab, now' : 'Still open in another tab';
  }
}
