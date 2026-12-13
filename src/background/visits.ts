// Earlier visits, written by the background: each tab's journey on a site goes to chrome.storage.local
// as it grows (at most every 10 s), and once more when it ends. Local storage is shared with
// incognito windows and outlives them, so a new incognito tab still has every earlier visit.
// Shapes and keys: src/shared/visits.ts.

import type { LogEntry, QaState } from '../shared/log.ts';
import {
  mergeVisitLog,
  OPEN_VISITS_KEY,
  overCap,
  putVisit,
  qaFor,
  segmentsOf,
  visitLogKey,
  visitMeta,
  visitsKey,
  VISIT_SAVE_MS,
  VISIT_SITES_KEY,
  VISITS_SESSION_KEY,
  type OpenVisit,
  type Segment,
  type SiteVisits,
  type VisitEnd,
  type VisitMeta,
} from '../shared/visits.ts';

const VERSION = chrome.runtime.getManifest().version;

/** The visit each tab is writing now. */
const open = new Map<number, OpenVisit>();
/** Tabs that closed: a late write must not open a visit for them again. */
const closed = new Set<number>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const latest = new Map<number, { log: LogEntry[]; qa: () => Promise<QaState | null> }>();
/** What each visit last wrote, so a log that hasn't changed isn't written again. */
const written = new Map<string, string>();
/** One write at a time: two tabs on one site share its index. */
let chain: Promise<unknown> = Promise.resolve();

const local = chrome.storage.local;

async function readOne<T>(area: chrome.storage.StorageArea, key: string): Promise<T | null> {
  return (((await area.get(key)) as Record<string, unknown>)[key] ?? null) as T | null;
}

function saveOpen(): Promise<void> {
  return local.set({ [OPEN_VISITS_KEY]: [...open.values()] }).catch(() => undefined);
}

/**
 * Once per start of the worker. In a new browser session (or after the extension reloaded) the tabs'
 * logs are gone, so visits still open then ended with Chrome: they are closed as they were last written.
 */
export async function initVisits(): Promise<void> {
  const fresh = !(await readOne<boolean>(chrome.storage.session, VISITS_SESSION_KEY));
  const list = (await readOne<OpenVisit[]>(local, OPEN_VISITS_KEY)) ?? [];
  if (!fresh) {
    for (const v of list) open.set(v.tabId, v);
    return;
  }
  await chrome.storage.session.set({ [VISITS_SESSION_KEY]: true }).catch(() => undefined);
  for (const v of list) await endInIndex(v.site, v.id, 'restart');
  await local.set({ [OPEN_VISITS_KEY]: [] }).catch(() => undefined);
}

/** Mark a visit ended in its site's index, leaving its log as last written. */
async function endInIndex(site: string, id: string, endedBy: VisitEnd): Promise<void> {
  const index = await readOne<SiteVisits>(local, visitsKey(site));
  const v = index?.visits.find((x) => x.id === id);
  if (!index || !v || v.endedBy) return;
  v.endedBy = endedBy;
  await local.set({ [visitsKey(site)]: index }).catch(() => undefined);
}

async function isIncognito(tabId: number): Promise<boolean> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return !!tab?.incognito;
}

/** Write one stretch of the tab's log as a visit, and put it in its site's index. */
async function write(seg: Segment, tabId: number, opts: { cur: OpenVisit | null; endedBy?: VisitEnd; qa?: QaState; incognito: boolean }): Promise<VisitMeta> {
  const { cur } = opts;
  const id = cur?.id ?? `${tabId}-${Math.round(seg.since)}`;
  const saved = cur ? ((await readOne<LogEntry[]>(local, visitLogKey(id))) ?? []) : [];
  const log = mergeVisitLog(saved, seg.entries);
  const indexKey = visitsKey(seg.site);
  const index = await readOne<SiteVisits>(local, indexKey);
  const before = index?.visits.find((v) => v.id === id);
  // A QA run the tab no longer holds (ended) stays with the visit it ran in.
  const qa = opts.qa ?? before?.qa;
  const meta = visitMeta(seg, log, { id, since: cur?.since, tabId, incognito: opts.incognito, version: VERSION, qa, endedBy: opts.endedBy });
  const last = log[log.length - 1];
  const sign = JSON.stringify([log.length, meta.until, meta.endedBy ?? '', meta.qa ?? null, last ?? null]);
  if (written.get(id) === sign && before) return meta;
  const { index: next, dropped } = putVisit(index, meta);
  await local.set({ [visitLogKey(id)]: log, [indexKey]: next });
  written.set(id, sign);
  if (dropped.length) await local.remove(dropped.map(visitLogKey)).catch(() => undefined);
  if (!before) await capAll(seg.site);
  return meta;
}

