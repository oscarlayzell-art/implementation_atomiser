// My accounts: every customer the TAM checks, grouped by DY section, with when each was last
// validated (a Go-live QA run ended) and how many open fixes it has by priority, so the TAM can see
// where to spend time. Built from what the Atomiser already keeps (QA runs, triage, visits) plus the
// hosts the background saw DY's script on. Sites under an account are grouped by section ID
// (the TAM's rule, 14 Dec 2026); fixes with no priority count as Medium (same day). Pure, so it's
// tested in Node.
//
// Whose an account is (0.7.26): every new account is asked about once (Mine, A colleague's, or Part
// of another account). Unanswered ones count as the TAM's own; a colleague's are kept as a dated log,
// out of the totals and never Due. Accounts first seen before 0.7.26 count as answered (Mine).
//
// Storage (chrome.storage.local):
//   acctHosts  HostsSeen: each host a page of DY's was seen on, with its section and when
//   accounts   Record<id, AccountMeta>: what the TAM set (name, pin, notes, merges, URLs added, owner)
//   acctAskFrom  when 0.7.26 first ran: accounts first seen before it aren't asked about
// An account with nothing set has no entry: its id is `sec:<section>`, or `site:<site>` when no
// section was ever seen on it.

import type { LogEntry } from '../shared/log.ts';
import { sectionIdFromScriptUrl, regionOfSection, type Region } from '../shared/dy.ts';
import { hostOf, siteOf } from '../shared/site.ts';
import type { SiteVisits } from '../shared/visits.ts';
import { triageRows, type QaRun, type Triage } from './qa-runs.ts';

export const HOSTS_KEY = 'acctHosts';
export const ACCOUNTS_KEY = 'accounts';
export const ASK_FROM_KEY = 'acctAskFrom';
/** Hosts kept, the least recently seen dropped first. */
export const MAX_HOSTS = 400;
/** An account with no QA run for this long is Due (default drawn on the canvas, 14 Dec 2026). */
export const DUE_DAYS = 30;
const DAY = 86_400_000;

export interface HostSeen {
  site: string;
  /** The section in DY's script URL, null while none was seen (an API-only site, or no script yet). */
  section: string | null;
  first: number;
  last: number;
}
export type HostsSeen = Record<string, HostSeen>;

export type SectionLabel = 'Production' | 'Staging';

export interface ManualUrl {
  url: string;
  section?: string;
  added: number;
}

/** What the TAM set on an account. Only kept once something is set. */
export interface AccountMeta {
  id: string;
  created: number;
  name?: string;
  pinned?: boolean;
  /** Hidden from the list until one of its sites is checked again after this time. */
  hiddenAt?: number;
  goLive?: string;
  notes?: string;
  /** Sections merged in, or typed in by hand. */
  sections?: string[];
  /** Sites with no section seen, merged in or added by hand. */
  sites?: string[];
  urls?: ManualUrl[];
  /** Production or Staging, where the TAM changed the guess. */
  labels?: Record<string, SectionLabel>;
  /** Whose it is, once answered. Unanswered counts as the TAM's own. */
  owner?: Owner;
  /** The colleague it was checked for, when given. */
  colleague?: string;
}
export type Owner = 'mine' | 'colleague';
export type AccountStore = Record<string, AccountMeta>;

/** Open fixes by priority. unset counts as Medium wherever the two are added up. */
export interface Counts {
  high: number;
  medium: number;
  unset: number;
  low: number;
}

export interface RunRef {
  id: string;
  site: string;
  host: string | null;
  since: number;
  until: number;
  loads: number;
  done: number;
  total: number;
  counts: Counts;
  replay: boolean;
}

export interface HostRow {
  host: string;
  /** The URL to open: the one typed, or the host's home page. */
  url: string;
  last: number | null;
  manual: boolean;
  /** The newest QA run on this host. */
  validated: number | null;
}

