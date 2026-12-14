// Small pure helpers for the panel: filters, keys, times and the export. Tested in Node.

import type { RequestKind } from '../shared/dy.ts';
import type { FileSummary } from '../shared/har.ts';
import type { LogEntry, NoteEntry, PageEntry, PageGroup } from '../shared/log.ts';
import type { UserClick } from '../shared/messages.ts';
import { formatOffset } from '../shared/text.ts';

export type Filter = 'events' | 'all' | 'dy' | 'cookies' | 'notes';

/** Events comes first and is where the panel opens: it's what the TAM looks for most. */
export const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'events', label: 'Events' },
  { id: 'all', label: 'All' },
  { id: 'dy', label: 'DY requests' },
  { id: 'cookies', label: 'Cookies' },
  { id: 'notes', label: 'Page notes' },
];

/** DY requests that are events: page views, dpx events, recommendations and API calls. */
export const EVENT_KINDS: ReadonlySet<RequestKind> = new Set<RequestKind>([
  'pageview',
  'event',
  'recommend',
  'choose',
  'engagement-api',
  'collect-api',
  'api-other',
]);

/** An error from DY's code, or a DY request the page's security policy blocked. */
function isErrorNote(e: LogEntry): boolean {
  if (e.k !== 'note') return false;
  if (e.kind === 'console' || e.kind === 'csp') return true;
  return e.kind === 'page-error' && !(e.data as { hidden?: boolean } | null)?.hidden;
}

export function matchesFilter(e: LogEntry, f: Filter): boolean {
  switch (f) {
    case 'events':
      // With your clicks and errors from DY's code, so an error shows next to what caused it.
      return (e.k === 'dy' && EVENT_KINDS.has(e.kind)) || (e.k === 'note' && (e.kind === 'user-click' || e.kind === 'click-test' || isErrorNote(e)));
    case 'all':
      return true;
    case 'dy':
      return e.k === 'dy';
    case 'cookies':
      return (
        e.k === 'site-set-cookie' ||
        e.k === 'cookies' ||
        e.k === 'cookie-change' ||
        (e.k === 'note' && e.kind === 'cookie-write') ||
        (e.k === 'dy' && !!e.setCookies?.length)
      );
    case 'notes':
      return e.k === 'note';
  }
}

export interface UserClickNote extends NoteEntry {
  data: UserClick;
}

/** The TAM's latest click on the page, which the panel offers to repeat as a scripted click. */
export function lastUserClick(log: LogEntry[]): UserClickNote | null {
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if (e.k === 'note' && e.kind === 'user-click' && e.data && typeof e.data === 'object') return e as UserClickNote;
  }
  return null;
}

/** How long after a scripted click the panel waits for DY to send something. */
export const CLICK_WAIT_MS = 5000;

/** DY events sent in the few seconds after a moment, such as a scripted click. */
export function eventsAfter(log: LogEntry[], since: number, within = CLICK_WAIT_MS): LogEntry[] {
  return log
    .filter((e) => e.k === 'dy' && EVENT_KINDS.has(e.kind) && e.kind !== 'recommend' && e.t >= since && e.t <= since + within)
    .sort((a, b) => a.t - b.t);
}

/** A key that stays the same while the log grows, so open rows stay open. */
export function entryKey(e: LogEntry): string {
  if (e.k === 'dy') return `dy:${e.id}`;
  if (e.k === 'page') return `page:${e.id ?? e.t}`;
  if (e.k === 'note') return `note:${e.t}:${e.kind}`;
  return `${e.k}:${e.t}`;
}

export function groupKey(g: PageGroup): string {
  return g.page ? entryKey(g.page) : `before:${g.entries[0]?.t ?? 0}`;
}

export { formatOffset };

/** Wall-clock time, 14:03:27, in the TAM's own time zone. */
export function clock(t: number): string {
  const d = new Date(t);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

export function offsetLabel(e: LogEntry, page: PageEntry | null): string {
  return page ? formatOffset(e.t - page.t) : clock(e.t);
}

/** Path and query of a URL, for page headings. */
export function pathOf(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return u.pathname + u.search;
  } catch {
    return rawUrl;
  }
}

const DETAIL_MAX = 60_000;

