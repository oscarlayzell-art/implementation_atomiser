// Go-live QA runs kept per site, the account manager's choices on each fix, and what a re-test
// shows against the last run. Ending a run saves it (steps, fixes and every check it saw), so it
// can be shared later and the next run can say what the site's team fixed. A fix counts as fixed
// only when the new run saw the same check pass; one the new run didn't get to is "not re-tested".
// The tool never sets a priority itself. Pure, so it's tested in Node.

import { closesOf, testedOf, type CheckSeen, type FixItem, type FixList, type FixQuestion, type FixReview } from './fixes.ts';
import { summaryText } from './fixes-catalogue.ts';
import { QA_STEPS, qaCounts, stepWord, type QaCounts, type QaEvidence, type QaReport, type QaShow, type QaStatus, type QaStep, type QaStepId } from './qa.ts';
import type { PlanStep } from './recording.ts';
import type { Check } from './types.ts';
import type { ValidationTicket } from './validation-ticket.ts';

export type Priority = 'high' | 'medium' | 'low';
export const PRIORITIES: Priority[] = ['high', 'medium', 'low'];
export const PRIORITY_WORDS: Record<Priority, string> = { high: 'High', medium: 'Medium', low: 'Low' };

/** What the account manager chose for one fix, kept per site and carried from run to run. */
export interface TriageEntry {
  priority?: Priority;
  /** Left out of everything that's shared. It still shows in the panel. */
  excluded?: boolean;
  /** Marked done by hand, or confirmed by a re-test. */
  done?: { t: number; by: 'manual' | 'retest' };
  /** A question the account manager confirmed for the site's team: only these are shared. */
  asked?: boolean;
}
export type Triage = Record<string, TriageEntry>;

/** Per check (`id|label`): how often it passed and differed, and where it passed. */
export interface CoverageEntry {
  ok: number;
  differs: number;
  okPaths: string[];
  /** The first pass's detail, as evidence: "Sent 25.99: price × quantity". */
  okDetail: string | null;
}
export type Coverage = Record<string, CoverageEntry>;

export interface QaRunStep {
  id: string;
  title: string;
  status: QaStatus;
  text: string;
  optional?: boolean;
  // From 0.7.24, a saved step keeps what was behind it, so it opens like a live one.
  auto?: boolean;
  /** Why it wasn't tested, what it would take to tell, or the step that blocked it. */
  reason?: string;
  needs?: string;
  blockedBy?: QaStepId;
  /** Filled from a file a developer recorded, by its name. */
  from?: string;
  /** The checks behind it, those that differ first. */
  checks?: Check[];
  page?: { url: string; t: number } | null;
  evidence?: QaEvidence;
  show?: QaShow;
}

/** How many checks a saved step keeps, and how long each one's detail may run. */
const MAX_STEP_CHECKS = 14;
const MAX_DETAIL = 600;
const clip = (t: string): string => (t.length > MAX_DETAIL ? `${t.slice(0, MAX_DETAIL - 1)}…` : t);

/** A step as a run keeps it. */
export function savedStepOf(s: QaStep): QaRunStep {
  return {
    id: s.id,
    title: s.title,
    status: s.status,
    text: s.text,
    ...(s.optional ? { optional: true } : {}),
    ...(s.auto ? { auto: true } : {}),
    ...(s.reason ? { reason: s.reason } : {}),
    ...(s.needs ? { needs: s.needs } : {}),
    ...(s.blockedBy ? { blockedBy: s.blockedBy } : {}),
    ...(s.from ? { from: s.from } : {}),
    ...(s.checks.length ? { checks: s.checks.slice(0, MAX_STEP_CHECKS).map((c) => ({ id: c.id, label: c.label, status: c.status, detail: clip(c.detail), ...(c.fix ? { fix: c.fix } : {}) })) } : {}),
    ...(s.page ? { page: s.page } : {}),
    ...(s.evidence ? { evidence: { ...s.evidence, rows: s.evidence.rows.slice(0, 30).map((r) => ({ ...r, sent: clip(r.sent), rule: clip(r.rule) })) } } : {}),
    ...(s.show ? { show: s.show } : {}),
  };
}

