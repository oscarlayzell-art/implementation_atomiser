// How long DY took to be ready on each site the TAM has looked at, kept in chrome.storage.local so
// the Setup page can set this page load against the median load of the TAM's other sites
// ("Median load vs other sites"). One sample per watched page load where both DY scripts ran:
// navigation start until the later script had run, split into waiting (until the first script was
// asked for), downloading (until the later download ended) and running (the rest). Pure, so it is
// tested in Node; the panel reads and writes the store.

/** chrome.storage.local: DY ready samples per site. */
export const LOAD_TIMES_KEY = 'loadTimes';
/** Samples kept per site, the oldest dropped first. */
export const MAX_SAMPLES = 20;
/** Sites kept, the least recently seen dropped first. */
export const MAX_SITES = 200;
/** Rows the comparison shows by default: this site and its account always, then others up to this. */
export const DEFAULT_CAP = 8;

export interface LoadSample {
  /** When the page load started (ms since epoch); also what makes a sample unique. */
  at: number;
  total: number;
  wait: number;
  download: number;
  run: number;
}

export interface SiteTimes {
  /** The DY section seen on the site's latest sample, for grouping into accounts. */
  section: string | null;
  last: number;
  samples: LoadSample[];
}
export type LoadTimes = Record<string, SiteTimes>;

/** The sample for one page load, from the Setup report's timing; null unless every part is known. */
export function sampleOf(t: { fromNavigation: boolean; ready: number | null; starts: number | null; downloaded: number | null }, at: number): LoadSample | null {
  if (!t.fromNavigation || t.ready === null || t.starts === null || t.downloaded === null) return null;
  const wait = Math.max(0, t.starts);
  const download = Math.max(0, t.downloaded - t.starts);
  const run = Math.max(0, t.ready - t.downloaded);
  return { at, total: t.ready, wait, download, run };
}

/** The store with this sample added; null when it was already there. */
export function withSample(store: LoadTimes, site: string, section: string | null, sample: LoadSample): LoadTimes | null {
  const old = store[site];
  if (old?.samples.some((x) => x.at === sample.at)) return null;
  const samples = [...(old?.samples ?? []), sample].sort((a, b) => a.at - b.at).slice(-MAX_SAMPLES);
  const next: LoadTimes = { ...store, [site]: { section: section ?? old?.section ?? null, last: Math.max(old?.last ?? 0, sample.at), samples } };
  const sites = Object.keys(next);
  if (sites.length > MAX_SITES) {
    sites.sort((a, b) => next[a].last - next[b].last);
    for (const k of sites.slice(0, sites.length - MAX_SITES)) delete next[k];
  }
  return next;
}

/** The site's middle page load by DY ready time, with that load's own split (so the parts add up). */
export function medianLoad(samples: LoadSample[]): LoadSample | null {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a.total - b.total);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

/**
 * The sites in this site's account: sites seen with the same DY section, plus the sites My accounts
 * puts in the same account (joined by hand, or other sections merged in), when it has one.
 */
export function accountSites(store: LoadTimes, site: string, joined: readonly string[] | null | undefined): Set<string> {
  const section = store[site]?.section ?? null;
  const out = new Set<string>([site, ...(joined ?? [])]);
  const sections = new Set<string>();
  for (const k of out) if (store[k]?.section) sections.add(store[k].section!);
  if (section) sections.add(section);
  for (const [k, v] of Object.entries(store)) if (v.section && sections.has(v.section)) out.add(k);
  return out;
}

export interface CompareRow {
  site: string;
  /** This site, and the other sites in its account. */
  me: boolean;
  mine: boolean;
  loads: number;
  median: LoadSample;
}

export interface Comparison {
  rows: CompareRow[];
  /** Sites with samples that were left out by the cap. */
  hidden: number;
  /** The median of every site's median load, the hidden ones included. */
  allMedian: number | null;
  sites: number;
}

/**
 * The rows to compare, fastest first: this site and its account always; the other sites fill what
 * the cap leaves, keeping the fastest, the slowest and evenly spaced ones between when there are
 * more, so the whole range still shows.
 */
export function comparison(store: LoadTimes, site: string, account: Set<string>, cap = DEFAULT_CAP): Comparison {
  const all: CompareRow[] = [];
  for (const [k, v] of Object.entries(store)) {
    const median = medianLoad(v.samples);
    if (median) all.push({ site: k, me: k === site, mine: account.has(k), loads: v.samples.length, median });
  }
  all.sort((a, b) => a.median.total - b.median.total);
  const pinned = all.filter((r) => r.mine);
  const others = all.filter((r) => !r.mine);
  const room = Math.max(0, cap - pinned.length);
  let chosen = others;
  if (others.length > room) {
    const keep = new Set<number>();
    if (room === 1) keep.add(Math.floor((others.length - 1) / 2));
    else for (let i = 0; i < room; i++) keep.add(Math.round((i * (others.length - 1)) / (room - 1)));
    chosen = others.filter((_, i) => keep.has(i));
  }
  const rows = [...pinned, ...chosen].sort((a, b) => a.median.total - b.median.total);
  const totals = all.map((r) => r.median.total).sort((a, b) => a - b);
  return { rows, hidden: others.length - chosen.length, allMedian: totals.length ? totals[Math.floor((totals.length - 1) / 2)] : null, sites: all.length };
}
