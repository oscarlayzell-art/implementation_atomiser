// Small pure helpers for the panel: filters, keys, times and the export. Tested in Node.

import type { RequestKind } from '../shared/dy.ts';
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

export interface ExportFile {
  tool: string;
  version: string;
  exportedAt: string;
  url: string | null;
  entries: LogEntry[];
}

export function exportText(version: string, url: string | null, entries: LogEntry[], at = new Date()): string {
  const file: ExportFile = { tool: 'Implementation Atomiser', version, exportedAt: at.toISOString(), url, entries };
  return JSON.stringify(file, null, 2);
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
 * on this page yet), watching.
 */
export type PanelState = 'no-site' | 'checking' | 'ask' | 'reload' | 'watching';

export function panelState(host: string | null, allowed: boolean | null, groups: PageGroup[], now: number): PanelState {
  if (!host) return 'no-site';
  if (allowed === null) return 'checking';
  if (!allowed) return 'ask';
  const latest = groups.length ? groups[groups.length - 1] : null;
  const started = !!latest?.entries.some((e) => e.k === 'note' && e.kind === 'start');
  if (started) return 'watching';
  // A page that started loading moments ago may not have sent its first note yet.
  const fresh = !!latest?.page && now - latest.page.t < 4000;
  return fresh ? 'watching' : 'reload';
}