/** A saved step as the panel shows a live one. A run saved before 0.7.24 has the line it saw, and no checks. */
export function liveStepOf(s: QaRunStep): QaStep {
  const def = QA_STEPS.find((d) => d.id === s.id);
  return {
    id: s.id as QaStepId,
    title: s.title,
    wants: def?.wants ?? '',
    status: s.status,
    text: s.text,
    checks: s.checks ?? [],
    page: s.page ?? null,
    skipped: s.status === 'na',
    optional: !!s.optional,
    auto: s.auto ?? !!def?.auto,
    ...(s.reason ? { reason: s.reason } : {}),
    ...(s.needs ? { needs: s.needs } : {}),
    ...(s.blockedBy ? { blockedBy: s.blockedBy } : {}),
    ...(s.from ? { from: s.from } : {}),
    ...(s.evidence ? { evidence: s.evidence } : {}),
    ...(s.show ? { show: s.show } : {}),
  };
}

/** A run's outcome counts. It has ended, so a step it never reached was not tested. */
export function runCounts(r: Pick<QaRun, 'steps'>): QaCounts {
  return qaCounts(r.steps, true);
}

/** IDs in a saved run's evidence (a customer ID, a hashed email, an order number), for masking it on a shared screen. */
export function runSecrets(r: Pick<QaRun, 'steps'>): string[] {
  const keys = new Set(['cuid', 'hashedEmail', 'uniqueTransactionId']);
  const out = new Set<string>();
  for (const s of r.steps) for (const row of s.evidence?.rows ?? []) {
    const v = row.sent.replace(/^"|"$/g, '');
    if (keys.has(row.key) && v.length >= 6) out.add(v);
  }
  return [...out];
}

export type RunEnd = 'button' | 'tab-closed' | 'left-site' | 'restart' | 'replay';

/** How a replay of a saved run went (from 0.7.8). */
export interface ReplayInfo {
  /** The start of the run it replayed. */
  of: number;
  /** Steps in the journey, and how many it got through. */
  steps: number;
  done: number;
  /** Started as a new visitor, and the first page sent no old _dyid. */
  newVisitor: boolean;
  /** Each time it waited for the TAM, in a sentence. */
  pauses: string[];
  /** Steps that failed or were skipped, in a sentence each. */
  problems: string[];
  /** Why it stopped before the end. */
  stopped?: string;
}

export interface QaRun {
  /** `${site}-${since}`. */
  id: string;
  site: string;
  since: number;
  until: number;
  endedBy: RunEnd;
  skipped: string[];
  /** The Atomiser's version that saved it. */
  version: string;
  /** The saved visit it came from, when its tab closed during the run. */
  visitId?: string;
  loads: number;
  done: number;
  total: number;
  steps: QaRunStep[];
  fixes: FixList;
  coverage: Coverage;
  /** When a run first saw each fix, by fix key, carried from run to run. */
  firstSeen: Record<string, number>;
  /** The implementation validation ticket, as filled from the run (from 0.7.6). */
  ticket?: ValidationTicket;
  /** The pages and clicks to repeat when it's replayed (from 0.7.8). Never what was typed. */
  journey?: PlanStep[];
  /** When the run is a replay of an earlier one (from 0.7.8). */
  replay?: ReplayInfo;
}

export const MAX_RUNS = 10;
export const qaRunsKey = (site: string): string => `qaRuns:${site}`;
export const triageKey = (site: string): string => `triage:${site}`;
/** The starts of runs the account manager deleted, so a closed tab's visit doesn't bring one back. */
export const deletedRunsKey = (site: string): string => `qaRunsDeleted:${site}`;
const MAX_DELETED = 50;

/** The runs without one, and the deleted starts with its start added (newest last, a few dozen kept). */
export function deleteRunFrom(runs: QaRun[], deleted: number[], id: string): { runs: QaRun[]; deleted: number[] } {
  const run = runs.find((r) => r.id === id);
  if (!run) return { runs, deleted };
  return { runs: runs.filter((r) => r.id !== id), deleted: [...deleted.filter((t) => t !== run.since), run.since].slice(-MAX_DELETED) };
}