export interface SectionView {
  /** null: pages on the account where DY's script was never seen. */
  id: string | null;
  region: Region | null;
  label: SectionLabel;
  hosts: HostRow[];
  latest: RunRef | null;
  /** From the TAM's entry, not seen on a page yet. */
  unconfirmed: boolean;
  /** Joined to this account (Part of…, Add a site, a merge): Move out makes it its own again. */
  movable: boolean;
}

export interface AccountView {
  id: string;
  name: string;
  /** True when the TAM named it. */
  named: boolean;
  meta: AccountMeta | null;
  pinned: boolean;
  hidden: boolean;
  sections: SectionView[];
  /** Every run on the account, newest first. */
  runs: RunRef[];
  latest: RunRef | null;
  validated: number | null;
  /** Each section's latest run added up. Null with no run. */
  counts: Counts | null;
  lastLooked: number | null;
  /** The URL the row's open button opens: the latest validated host, else the newest seen. */
  openUrl: string | null;
  due: boolean;
  urls: number;
  /** Whose it is: unanswered counts as mine. */
  owner: Owner;
  colleague: string | null;
  /** Not answered yet, and first seen since 0.7.26: asked about on Home and under New. */
  isNew: boolean;
  /** When any of its sites was first seen (a host, a run or a visit). */
  first: number | null;
}

export const NO_COUNTS: Counts = { high: 0, medium: 0, unset: 0, low: 0 };
export const mediumOf = (c: Counts): number => c.medium + c.unset;

function add(a: Counts, b: Counts): Counts {
  return { high: a.high + b.high, medium: a.medium + b.medium, unset: a.unset + b.unset, low: a.low + b.low };
}

/** A run's open fixes by the priority the TAM set: done and left-out fixes don't count. */
export function countsOf(run: Pick<QaRun, 'fixes'>, triage: Triage): Counts {
  const c = { ...NO_COUNTS };
  for (const r of triageRows(run.fixes, { triage })) {
    if (r.state !== 'open') continue;
    if (r.priority === 'high') c.high++;
    else if (r.priority === 'medium') c.medium++;
    else if (r.priority === 'low') c.low++;
    else c.unset++;
  }
  return c;
}

const STAGING = /(^|[.-])(staging|stage|stg|uat|dev|develop|test|testing|qa|preprod|pre-prod|preview|sandbox|int)(\d*)([.-]|$)/i;

/** Staging when a host looks like one (staging., uat-, dev.), else Production. */
export function guessLabel(hosts: string[]): SectionLabel {
  // Not the last label: a .test or .dev domain isn't a staging site.
  return hosts.length && hosts.every((h) => STAGING.test(h.replace(/\.[^.]+$/, ''))) ? 'Staging' : 'Production';
}

/** The hosts a saved log shows DY's script on, with its section: for sites saved before 0.7.23. */
export function hostsFromLog(entries: LogEntry[]): Array<{ host: string; section: string | null; t: number }> {
  const out = new Map<string, { host: string; section: string | null; t: number }>();
  let pageHost: string | null = null;
  for (const e of entries) {
    if (e.k === 'page' && !e.speculative) {
      pageHost = hostOf(e.url);
      if (pageHost && !out.has(pageHost)) out.set(pageHost, { host: pageHost, section: null, t: e.t });
      else if (pageHost) out.get(pageHost)!.t = e.t;
    } else if (e.k === 'dy' && pageHost) {
      const section = sectionIdFromScriptUrl(e.url);
      if (section) out.set(pageHost, { host: pageHost, section, t: e.t });
    }
  }
  return [...out.values()];
}

/** The hosts store with one sighting added. A known section is kept when this one has none. */
export function noteHost(hosts: HostsSeen, host: string, section: string | null, t: number, max = MAX_HOSTS): HostsSeen {
  const h = host.toLowerCase();
  const was = hosts[h];
  const next: HostsSeen = { ...hosts, [h]: { site: siteOf(h), section: section ?? was?.section ?? null, first: Math.min(was?.first ?? t, t), last: Math.max(was?.last ?? t, t) } };
  const keys = Object.keys(next);
  if (keys.length <= max) return next;
  keys.sort((a, b) => next[a].last - next[b].last);
  for (const k of keys.slice(0, keys.length - max)) delete next[k];
  return next;
}

