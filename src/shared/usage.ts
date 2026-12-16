// The usage trail (0.7.40): how the panel itself is used on this computer, so the panel can be
// made better from real use. It is on for everyone, with no prompt and no separate build, because
// it never leaves this browser by itself: it goes only in a file the user downloads (Export usage)
// or in a Wrong? pack (its last 30 minutes). It holds the panel's own pages and parts only: never
// a site's name, address, content, cookies or IDs. A site is a short hash, shown as Site 1, Site 2.
// Kept 30 days and under 1 MB in chrome.storage.local; Back up leaves it out.

export const USAGE_KEY = 'iaUsage';
export const USAGE_DAYS = 30;
export const USAGE_MAX_BYTES = 1_000_000;
const DAY = 86_400_000;

/**
 * page: a page left (p) for another (to) after ms. back: back to the page before within 10 s.
 * dead: a click on something that does nothing (what: the part's class). act: a control used.
 * stall: Go-live QA open with no step done for 3 minutes. jump: content that moved by itself on
 * a page (v: Chrome's layout-shift score while there). open: the panel opened.
 */
export type UsageKind = 'open' | 'page' | 'back' | 'dead' | 'act' | 'stall' | 'jump';

export interface UsageEvent {
  t: number;
  k: UsageKind;
  /** The panel page it happened on. */
  p?: string;
  /** For page and back: the page opened. */
  to?: string;
  ms?: number;
  v?: number;
  /** The panel part: a class name of the panel's own markup, never text from a site. */
  what?: string;
  /** Site number in this store (1 = the first site seen), or 0 for a file or no site. */
  s?: number;
  /** From an opened file rather than a live tab. */
  file?: true;
}

export interface UsageStore {
  v: 1;
  /** Short hashes of the sites seen, in order: Site 1 is the first. */
  sites: string[];
  events: UsageEvent[];
}

export const emptyUsage = (): UsageStore => ({ v: 1, sites: [], events: [] });

export function readUsage(v: unknown): UsageStore {
  if (!v || typeof v !== 'object') return emptyUsage();
  const o = v as Partial<UsageStore>;
  return { v: 1, sites: Array.isArray(o.sites) ? o.sites.filter((x) => typeof x === 'string') : [], events: Array.isArray(o.events) ? o.events.filter((e) => e && typeof e.t === 'number' && typeof e.k === 'string') : [] };
}

/** The site's number, adding it when new. 0 when there's no site. */
export function siteNumber(store: UsageStore, hash: string | null): number {
  if (!hash) return 0;
  let i = store.sites.indexOf(hash);
  if (i < 0) {
    store.sites.push(hash);
    i = store.sites.length - 1;
  }
  return i + 1;
}

const sizeOf = (store: UsageStore): number => JSON.stringify(store).length;

/** Adds events, then drops what's older than 30 days, then the oldest until it's under 1 MB. */
export function addUsage(store: UsageStore, events: UsageEvent[], now: number, maxBytes = USAGE_MAX_BYTES): UsageStore {
  const from = now - USAGE_DAYS * DAY;
  let all = [...store.events, ...events].filter((e) => e.t >= from).sort((a, b) => a.t - b.t);
  let out: UsageStore = { v: 1, sites: store.sites, events: all };
  // Drop a tenth at a time: cheap, and the store stays well under the limit.
  while (all.length && sizeOf(out) > maxBytes) {
    all = all.slice(Math.max(1, Math.floor(all.length / 10)));
    out = { v: 1, sites: store.sites, events: all };
  }
  return out;
}

/** The last `ms` of the trail (a Wrong? pack carries the last 30 minutes). */
export const recentUsage = (store: UsageStore, now: number, ms = 30 * 60_000): UsageEvent[] => store.events.filter((e) => e.t >= now - ms);