/** Stable across runs: the catalogue fix's ID, or a check's ID and label. */
export function fixKey(f: Pick<FixItem, 'id' | 'checkLabel'>): string {
  return f.checkLabel ? `${f.id}|${f.checkLabel}` : f.id;
}

/** A question's key in the triage: questions go out only once the account manager asks them. */
export const questionKey = (q: Pick<FixQuestion, 'id'>): string => `q:${q.id}`;

export function coverageOf(seen: CheckSeen[]): Coverage {
  const out: Coverage = {};
  for (const c of seen) {
    const key = `${c.id}|${c.label}`;
    const e = (out[key] ??= { ok: 0, differs: 0, okPaths: [], okDetail: null });
    if (c.status === 'ok') {
      e.ok++;
      if (c.path && !e.okPaths.includes(c.path) && e.okPaths.length < 20) e.okPaths.push(c.path);
      e.okDetail ??= c.detail.length > 200 ? `${c.detail.slice(0, 199)}…` : c.detail;
    } else if (c.status === 'differs') e.differs++;
  }
  return out;
}

/** A finished run, ready to keep. firstSeen carries over from the run before it. */
export function snapshotRun(o: {
  site: string;
  report: QaReport;
  until: number;
  endedBy: RunEnd;
  skipped: string[];
  version: string;
  fixes: FixList;
  coverage: Coverage;
  before: QaRun | null;
  visitId?: string;
  ticket?: ValidationTicket;
  journey?: PlanStep[];
  replay?: ReplayInfo;
}): QaRun {
  const firstSeen: Record<string, number> = {};
  for (const f of o.fixes.fixes) {
    const key = fixKey(f);
    firstSeen[key] = o.before?.firstSeen[key] ?? o.report.since;
  }
  return {
    id: `${o.site}-${o.report.since}`,
    site: o.site,
    since: o.report.since,
    until: o.until,
    endedBy: o.endedBy,
    skipped: o.skipped,
    version: o.version,
    ...(o.visitId ? { visitId: o.visitId } : {}),
    loads: o.report.loads,
    done: o.report.done,
    total: o.report.total,
    steps: o.report.steps.map(savedStepOf),
    fixes: o.fixes,
    coverage: o.coverage,
    firstSeen,
    ...(o.ticket ? { ticket: o.ticket } : {}),
    ...(o.journey?.length ? { journey: o.journey } : {}),
    ...(o.replay ? { replay: o.replay } : {}),
  };
}

/** A saved run's fix list with how each step stood. A run saved before 0.7.24 kept its steps but not `tested`. */
export function runFixes(r: Pick<QaRun, 'fixes' | 'steps'>): FixList {
  return r.fixes.tested ? r.fixes : { ...r.fixes, tested: r.steps.map((s) => testedOf(liveStepOf(s))) };
}

/**
 * A developer's file fills a step a saved run never reached (a HAR of a test order, sent after the
 * run ended): the step is replaced and named for the file, the counts follow, and the fixes the
 * file gives for that step join the run's. A step the run itself saw pass or differ stays as it was.
 */
export function attachToRun(run: QaRun, a: { id: QaStepId; file: string; step: QaStep; fixes: FixItem[] }): QaRun {
  const at = run.steps.findIndex((s) => s.id === a.id);
  if (at < 0 || run.steps[at].status === 'ok' || run.steps[at].status === 'differs' || a.step.status === 'todo') return run;
  const live: QaStep = { ...a.step, from: a.file };
  const steps = run.steps.map((s, i) => (i === at ? savedStepOf(live) : s));
  const c = qaCounts(steps, true);
  const ref = { id: a.id, title: live.title };
  const have = new Set(run.fixes.fixes.map(fixKey));
  const added = a.fixes.filter((f) => !have.has(fixKey(f))).map((f) => ({ ...f, steps: [ref] }));
  const firstSeen = { ...run.firstSeen };
  for (const f of added) firstSeen[fixKey(f)] ??= run.since;
  const word = stepWord(live, true);
  // The ticket was filled from the run's log, which is gone: say what the file added, so it agrees with the steps.
  const ticket = run.ticket && {
    ...run.ticket,
    fields: run.ticket.fields.map((f) => {
      if (f.name === 'Other Notes') return { ...f, value: `${f.value}; ${live.title} filled later from ${a.file}: ${word.charAt(0).toLowerCase()}${word.slice(1)}` };
      if (f.name === 'Additional Events' && a.id === 'confirmation') return { ...f, value: f.value.replace(/Purchase \((not seen in this run|not tested: [^)]*|tried, DY saw nothing)\)/, `Purchase (from ${a.file}: ${live.status === 'ok' ? 'OK' : word.toLowerCase()})`) };
      return f;
    }),
  };
  return {
    ...run,
    steps,
    done: c.ok,
    total: c.ok + c.differs + c.missed + c.blocked + c.cannotTell + c.togo + c.notTested,
    fixes: { ...run.fixes, fixes: [...run.fixes.fixes, ...added], tested: runFixes(run).tested!.map((t) => (t.id === a.id ? testedOf(live) : t)) },
    firstSeen,
    ...(ticket ? { ticket } : {}),
  };
}