export interface AccountsInput {
  hosts: HostsSeen;
  /** By site. */
  runs: Record<string, QaRun[]>;
  triage: Record<string, Triage>;
  visits: Record<string, SiteVisits>;
  store: AccountStore;
  now: number;
  /** acctAskFrom: accounts first seen before it aren't new. Null or missing: none are. */
  askFrom?: number | null;
}

interface Unit {
  /** `sec:<id>` or `site:<site>`. */
  key: string;
  section: string | null;
  site: string | null;
  hosts: Map<string, HostRow>;
  runs: RunRef[];
  lastLooked: number | null;
  first: number | null;
}

const httpsUrl = (host: string): string => `https://${host}/`;
const later = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.max(a, b));
const earlier = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));

/** Every account, built from what's kept. Hidden ones are included, marked. */
export function buildAccounts(input: AccountsInput): AccountView[] {
  const { hosts, store, now } = input;
  const units = new Map<string, Unit>();
  const unit = (section: string | null, site: string | null): Unit => {
    const key = section ? `sec:${section}` : `site:${site}`;
    let u = units.get(key);
    if (!u) units.set(key, (u = { key, section, site: section ? null : site, hosts: new Map(), runs: [], lastLooked: null, first: null }));
    return u;
  };
  // A site's newest section: where its section-less pages and visits belong.
  const siteSection = new Map<string, { section: string; last: number }>();
  for (const h of Object.values(hosts)) {
    if (!h.section) continue;
    const cur = siteSection.get(h.site);
    if (!cur || h.last > cur.last) siteSection.set(h.site, { section: h.section, last: h.last });
  }
  const unitOf = (section: string | null, site: string | null): Unit => (section ? unit(section, null) : unit(siteSection.get(site ?? '')?.section ?? null, site));

  const addHost = (u: Unit, host: string, last: number | null, manual = false, url?: string): HostRow => {
    let row = u.hosts.get(host);
    if (!row) u.hosts.set(host, (row = { host, url: url ?? httpsUrl(host), last: null, manual, validated: null }));
    row.last = later(row.last, last);
    if (!manual) row.manual = false;
    return row;
  };

  // Hosts DY was seen on.
  for (const [host, h] of Object.entries(hosts)) {
    const u = unitOf(h.section, h.site);
    addHost(u, host, h.last);
    u.lastLooked = later(u.lastLooked, h.last);
    u.first = earlier(u.first, h.first);
  }

  // QA runs: each to its section, from the run's own fix list, else from its host.
  for (const [site, runs] of Object.entries(input.runs)) {
    for (const run of runs) {
      const host = run.fixes.host ? run.fixes.host.toLowerCase() : null;
      const section = run.fixes.sectionId ?? (host ? hosts[host]?.section ?? null : null);
      const u = unitOf(section, site);
      const ref: RunRef = {
        id: run.id,
        site,
        host,
        since: run.since,
        until: run.until,
        loads: run.loads,
        done: run.done,
        total: run.total,
        counts: countsOf(run, input.triage[site] ?? {}),
        replay: !!run.replay,
      };
      u.runs.push(ref);
      u.first = earlier(u.first, run.since);
      if (host) {
        const row = addHost(u, host, null);
        row.validated = later(row.validated, run.until);
      }
    }
  }

  // Earlier visits: they count as looked at, not validated.
  for (const [site, index] of Object.entries(input.visits)) {
    const newest = index.visits.reduce<number | null>((m, v) => later(m, v.until), null);
    if (newest === null) continue;
    const u = unitOf(null, site);
    u.lastLooked = later(u.lastLooked, newest);
    u.first = earlier(u.first, index.visits.reduce<number | null>((m, v) => earlier(m, v.since), null));
  }

  // Which account each unit belongs to: a claim the TAM made (merge, typed section, a URL added by
  // hand whose host has since shown a section), else its own.
  const metas = Object.values(store).sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  const claim = new Map<string, string>();
  const claimOnce = (key: string, id: string) => {
    if (!claim.has(key)) claim.set(key, id);
  };
  for (const m of metas) {
    for (const s of m.sections ?? []) claimOnce(`sec:${s}`, m.id);
    for (const s of m.sites ?? []) claimOnce(`site:${s}`, m.id);
    for (const mu of m.urls ?? []) {
      const host = hostOf(mu.url)?.toLowerCase();
      if (!host) continue;
      const section = hosts[host]?.section ?? mu.section ?? null;
      const u = section ? unit(section, null) : unitOf(null, siteOf(host));
      addHost(u, host, null, true, mu.url);
      claimOnce(u.key, m.id);
    }
  }
  // An account whose meta exists for its own unit (id = unit key) keeps it.
  const owner = (u: Unit): string => claim.get(u.key) ?? u.key;

  const byAccount = new Map<string, Unit[]>();
  for (const u of units.values()) {
    const id = owner(u);
    byAccount.set(id, [...(byAccount.get(id) ?? []), u]);
  }
  // A meta with nothing under it yet (added by hand with a URL we couldn't read) still shows.
  for (const m of metas) if (!byAccount.has(m.id) && (m.urls?.length || m.name)) byAccount.set(m.id, []);

  const out: AccountView[] = [];
  for (const [id, list] of byAccount) {
    const meta = store[id] ?? null;
    const sections: SectionView[] = [];
    // Section-less units on the account join one "no section seen" group.
    const loose = { hosts: new Map<string, HostRow>(), runs: [] as RunRef[] };
    let lastLooked: number | null = null;
    let first: number | null = null;
    const runs: RunRef[] = [];
    for (const u of list) {
      lastLooked = later(lastLooked, u.lastLooked);
      first = earlier(first, u.first);
      runs.push(...u.runs);
      if (!u.section) {
        for (const [h, r] of u.hosts) loose.hosts.set(h, r);
        loose.runs.push(...u.runs);
        continue;
      }
      const hostList = [...u.hosts.values()];
      sections.push({
        id: u.section,
        region: regionOfSection(u.section),
        label: meta?.labels?.[u.section] ?? guessLabel(hostList.map((r) => r.host)),
        hosts: sortHosts(hostList),
        latest: newest(u.runs),
        unconfirmed: !u.runs.length && hostList.every((r) => r.manual),
        movable: u.key !== id,
      });
    }
    if (loose.hosts.size || loose.runs.length) {
      const hostList = [...loose.hosts.values()];
      sections.push({ id: null, region: null, label: guessLabel(hostList.map((r) => r.host)), hosts: sortHosts(hostList), latest: newest(loose.runs), unconfirmed: false, movable: false });
    }
    // Sections with a run first, newest first; then the rest by when they were last seen.
    sections.sort((a, b) => (b.latest?.until ?? -1) - (a.latest?.until ?? -1) || (b.hosts[0]?.last ?? 0) - (a.hosts[0]?.last ?? 0));
    runs.sort((a, b) => b.since - a.since);
    const latest = runs[0] ?? null;
    const counted = sections.map((s) => s.latest).filter((r): r is RunRef => !!r);
    const counts = counted.length ? counted.reduce((c, r) => add(c, r.counts), NO_COUNTS) : null;
    const validated = latest ? Math.max(...counted.map((r) => r.until)) : null;
    const allHosts = sections.flatMap((s) => s.hosts);
    const openHost = latest?.host ? allHosts.find((h) => h.host === latest.host) : null;
    const newestHost = [...allHosts].sort((a, b) => (b.last ?? 0) - (a.last ?? 0))[0] ?? null;
    const site = list.find((u) => u.site)?.site ?? null;
    const name = meta?.name?.trim() || defaultName(allHosts.map((h) => h.host), latest?.site ?? site);
    const looked = later(lastLooked, validated);
    const owner: Owner = meta?.owner ?? 'mine';
    const hidden = !!meta?.hiddenAt && !(looked !== null && looked > meta.hiddenAt);
    // Asked about once: not answered, not one the TAM added by hand, and first seen since 0.7.26.
    const isNew = !meta?.owner && !id.startsWith('m:') && !hidden && input.askFrom != null && first !== null && first >= input.askFrom;
    out.push({
      id,
      name,
      named: !!meta?.name?.trim(),
      meta,
      pinned: !!meta?.pinned,
      hidden,
      sections,
      runs,
      latest,
      validated,
      counts,
      lastLooked,
      openUrl: openHost?.url ?? newestHost?.url ?? (site ? httpsUrl(site) : null),
      due: owner === 'mine' && validated !== null && now - validated > DUE_DAYS * DAY,
      urls: allHosts.length,
      owner,
      colleague: meta?.colleague?.trim() || null,
      isNew,
      first,
    });
  }
  return out;
}