/** A new visit: its site joins the list, and past the overall cap the oldest ended visits go. */
async function capAll(site: string): Promise<void> {
  const sites = (await readOne<string[]>(local, VISIT_SITES_KEY)) ?? [];
  if (!sites.includes(site)) sites.push(site);
  const got = (await local.get(sites.map(visitsKey))) as Record<string, SiteVisits | undefined>;
  const indexes = sites.map((s) => got[visitsKey(s)]).filter((x): x is SiteVisits => !!x?.visits.length);
  const drop = new Set(overCap(indexes).map((v) => v.id));
  const writes: Record<string, unknown> = {};
  const keepSites: string[] = [];
  for (const x of indexes) {
    const keep = x.visits.filter((v) => !drop.has(v.id));
    if (keep.length !== x.visits.length) writes[visitsKey(x.site)] = { site: x.site, visits: keep };
    if (keep.length) keepSites.push(x.site);
  }
  writes[VISIT_SITES_KEY] = keepSites;
  await local.set(writes);
  if (drop.size) await local.remove([...drop].map(visitLogKey)).catch(() => undefined);
}

/**
 * Save the tab's visits from its log: the one it is writing, any it moved on from since, and the one
 * it is on now. With endedBy, the visit it is on now ends too. Returns the newest visit written.
 */
async function save(tabId: number, log: LogEntry[], qaNow: QaState | null, endedBy?: VisitEnd): Promise<VisitMeta | null> {
  const segs = segmentsOf(log);
  let cur = open.get(tabId) ?? null;
  let from = 0;
  if (cur) {
    let at = segs.findIndex((s) => s.start === cur!.start && s.site === cur!.site);
    // The tab keeps only its newest entries: a long visit's first page can be gone from it.
    if (at === -1 && segs[0]?.site === cur.site) at = 0;
    if (at === -1) {
      // Its stretch is no longer in the log at all: it ends as last written.
      await endInIndex(cur.site, cur.id, endedBy ?? 'left-site');
      open.delete(tabId);
      cur = null;
    } else from = at;
  }
  let meta: VisitMeta | null = null;
  const incognito = cur?.incognito ?? (await isIncognito(tabId));
  for (let i = from; i < segs.length; i++) {
    const seg = segs[i];
    const next = segs[i + 1];
    const mine = i === from ? cur : null;
    const ends = next ? 'left-site' : endedBy;
    meta = await write(seg, tabId, { cur: mine, endedBy: ends, qa: qaFor(qaNow, next), incognito });
    if (ends) {
      if (open.get(tabId)?.id === meta.id) open.delete(tabId);
      written.delete(meta.id);
    } else open.set(tabId, { id: meta.id, site: seg.site, tabId, start: seg.start, since: meta.since, incognito });
  }
  if (!segs.length && cur && endedBy) {
    await endInIndex(cur.site, cur.id, endedBy);
    open.delete(tabId);
  }
  await saveOpen();
  return meta;
}

function queue<T>(job: () => Promise<T>): Promise<T> {
  const run = chain.then(job, job);
  chain = run.catch(() => undefined);
  return run;
}

/** The tab's log grew: write its visit in a while, with the newest log. Run tabs never call this. */
export function scheduleVisit(tabId: number, log: LogEntry[], qa: () => Promise<QaState | null>): void {
  if (closed.has(tabId)) return;
  latest.set(tabId, { log, qa });
  if (timers.has(tabId)) return;
  timers.set(
    tabId,
    setTimeout(() => {
      timers.delete(tabId);
      const got = latest.get(tabId);
      latest.delete(tabId);
      if (!got || closed.has(tabId)) return;
      void queue(async () => save(tabId, got.log, await got.qa())).catch(() => undefined);
    }, VISIT_SAVE_MS),
  );
}

/**
 * The tab's visit ends now: the tab closed, or its log is about to be cleared. Written with the log as
 * it stands, before the tab's own copy goes. Returns the visit, for a QA run that ended with it.
 */
export function saveVisit(tabId: number, endedBy: VisitEnd, log: LogEntry[], qa: QaState | null): Promise<VisitMeta | null> {
  clearTimeout(timers.get(tabId));
  timers.delete(tabId);
  latest.delete(tabId);
  if (endedBy === 'tab-closed') closed.add(tabId);
  return queue(() => save(tabId, log, qa, endedBy)).catch(() => null);
}

/** A run's tab closed: nothing of it becomes a visit. */
export function forgetTab(tabId: number): void {
  clearTimeout(timers.get(tabId));
  timers.delete(tabId);
  latest.delete(tabId);
  closed.add(tabId);
}

/** The TAM deleted an earlier visit, or every one on the site (id null). A visit still open stays. */
export function deleteVisits(site: string, id: string | null): Promise<number> {
  return queue(async () => {
    const key = visitsKey(site);
    const index = await readOne<SiteVisits>(local, key);
    if (!index) return 0;
    const gone = index.visits.filter((v) => v.endedBy && (id === null || v.id === id));
    if (!gone.length) return 0;
    const keep = index.visits.filter((v) => !gone.includes(v));
    if (keep.length) await local.set({ [key]: { site, visits: keep } });
    else {
      await local.remove(key);
      const sites = (await readOne<string[]>(local, VISIT_SITES_KEY)) ?? [];
      await local.set({ [VISIT_SITES_KEY]: sites.filter((s) => s !== site) });
    }
    await local.remove(gone.map((v) => visitLogKey(v.id)));
    for (const v of gone) written.delete(v.id);
    return gone.length;
  }).catch(() => 0);
}