/** Newest first, one per start time, the last MAX_RUNS. */
export function addRun(runs: QaRun[], run: QaRun): QaRun[] {
  return [run, ...runs.filter((r) => r.id !== run.id)].sort((a, b) => b.since - a.since).slice(0, MAX_RUNS);
}

/** The run a run started at `since` is compared with: the newest that ended before it began. */
export function previousRun(runs: QaRun[], since: number): QaRun | null {
  return runs.filter((r) => r.since < since && r.until <= since).sort((a, b) => b.since - a.since)[0] ?? null;
}

// ---- A re-test against the last run ----------------------------------------------------------------

export type RetestState = 'fixed' | 'still' | 'untested' | 'new';

export interface RetestItem {
  key: string;
  state: RetestState;
  /** The fix as this run saw it, or as the last run did when this one hasn't seen it. */
  fix: FixItem;
  /** One line: the evidence for fixed, what to do for not re-tested, how often for the rest. */
  how: string;
}

export interface Comparison {
  against: { id: string; since: number; until: number };
  items: RetestItem[];
  counts: Record<RetestState, number>;
  /** The last run's status for each QA step, for "Seen pass, was Differs". */
  steps: Record<string, QaStatus>;
}

const stop = (t: string): string => (/[.!?…]$/.test(t) ? t : `${t}.`);

function entriesFor(coverage: Coverage, c: { id: string; label?: string }): CoverageEntry[] {
  return Object.entries(coverage).filter(([k]) => (c.label ? k === `${c.id}|${c.label}` : k.startsWith(`${c.id}|`))).map(([, e]) => e);
}

function retestHint(f: FixItem): string {
  if (f.id === 'add-to-cart-value') return 'Add a product to the basket to re-test it.';
  if (f.id === 'api-clicks') return 'Click content from an API campaign to re-test it.';
  if (f.id === 'skus-as-numbers' && f.paths?.[0]) return `Open ${f.paths[0]} again${f.checks[0] === 'context.data' && /basket|CART/i.test(f.developer.title) ? ' with a product in the basket' : ''} to re-test it.`;
  const path = f.paths?.[0];
  if (path) return `Open ${path} again to re-test it.`;
  return 'This run hasn’t checked it yet.';
}