function newest(runs: RunRef[]): RunRef | null {
  return runs.reduce<RunRef | null>((m, r) => (!m || r.until > m.until ? r : m), null);
}

function sortHosts(rows: HostRow[]): HostRow[] {
  return rows.sort((a, b) => (b.validated ?? -1) - (a.validated ?? -1) || (b.last ?? -1) - (a.last ?? -1) || a.host.localeCompare(b.host));
}

/**
 * Until the TAM names it: the site most of its hosts are on (shop.example), the latest run's site
 * on a tie, else the site first seen in its list.
 */
function defaultName(hostList: string[], preferred: string | null): string {
  const tally = new Map<string, number>();
  for (const h of hostList) tally.set(siteOf(h), (tally.get(siteOf(h)) ?? 0) + 1);
  const top = [...tally].sort((a, b) => b[1] - a[1] || Number(b[0] === preferred) - Number(a[0] === preferred))[0];
  return top?.[0] ?? preferred ?? 'Unnamed account';
}

export type SortBy = 'priority' | 'validated' | 'name';

/**
 * Pinned first. By priority: accounts with High fixes, then Medium (no priority counts as Medium),
 * then the rest, the longest since validated first within each. By validated: oldest first. By name: A to Z.
 */
export function sortAccounts(list: AccountView[], by: SortBy): AccountView[] {
  const tier = (a: AccountView) => (!a.counts ? 3 : a.counts.high ? 0 : mediumOf(a.counts) ? 1 : 2);
  const name = (a: AccountView, b: AccountView) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
  const oldest = (a: AccountView, b: AccountView) => (a.validated ?? Infinity) - (b.validated ?? Infinity);
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (by === 'name') return name(a, b);
    if (by === 'validated') return oldest(a, b) || name(a, b);
    return (
      tier(a) - tier(b) ||
      (b.counts?.high ?? 0) - (a.counts?.high ?? 0) ||
      mediumOf(b.counts ?? NO_COUNTS) - mediumOf(a.counts ?? NO_COUNTS) ||
      oldest(a, b) ||
      (b.lastLooked ?? 0) - (a.lastLooked ?? 0) ||
      name(a, b)
    );
  });
}

