// Saved Go-live QA runs and the account manager's choices on fixes, in chrome.storage.local per
// site, so they outlive the tab and the browser session (incognito windows share it). The logic is
// in src/checks/qa-runs.ts; this only reads and writes.

import { checksSeen, fixList, qaSeen } from '../checks/fixes.ts';
import { reportsOf } from '../checks/findings.ts';
import { optionsOf, qaReport, type QaReport, type QaStepId } from '../checks/qa.ts';
import { validationTicket } from '../checks/validation-ticket.ts';
import { addRun, attachToRun, compareRuns, coverageOf, deletedRunsKey, deleteRunFrom, MAX_RUNS, previousRun, qaRunsKey, snapshotRun, triageAfter, triageKey, type QaRun, type ReplayInfo, type RunEnd, type Triage, type TriageEntry } from '../checks/qa-runs.ts';
import { journeyOf, type PlanStep } from '../checks/recording.ts';
import type { LogEntry } from '../shared/log.ts';
import { browserName } from './view.ts';
import { visitLogKey, visitsKey, type SiteVisits } from '../shared/visits.ts';

async function read<T>(key: string, fallback: T): Promise<T> {
  return ((await chrome.storage.local.get(key))[key] ?? fallback) as T;
}

/** One fix's choices; an empty entry is removed. */
export async function setTriage(site: string, key: string, e: TriageEntry): Promise<void> {
  const k = triageKey(site);
  const t = { ...(await read<Triage>(k, {})) };
  const clean = Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined && v !== false)) as TriageEntry;
  if (Object.keys(clean).length) t[key] = clean;
  else delete t[key];
  await chrome.storage.local.set({ [k]: t });
}

/** Delete a saved run, for good: a closed tab's visit won't bring it back. */
export async function deleteRun(site: string, id: string): Promise<void> {
  const key = qaRunsKey(site);
  const dk = deletedRunsKey(site);
  const next = deleteRunFrom(await read<QaRun[]>(key, []), await read<number[]>(dk, []), id);
  await chrome.storage.local.set({ [key]: next.runs, [dk]: next.deleted });
}

/** A developer's file fills a step of a saved run (attachToRun): the run is kept again with it. */
export async function attachRun(site: string, id: string, a: Parameters<typeof attachToRun>[1]): Promise<boolean> {
  const key = qaRunsKey(site);
  const runs = await read<QaRun[]>(key, []);
  const run = runs.find((r) => r.id === id);
  if (!run) return false;
  const next = attachToRun(run, a);
  if (next === run) return false;
  await chrome.storage.local.set({ [key]: runs.map((r) => (r.id === id ? next : r)) });
  return true;
}

/**
 * Keep a run that has ended: its steps, its fixes and every check it saw. Against the run before
 * it, what it confirmed is marked done and a done fix it saw again opens again.
 */
export async function saveRun(o: {
  site: string;
  log: LogEntry[];
  report: QaReport;
  skipped: string[];
  endedBy: RunEnd;
  version: string;
  before: QaRun | null;
  visitId?: string;
  /** The API page's marks on clicks checked in DY's API logs. */
  logMark?: (t: number) => 'found' | 'missing' | undefined;
  /** A replay keeps the journey it repeated (with any button it learned); a run by hand, the one it took. */
  journey?: PlanStep[];
  replay?: ReplayInfo;
}): Promise<QaRun> {
  const r = reportsOf(o.log);
  // What the steps caught is shared with the run's fixes, and each step counts for a re-test.
  const fixes = fixList(o.log, { version: o.version, reports: r, qa: o.report, browser: browserName(), ...(o.logMark ? { logMark: o.logMark } : {}) });
  const coverage = coverageOf([...checksSeen(o.log, r), ...qaSeen(o.report)]);
  const until = Math.max(o.report.since, ...o.log.map((e) => e.t).filter((t) => Number.isFinite(t)));
  // The validation ticket is kept with the run, as the log isn't.
  const ticket = validationTicket(o.log, { version: o.version, qa: o.report, reports: r });
  // The journey, so the run can be replayed: its pages and the clicks DY answered, in order.
  const journey = o.journey ?? journeyOf(o.log, o.site);
  const run = snapshotRun({ site: o.site, report: o.report, until, endedBy: o.endedBy, skipped: o.skipped, version: o.version, fixes, coverage, before: o.before, ticket, journey, ...(o.replay ? { replay: o.replay } : {}), ...(o.visitId ? { visitId: o.visitId } : {}) });
  const key = qaRunsKey(o.site);
  await chrome.storage.local.set({ [key]: addRun(await read<QaRun[]>(key, []), run) });
  if (o.before) {
    const tk = triageKey(o.site);
    await chrome.storage.local.set({ [tk]: triageAfter(await read<Triage>(tk, {}), compareRuns(o.before, run), until) });
  }
  return run;
}

/**
 * A run whose tab closed before End (or Chrome restarted) is kept by its visit (src/shared/visits.ts:
 * the visit's QA state and its log). It becomes a saved run the next time the panel shows the site,
 * the same as if End had been clicked when the tab went. A run already saved (End, then the tab
 * closed) is matched by its start.
 */
const pending = new Map<string, Promise<number>>();

export function savePendingRuns(site: string, version: string): Promise<number> {
  // One at a time per site: the visit index changes every few seconds while a tab is on the site.
  let p = pending.get(site);
  if (!p) {
    p = savePending(site, version).finally(() => pending.delete(site));
    pending.set(site, p);
  }
  return p;
}

async function savePending(site: string, version: string): Promise<number> {
  const index = await read<SiteVisits | null>(visitsKey(site), null);
  const deleted = new Set(await read<number[]>(deletedRunsKey(site), []));
  let saved = 0;
  // Oldest first, so each is compared with the run before it.
  for (const v of [...(index?.visits ?? [])].reverse()) {
    if (!v.qa || (v.endedBy !== 'tab-closed' && v.endedBy !== 'restart')) continue;
    const runs = await read<QaRun[]>(qaRunsKey(site), []);
    if (runs.some((r) => r.since === v.qa!.since) || deleted.has(v.qa.since)) continue;
    // Older than every kept run, with the list full: it would drop out straight away.
    if (runs.length >= MAX_RUNS && runs.every((r) => r.since > v.qa!.since)) continue;
    const log = (await read<LogEntry[]>(visitLogKey(v.id), [])).filter((e) => e.t >= v.qa!.since);
    if (!log.length) continue;
    const skipped = (v.qa.skipped ?? []) as QaStepId[];
    await saveRun({ site, log, report: qaReport(log, v.qa.since, optionsOf(v.qa)), skipped, endedBy: v.endedBy, version, before: previousRun(runs, v.qa.since), visitId: v.id });
    saved++;
  }
  return saved;
}