/** The last run's fixes against this run's: fixed, still there, not re-tested, or new. */
export function compareRuns(prev: QaRun, cur: { fixes: FixList; coverage: Coverage }): Comparison {
  const items: RetestItem[] = [];
  const now = new Map(cur.fixes.fixes.map((f) => [fixKey(f), f]));
  for (const f of prev.fixes.fixes) {
    const key = fixKey(f);
    const again = now.get(key);
    if (again) {
      items.push({ key, state: 'still', fix: again, how: stop(again.business.seen) });
      continue;
    }
    const lead = closesOf(f)[0];
    const entries = lead ? entriesFor(cur.coverage, lead) : [];
    // A fix about certain pages (no page view on /account/login, or the context the Context page
    // judged, which is one load's) is re-tested on those pages. Others, such as an event's value,
    // pass wherever they're seen.
    const perPage = f.id === 'page-views-none' || !!lead?.id.startsWith('context.');
    const onPages = perPage && f.paths?.length ? f.paths : null;
    const passed = entries.filter((e) => e.ok > 0 && (!onPages || e.okPaths.some((p) => onPages.includes(p))));
    if (entries.some((e) => e.differs > 0)) items.push({ key, state: 'still', fix: f, how: 'Seen again.' });
    else if (passed.length) {
      const detail = passed.map((e) => e.okDetail).find((d) => d);
      const n = passed.reduce((s, e) => s + e.ok, 0);
      items.push({ key, state: 'fixed', fix: f, how: detail ? stop(detail) : `Seen as DY expects ${n === 1 ? 'once' : `${n} times`}.` });
    } else items.push({ key, state: 'untested', fix: f, how: retestHint(f) });
  }
  const before = new Set(prev.fixes.fixes.map(fixKey));
  for (const f of cur.fixes.fixes) if (!before.has(fixKey(f))) items.push({ key: fixKey(f), state: 'new', fix: f, how: stop(f.business.seen) });
  const counts: Record<RetestState, number> = { fixed: 0, still: 0, untested: 0, new: 0 };
  for (const i of items) counts[i.state]++;
  return {
    against: { id: prev.id, since: prev.since, until: prev.until },
    items,
    counts,
    steps: Object.fromEntries(prev.steps.map((s) => [s.id, s.status])),
  };
}

/** After a re-test: what it confirmed is done, and a done fix it saw again is open again. */
export function triageAfter(triage: Triage, c: Comparison, t: number): Triage {
  const next: Triage = { ...triage };
  for (const i of c.items) {
    const e = next[i.key] ?? {};
    if (i.state === 'fixed' && !e.done) next[i.key] = { ...e, done: { t, by: 'retest' } };
    if ((i.state === 'still' || i.state === 'new') && e.done) {
      const { done: _done, ...rest } = e;
      next[i.key] = rest;
    }
  }
  return next;
}

// ---- What's shared -----------------------------------------------------------------------------------

const RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 };
/** A fix with no priority reads as Medium (the TAM's call, 14 Dec 2026), in the order and in every output. */
export const priorityOf = (p: Priority | null | undefined): Priority => p ?? 'medium';
/**
 * The order Share sends fixes in: High, Medium, Low, with a fix that has no priority among the
 * Medium ones. Until a priority is set, the fixes where DY received nothing lead their group.
 */
const sendOrder = (priority: Priority | null | undefined, nothing: boolean | undefined): number => RANK[priorityOf(priority)] * 2 + (!priority && nothing ? 0 : 1);

/** A fix's choices. The cookie ticket takes over the ones made on the separate _dyid_server fixes of builds before 0.7.24. */
export function triageOf(triage: Triage, f: Pick<FixItem, 'id' | 'checkLabel' | 'checks'>): TriageEntry {
  const own = triage[fixKey(f)];
  if (own || f.id !== 'dyid-server') return own ?? {};
  const old = Object.keys(triage).find((k) => f.checks.some((c) => k.startsWith(`${c}|`)));
  return old ? triage[old] : {};
}

/**
 * The fix list as it's shared: left-out fixes gone, done ones moved to "fixed", the last run's
 * fixes this run hasn't re-tested carried over, and each fix's priority, High first.
 */