export interface Totals {
  high: number;
  highAccounts: number;
  medium: number;
  mediumAccounts: number;
  noRun: number;
}

export function totalsOf(list: AccountView[]): Totals {
  const t: Totals = { high: 0, highAccounts: 0, medium: 0, mediumAccounts: 0, noRun: 0 };
  for (const a of list) {
    if (!a.counts) {
      t.noRun++;
      continue;
    }
    t.high += a.counts.high;
    if (a.counts.high) t.highAccounts++;
    const m = mediumOf(a.counts);
    t.medium += m;
    if (m) t.mediumAccounts++;
  }
  return t;
}

export type AccountFilter = 'high' | 'medium' | 'no-run' | null;

export function filterAccounts(list: AccountView[], f: AccountFilter): AccountView[] {
  if (f === 'high') return list.filter((a) => a.counts && a.counts.high > 0);
  if (f === 'medium') return list.filter((a) => a.counts && mediumOf(a.counts) > 0);
  if (f === 'no-run') return list.filter((a) => !a.counts);
  return list;
}

// ---- Changes the TAM makes ---------------------------------------------------------------------

/** The store with one account's settings changed. Its entry is made the first time. */
export function setMeta(store: AccountStore, id: string, patch: Partial<Omit<AccountMeta, 'id' | 'created'>>, now: number): AccountStore {
  const was = store[id] ?? { id, created: now };
  const next: AccountMeta = { ...was, ...patch };
  for (const k of Object.keys(next) as Array<keyof AccountMeta>) if (next[k] === undefined) delete next[k];
  return { ...store, [id]: next };
}

