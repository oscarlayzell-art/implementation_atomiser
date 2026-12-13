// Saved Go-live QA runs and the account manager's choices on fixes, in chrome.storage.local per
// site, so they outlive the tab and the browser session (incognito windows share it). The logic is
// in src/checks/qa-runs.ts; this only reads and writes.

import { checksSeen, fixList } from '../checks/fixes.ts';
import { reportsOf } from '../checks/findings.ts';
import type { QaReport } from '../checks/qa.ts';
import { addRun, compareRuns, coverageOf, qaRunsKey, snapshotRun, triageAfter, triageKey, type QaRun, type RunEnd, type Triage, type TriageEntry } from '../checks/qa-runs.ts';
import type { LogEntry } from '../shared/log.ts';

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
}): Promise<QaRun> {
  const r = reportsOf(o.log);
  const fixes = fixList(o.log, { version: o.version, reports: r });
  const coverage = coverageOf(checksSeen(o.log, r));
  const until = Math.max(o.report.since, ...o.log.map((e) => e.t).filter((t) => Number.isFinite(t)));
  const run = snapshotRun({ site: o.site, report: o.report, until, endedBy: o.endedBy, skipped: o.skipped, version: o.version, fixes, coverage, before: o.before, ...(o.visitId ? { visitId: o.visitId } : {}) });
  const key = qaRunsKey(o.site);
  await chrome.storage.local.set({ [key]: addRun(await read<QaRun[]>(key, []), run) });
  if (o.before) {
    const tk = triageKey(o.site);
    await chrome.storage.local.set({ [tk]: triageAfter(await read<Triage>(tk, {}), compareRuns(o.before, run), until) });
  }
  return run;
}