export function reviewOf(list: FixList, o: { triage: Triage; comparison?: Comparison | null; firstSeen?: Record<string, number> }): FixList {
  const { triage } = o;
  const c = o.comparison ?? null;
  const state = new Map(c?.items.map((i) => [i.key, i]) ?? []);
  const fixed: FixReview['fixed'] = [];
  let left = 0;
  const kept: FixItem[] = [];
  const consider = [...list.fixes, ...(c?.items.filter((i) => i.state === 'untested').map((i) => i.fix) ?? [])];
  for (const f of consider) {
    const key = fixKey(f);
    const t = triageOf(triage, f);
    if (t.excluded) {
      left++;
      continue;
    }
    const s = state.get(key);
    if (t.done && s?.state !== 'still' && s?.state !== 'new') {
      fixed.push({ key, title: f.business.fixed ?? f.business.title, how: t.done.by === 'retest' && s?.state === 'fixed' ? s.how : 'Marked done by your DY contact.', at: t.done.t, by: t.done.by });
      continue;
    }
    const since = o.firstSeen?.[key];
    kept.push({
      ...f,
      ...(t.priority ? { priority: t.priority } : {}),
      ...(since !== undefined && list.from !== null && since < list.from ? { since } : {}),
      ...(s && s.state !== 'fixed' ? { retest: s.state } : {}),
    });
  }
  // Fixed by this run but not marked yet (the run is still going): shared as fixed all the same.
  for (const i of c?.items ?? []) {
    if (i.state !== 'fixed' || triage[i.key]?.excluded || fixed.some((x) => x.key === i.key)) continue;
    fixed.push({ key: i.key, title: i.fix.business.fixed ?? i.fix.business.title, how: i.how, at: triage[i.key]?.done?.t ?? null, by: 'retest' });
  }
  // A line that names another fix holds only while that fix is shared too.
  const shared = new Set(kept.map((f) => f.id));
  const alone = (f: FixItem): FixItem => {
    const gone = (f.refs ?? []).filter((r) => !shared.has(r.fix));
    if (!gone.length) return f;
    const lines = gone.map((r) => r.line);
    const steps = gone.flatMap((r) => r.alone ?? []).filter((x) => !f.ai.humanSteps.includes(x));
    return { ...f, developer: { ...f.developer, watch: f.developer.watch.filter((w) => !lines.includes(w)) }, ai: { ...f.ai, humanSteps: [...f.ai.humanSteps, ...steps] } };
  };
  const fixes = kept.map((f, i) => ({ f: alone(f), i })).sort((a, b) => sendOrder(a.f.priority, a.f.nothing) - sendOrder(b.f.priority, b.f.nothing) || a.i - b.i).map((x) => x.f);
  const outcomes = [...new Set(fixes.map((f) => f.outcome).filter((x): x is string => !!x))];
  // Questions go to the site's team only once the account manager has confirmed them.
  const questions = list.questions.filter((q) => triage[questionKey(q)]?.asked);
  return {
    ...list,
    fixes,
    questions,
    summary: summaryText(list.installed, outcomes, fixes.length, questions.length),
    review: { against: c ? { since: c.against.since, until: c.against.until } : null, fixed, left, unasked: list.questions.length - questions.length },
  };
}

// ---- The Fixes tab -----------------------------------------------------------------------------------

export interface TriageRow {
  key: string;
  fix: FixItem;
  priority: Priority | null;
  state: 'open' | 'excluded' | 'done';
  done: TriageEntry['done'] | null;
  /** Against the last run, when there is one. */
  retest: RetestState | null;
  how: string | null;
}

/**
 * Every fix the Fixes tab lists: this run's, the last run's that this one fixed or hasn't re-tested,
 * and the account manager's choice on each. Open ones come in the order Share sends them.
 */
export function triageRows(list: FixList, o: { triage: Triage; comparison?: Comparison | null }): TriageRow[] {
  const c = o.comparison ?? null;
  const state = new Map(c?.items.map((i) => [i.key, i]) ?? []);
  const fixes = [...list.fixes, ...(c?.items.filter((i) => i.state === 'untested' || i.state === 'fixed').map((i) => i.fix) ?? [])];
  const rows = fixes.map((fix, i): TriageRow & { i: number } => {
    const key = fixKey(fix);
    const t = triageOf(o.triage, fix);
    const s = state.get(key) ?? null;
    // A fix this run confirmed, or one marked done that this run hasn't seen again.
    const done = s?.state === 'fixed' || (!!t.done && s?.state !== 'still' && s?.state !== 'new');
    return {
      i,
      key,
      fix,
      priority: t.priority ?? null,
      state: t.excluded ? 'excluded' : done ? 'done' : 'open',
      done: t.done ?? (s?.state === 'fixed' ? { t: list.to ?? 0, by: 'retest' } : null),
      retest: s?.state ?? null,
      how: s?.how ?? null,
    };
  });
  const order = (r: TriageRow) => (r.state === 'open' ? 0 : r.state === 'excluded' ? 1 : 2);
  const prank = (r: TriageRow) => sendOrder(r.priority, r.fix.nothing);
  return rows.sort((a, b) => order(a) - order(b) || prank(a) - prank(b) || a.i - b.i).map(({ i: _i, ...r }) => r);
}