/** What a URL typed by hand comes to: its https URL and host, or null when it isn't one. */
export function readUrl(raw: string): { url: string; host: string } | null {
  const text = raw.trim();
  if (!text) return null;
  const host = hostOf(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  if (!host || !host.includes('.')) return null;
  const url = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  return { url, host: host.toLowerCase() };
}

/** A section ID typed by hand: digits only, or null. */
export function readSection(raw: string): string | null {
  const s = raw.trim();
  return /^\d{5,}$/.test(s) ? s : null;
}

/**
 * The account the page in view belongs to: the one holding its section, else its host (a staging
 * host with a section of its own is another account than the live site), else any host or run on
 * the site, else the site's own.
 */
export function accountOfSite(accounts: AccountView[], site: string, at: { section?: string | null; host?: string | null } = {}): AccountView | null {
  const host = at.host?.toLowerCase() ?? null;
  const on = (a: AccountView) => a.sections.some((s) => s.hosts.some((h) => siteOf(h.host) === site)) || a.runs.some((r) => r.site === site);
  return (
    (at.section ? accounts.find((a) => a.sections.some((s) => s.id === at.section)) : undefined) ??
    (host ? accounts.find((a) => a.sections.some((s) => s.hosts.some((h) => h.host === host))) : undefined) ??
    accounts.find(on) ??
    accounts.find((a) => a.id === `site:${site}`) ??
    null
  );
}

/** How many sites an account's hosts are on. */
export function sitesOf(a: AccountView): number {
  return new Set(a.sections.flatMap((s) => s.hosts.map((h) => siteOf(h.host)))).size;
}

/**
 * A section ID typed on Home for a site whose pages never name one (Pure API): the newest of the
 * account's sections that no page has shown. Null once the account has a section seen on a page.
 */
export function typedSection(a: AccountView | null): string | null {
  if (!a || a.sections.some((s) => s.id && !s.unconfirmed)) return null;
  return a.meta?.sections?.at(-1) ?? null;
}

/** Saves a typed section on the site's account, in place of one typed before. */
export function setTypedSection(store: AccountStore, a: AccountView | null, site: string, section: string, now: number): AccountStore {
  const id = a?.id ?? `site:${site}`;
  const was = typedSection(a);
  const kept = (store[id]?.sections ?? []).filter((s) => s !== was && s !== section);
  return setMeta(store, id, { sections: [...kept, section] }, now);
}

/** A new account from the TAM's entry. Its id is new, so it never takes over an existing one. */
export function addAccount(store: AccountStore, o: { name: string; url: string; section?: string | null }, now: number): { store: AccountStore; id: string } {
  const id = `m:${now.toString(36)}`;
  const meta: AccountMeta = {
    id,
    created: now,
    ...(o.name.trim() ? { name: o.name.trim() } : {}),
    owner: 'mine',
    urls: [{ url: o.url, ...(o.section ? { section: o.section } : {}), added: now }],
    ...(o.section ? { sections: [o.section] } : {}),
  };
  return { store: { ...store, [id]: meta }, id };
}

/** A URL added by hand to an account. */
export function addUrl(store: AccountStore, id: string, o: { url: string; section?: string | null }, now: number): AccountStore {
  const was = store[id] ?? { id, created: now };
  const urls = [...(was.urls ?? []).filter((u) => u.url !== o.url), { url: o.url, ...(o.section ? { section: o.section } : {}), added: now }];
  const sections = o.section && !(was.sections ?? []).includes(o.section) ? [...(was.sections ?? []), o.section] : was.sections;
  return { ...store, [id]: { ...was, urls, ...(sections ? { sections } : {}) } };
}

/**
 * One account merged into another: the other takes its sections, section-less sites and URLs, and
 * keeps its own name and notes (the merged one's notes are added below them).
 */
export function mergeAccounts(store: AccountStore, from: AccountView, intoId: string, now: number): AccountStore {
  if (from.id === intoId) return store;
  const into = store[intoId] ?? { id: intoId, created: now };
  const fromMeta = store[from.id];
  const ownSections = from.sections.map((s) => s.id).filter((s): s is string => !!s);
  const ownSites = from.id.startsWith('site:') ? [from.id.slice(5)] : [];
  const join = (a: string[] | undefined, b: string[]) => [...new Set([...(a ?? []), ...b])];
  const notes = [into.notes, fromMeta?.notes ? `${from.name}: ${fromMeta.notes}` : undefined].filter(Boolean).join('\n');
  const merged: AccountMeta = {
    ...into,
    sections: join(into.sections, [...ownSections, ...(fromMeta?.sections ?? [])]),
    sites: join(into.sites, [...ownSites, ...(fromMeta?.sites ?? [])]),
    urls: [...(into.urls ?? []), ...(fromMeta?.urls ?? []).filter((u) => !(into.urls ?? []).some((x) => x.url === u.url))],
    labels: { ...(fromMeta?.labels ?? {}), ...(into.labels ?? {}) },
    ...(notes ? { notes } : {}),
  };
  if (!merged.sites?.length) delete merged.sites;
  if (!merged.urls?.length) delete merged.urls;
  if (!Object.keys(merged.labels ?? {}).length) delete merged.labels;
  const next = { ...store, [intoId]: merged };
  delete next[from.id];
  return next;
}

// ---- Whose it is, and joining sites (0.7.26) ----------------------------------------------------

/** Mine, or a colleague's with their name if given. */
export function setOwner(store: AccountStore, id: string, owner: Owner, colleague: string | null, now: number): AccountStore {
  return setMeta(store, id, { owner, colleague: owner === 'colleague' ? colleague?.trim() || undefined : undefined }, now);
}

/**
 * A section joined to an account made its own account again. It keeps the account's owner, so it
 * isn't asked about. The section's own unit can't be moved out (it is the account).
 */
export function moveOut(store: AccountStore, a: AccountView, section: string, hosts: HostsSeen, now: number): AccountStore {
  const meta = store[a.id];
  if (!meta || a.id === `sec:${section}`) return store;
  const sectionOfUrl = (u: ManualUrl) => {
    const host = hostOf(u.url)?.toLowerCase();
    return (host ? hosts[host]?.section : null) ?? u.section ?? null;
  };
  const next: AccountMeta = {
    ...meta,
    sections: (meta.sections ?? []).filter((s) => s !== section),
    urls: (meta.urls ?? []).filter((u) => sectionOfUrl(u) !== section),
  };
  if (!next.sections?.length) delete next.sections;
  if (!next.urls?.length) delete next.urls;
  const out = { ...store, [a.id]: next };
  const own = `sec:${section}`;
  out[own] = { ...(store[own] ?? { id: own, created: now }), owner: a.owner, ...(a.colleague ? { colleague: a.colleague } : {}) };
  return out;
}

/** A site's name without its ending: shop.co.uk and shop.fr are both "shop". */
export function brandOf(site: string): string {
  return siteOf(site).split('.')[0]?.toLowerCase() ?? '';
}
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function brands(a: AccountView): Set<string> {
  const out = new Set<string>();
  for (const s of a.sections) for (const h of s.hosts) {
    const b = brandOf(h.host);
    if (b.length >= 3) out.add(b);
  }
  return out;
}

/**
 * The account a new one looks like part of: one whose sites share its name before the domain ending
 * (shop.fr and shop.com), or whose name is that word. Not hidden; answered ones
 * first, then mine, then the most recently looked at.
 */
export function matchAccount(a: AccountView, list: AccountView[]): AccountView | null {
  const mine = brands(a);
  if (!mine.size) return null;
  const hits = list.filter((o) => {
    if (o.id === a.id || o.hidden) return false;
    if ([...brands(o)].some((b) => mine.has(b))) return true;
    const n = squash(o.name);
    return n.length >= 3 && mine.has(n);
  });
  hits.sort(
    (x, y) =>
      Number(x.isNew) - Number(y.isNew) ||
      Number(y.owner === 'mine') - Number(x.owner === 'mine') ||
      Number(y.pinned) - Number(x.pinned) ||
      (y.lastLooked ?? 0) - (x.lastLooked ?? 0) ||
      (x.first ?? 0) - (y.first ?? 0),
  );
  return hits[0] ?? null;
}

/** The account a host belongs to. */
export function accountOfHost(list: AccountView[], host: string): AccountView | null {
  const h = host.toLowerCase();
  return list.find((a) => a.sections.some((s) => s.hosts.some((r) => r.host === h))) ?? null;
}

/**
 * Sites to add to an account: other accounts, the one that looks like part of it first, then the
 * most recently looked at; a search narrows by name or host.
 */
export function addCandidates(a: AccountView, list: AccountView[], query: string, max = 6): Array<{ a: AccountView; suggested: boolean }> {
  const q = query.trim().toLowerCase();
  const own = brands(a);
  const suggested = (o: AccountView) => [...brands(o)].some((b) => own.has(b)) || own.has(squash(o.name));
  const hosts = (o: AccountView) => o.sections.flatMap((s) => s.hosts.map((h) => h.host));
  return list
    .filter((o) => o.id !== a.id && (!q || o.name.toLowerCase().includes(q) || hosts(o).some((h) => h.includes(q))))
    .map((o) => ({ a: o, suggested: suggested(o) }))
    .sort((x, y) => Number(y.suggested) - Number(x.suggested) || Number(y.a.isNew) - Number(x.a.isNew) || (later(y.a.lastLooked, y.a.validated) ?? 0) - (later(x.a.lastLooked, x.a.validated) ?? 0))
    .slice(0, max);
}

/** A colleague's accounts, the most recently checked first. */
export function sortColleagues(list: AccountView[]): AccountView[] {
  const when = (a: AccountView) => later(a.lastLooked, a.validated) ?? a.first ?? 0;
  return [...list].sort((a, b) => when(b) - when(a) || a.name.localeCompare(b.name));
}

/** The colleagues named on accounts, with how many each; null is "no name given". */
export function colleaguesOf(list: AccountView[]): Array<{ name: string | null; n: number }> {
  const m = new Map<string | null, number>();
  for (const a of list) if (a.owner === 'colleague') m.set(a.colleague, (m.get(a.colleague) ?? 0) + 1);
  return [...m]
    .map(([name, n]) => ({ name, n }))
    .sort((x, y) => (x.name === null ? 1 : y.name === null ? -1 : y.n - x.n || x.name.localeCompare(y.name)));
}

// ---- Words -------------------------------------------------------------------------------------

/** "today", "yesterday", "3 days ago", "5 weeks ago". */
export function agoText(t: number, now: number): string {
  const start = (x: number) => new Date(x).setHours(0, 0, 0, 0);
  const days = Math.round((start(now) - start(t)) / DAY);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}