export interface UsageSummary {
  from: number | null;
  to: number | null;
  days: number;
  actions: number;
  bytes: number;
  sites: number;
  /** Per page: how often it was opened and the time spent there. */
  pages: Array<{ page: string; opens: number; ms: number }>;
  /** Parts clicked that do nothing, most first. */
  dead: Array<{ what: string; page: string; n: number }>;
  /** Pages gone back and forth between within 10 s, most first. */
  back: Array<{ between: string; n: number }>;
  stalls: number;
  /** Per page: the worst and total jump score seen. */
  jumps: Array<{ page: string; worst: number; total: number; n: number }>;
}

const top = <T>(m: Map<string, T & { n: number }>, max = 8): Array<T & { n: number }> => [...m.values()].sort((a, b) => b.n - a.n).slice(0, max);

export function summarizeUsage(store: UsageStore): UsageSummary {
  const ev = store.events;
  const pages = new Map<string, { page: string; opens: number; ms: number }>();
  const dead = new Map<string, { what: string; page: string; n: number }>();
  const back = new Map<string, { between: string; n: number }>();
  const jumps = new Map<string, { page: string; worst: number; total: number; n: number }>();
  const days = new Set<string>();
  let stalls = 0;
  for (const e of ev) {
    days.add(new Date(e.t).toISOString().slice(0, 10));
    if (e.k === 'page' && e.p) {
      const x = pages.get(e.p) ?? { page: e.p, opens: 0, ms: 0 };
      x.ms += e.ms ?? 0;
      pages.set(e.p, x);
      if (e.to) {
        const y = pages.get(e.to) ?? { page: e.to, opens: 0, ms: 0 };
        y.opens++;
        pages.set(e.to, y);
      }
    } else if (e.k === 'dead' && e.what) {
      const key = `${e.p}|${e.what}`;
      const x = dead.get(key) ?? { what: e.what, page: e.p ?? '', n: 0 };
      x.n++;
      dead.set(key, x);
    } else if (e.k === 'back' && e.p && e.to) {
      const key = [e.p, e.to].sort().join(' ↔ ');
      const x = back.get(key) ?? { between: key, n: 0 };
      x.n++;
      back.set(key, x);
    } else if (e.k === 'stall') stalls++;
    else if (e.k === 'jump' && e.p && typeof e.v === 'number') {
      const x = jumps.get(e.p) ?? { page: e.p, worst: 0, total: 0, n: 0 };
      x.worst = Math.max(x.worst, e.v);
      x.total += e.v;
      x.n++;
      jumps.set(e.p, x);
    }
  }
  return {
    from: ev[0]?.t ?? null,
    to: ev.at(-1)?.t ?? null,
    days: days.size,
    actions: ev.filter((e) => e.k !== 'jump').length,
    bytes: sizeOf(store),
    sites: store.sites.length,
    pages: [...pages.values()].sort((a, b) => b.ms - a.ms),
    dead: top(dead),
    back: top(back),
    stalls,
    jumps: [...jumps.values()].sort((a, b) => b.worst - a.worst).map((j) => ({ ...j, worst: round(j.worst), total: round(j.total) })),
  };
}

const round = (n: number): number => Math.round(n * 1000) / 1000;

/** What Export usage saves: the summary and every event, sites as Site 1, Site 2. */
export function usageExport(store: UsageStore, version: string, now: number) {
  return {
    tool: 'Implementation Atomiser',
    kind: 'usage',
    version,
    exportedAt: new Date(now).toISOString(),
    note: 'How the panel was used on one computer. No site names, addresses, content, cookies or IDs: sites are numbered.',
    summary: summarizeUsage(store),
    events: store.events.map((e) => (e.s ? { ...e, s: `Site ${e.s}` } : e)),
  };
}

export const usageFileName = (now: number): string => {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `ia-usage-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
};

/** A site as a short hash (the first 8 hex digits of SHA-256 of its host), so the trail never names it. */
export async function siteHash(host: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(host.toLowerCase())));
  return [...bytes.slice(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