export function detailText(e: LogEntry): string {
  const text = JSON.stringify(e, null, 2);
  return text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX)}\n… cut here; the exported log has all of it` : text;
}

/** Where a log came from when it wasn't watched: the HAR or saved log it was read from. */
export interface ExportSource {
  kind: 'har' | 'log';
  name: string;
  savedBy: string;
}

export interface ExportFile {
  tool: string;
  version: string;
  exportedAt: string;
  url: string | null;
  /** Only for a log read from a file. */
  from?: ExportSource;
  entries: LogEntry[];
}

export function exportText(version: string, url: string | null, entries: LogEntry[], at = new Date(), from?: ExportSource): string {
  const file: ExportFile = { tool: 'Implementation Atomiser', version, exportedAt: at.toISOString(), url, ...(from ? { from } : {}), entries };
  return JSON.stringify(file, null, 2);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 11 Dec 2026, 14:02 to 14:09, or across days 11 Dec 2026, 23:58 to 12 Dec 2026, 00:04. */
export function rangeOf(first: number, last: number): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const day = (d: Date) => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  const hm = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`;
  const a = new Date(first);
  const b = new Date(last);
  if (day(a) === day(b)) return hm(a) === hm(b) ? `${day(a)}, ${hm(a)}` : `${day(a)}, ${hm(a)} to ${hm(b)}`;
  return `${day(a)}, ${hm(a)} to ${day(b)}, ${hm(b)}`;
}

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** The opened file in one line: "HAR saved by Chrome · 11 Dec 2026, 14:02 to 14:09 · 6 page loads · 60 DY requests". */
export function fileLine(s: FileSummary): string {
  return [
    `${s.kind === 'har' ? 'HAR' : 'Log'} saved by ${s.savedBy}`,
    s.first !== null && s.last !== null ? rangeOf(s.first, s.last) : null,
    count(s.pages, 'page load'),
    count(s.dyRequests, 'DY request'),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What the file leaves out that the TAM should know before reading the pages. */
export function fileWarnings(s: FileSummary): string[] {
  const out: string[] = [];
  if (s.kind === 'har' && s.noCookies) out.push('Saved without cookies, so Identity can’t be checked. Ask for Export HAR (with sensitive data).');
  if (s.kind === 'har' && s.noContent) out.push('Saved without the responses’ content, so the answers to DY’s API calls can’t be read.');
  if (!s.pages) out.push('No page load in it: start recording before the page opens, so the HAR holds the page itself.');
  else if (!s.dyRequests) out.push('No DY requests in it. Was DY on these pages when it was recorded?');
  return out;
}

/** atomiser-log-example.com-2026-12-10-1403.json */
export function exportFileName(site: string | null, at = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}`;
  const name = (site ?? 'site').replace(/[^a-z0-9.-]+/gi, '_');
  return `atomiser-log-${name}-${stamp}.json`;
}

/**
 * Where the panel stands with the current tab:
 * no-site (not a web page), checking, ask (site not allowed), reload (allowed, watcher not running
 * on this page yet), watching. Once the watcher has seen a page of this site start in the tab, the
 * panel keeps watching: a later page it missed gets a notice on the page instead (missedLoad).
 */
export type PanelState = 'no-site' | 'checking' | 'ask' | 'reload' | 'watching';

/** How long a page load may go without the watcher's first note before it counts as missed. */
export const START_WAIT_MS = 4000;

const started = (g: PageGroup | null | undefined) => !!g?.entries.some((e) => e.k === 'note' && e.kind === 'start');

export function panelState(host: string | null, allowed: boolean | null, groups: PageGroup[], now: number): PanelState {
  if (!host) return 'no-site';
  if (allowed === null) return 'checking';
  if (!allowed) return 'ask';
  const latest = groups.length ? groups[groups.length - 1] : null;
  if (started(latest)) return 'watching';
  // A page that started loading moments ago may not have sent its first note yet.
  const fresh = !!latest?.page && now - latest.page.t < START_WAIT_MS;
  if (fresh) return 'watching';
  const here = (g: PageGroup) => {
    try {
      return !!g.page && new URL(g.page.url).hostname === host;
    } catch {
      return false;
    }
  };
  return groups.some((g) => started(g) && here(g)) ? 'watching' : 'reload';
}

/**
 * The newest page load, when the watcher missed it: no first note START_WAIT_MS after its request,
 * though it saw an earlier page start. The pages still show that earlier one. Null otherwise, and
 * while the page may still be starting (then `starting` says so, for a short note).
 */
export function missedLoad(groups: PageGroup[], now: number): { group: PageGroup; starting: boolean } | null {
  const latest = groups.at(-1);
  if (!latest?.page || latest.page.from === 'har' || started(latest)) return null;
  if (!groups.some((g) => started(g))) return null;
  return { group: latest, starting: now - latest.page.t < START_WAIT_MS };
}

/** The browser the panel runs in, for "Chrome, new visitor, consent accepted" in what's shared. */
export function browserName(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return /\bEdg\//.test(ua) ? 'Edge' : /\bOPR\//.test(ua) ? 'Opera' : 'Chrome';
}
