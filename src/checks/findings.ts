// Every report the panel shows, run once over a tab's log, and the findings in them: the checks
// that differ, by the page that explains them. The alert dots and the toolbar count are the
// findings the TAM hasn't opened yet. A dot says where to look, not how bad it is.

import { groupByPage, type LogEntry, type PageGroup } from '../shared/log.ts';
import { apiReport, type ApiLoad, type ApiReport } from './api.ts';
import { contextReport, type ContextReport } from './context.ts';
import { errorsReport, type ErrorsReport } from './errors.ts';
import { eventsReport, type EventGroup, type EventRow, type EventsReport } from './events.ts';
import { experiencesReport, type ExperienceLoad, type ExperiencesReport } from './experiences.ts';
import { identityReport, type IdentityReport } from './identity.ts';
import { currentLoad, setupReport, type SetupReport } from './setup.ts';
import type { Check } from './types.ts';

/** The pages a finding can belong to. */
export type FindingPage = 'setup' | 'context' | 'events' | 'api' | 'identity' | 'errors';
export const FINDING_PAGES: FindingPage[] = ['setup', 'context', 'events', 'api', 'identity', 'errors'];

export interface Reports {
  /** The log the reports were made from. */
  log: LogEntry[];
  groups: PageGroup[];
  /** The page load shown: the newest one the watcher saw start. */
  current: PageGroup | null;
  setup: SetupReport | null;
  context: ContextReport;
  events: EventsReport;
  api: ApiReport;
  experiences: ExperiencesReport;
  identity: IdentityReport;
  errors: ErrorsReport;
}

export function reportsOf(log: LogEntry[]): Reports {
  const groups = groupByPage(log);
  const current = currentLoad(groups);
  return {
    log,
    groups,
    current,
    setup: current ? setupReport(current) : null,
    context: contextReport(log),
    events: eventsReport(log),
    api: apiReport(log),
    experiences: experiencesReport(log),
    identity: identityReport(log),
    errors: errorsReport(log),
  };
}

/** The current load's rows on the Events page, API calls and campaigns served. */
export function eventGroupOf(r: Reports): EventGroup | null {
  const t = r.current?.page?.t;
  if (t === undefined) return null;
  // A single-page site's load holds several pages: read them together, as the load they came in.
  const pages = r.events.groups.filter((g) => g.load === t && !g.cut);
  const first = pages.at(-1);
  return first ? { ...first, rows: pages.flatMap((g) => g.rows), checks: pages.flatMap((g) => g.checks) } : null;
}

export function apiLoadOf(r: Reports): ApiLoad | null {
  const t = r.current?.page?.t;
  return t === undefined ? null : r.api.loads.find((l) => l.group.page?.t === t) ?? null;
}

export function experienceLoadOf(r: Reports): ExperienceLoad | null {
  const t = r.current?.page?.t;
  if (t === undefined) return null;
  const pages = r.experiences.loads.filter((l) => l.load === t);
  const first = pages.at(-1);
  return first ? { ...first, script: pages.flatMap((l) => l.script), choose: pages.flatMap((l) => l.choose) } : null;
}

/**
 * How sure the check catalogue is of each check, for ordering: the dashboard leads with the High
 * ones. Checks not listed count as Medium.
 */
const HIGH = new Set([
  'setup.found', 'setup.loaded', 'setup.plain', 'setup.head', 'setup.context-first', 'setup.preconnect', 'setup.data-centre', 'setup.once', 'setup.objects',
  'context.before', 'context.own', 'context.steady', 'context.type', 'context.data', 'context.route', 'context.received',
  // Numbers sent as text, a Purchase without its ID or fired twice, an identify event without a CUID.
  'purchase.once', 'event.twice', 'event.value', 'event.quantity', 'event.itemPrice', 'event.uniqueTransactionId', 'event.cuid',
  'identity.present', 'identity.match', 'identity.server', 'identity.expiry', 'identity.scope', 'identity.secure', 'identity.opt-out',
  'consent.value', 'consent.timing', 'consent.accept',
  'api.ids-sent', 'api.first-cookies', 'api.first-alone', 'api.one-device', 'api.ids-match', 'api.engagement-ids', 'api.clicks', 'api.decisions', 'api.failed',
  'errors.console', 'errors.failed',
]);

export function confidence(id: string): 'high' | 'medium' {
  return HIGH.has(id) ? 'high' : 'medium';
}

/** Checks that differ, High confidence first, in their original order otherwise. */
export function leading(checks: Check[]): Check[] {
  const differs = checks.filter((c) => c.status === 'differs');
  return [...differs.filter((c) => confidence(c.id) === 'high'), ...differs.filter((c) => confidence(c.id) !== 'high')];
}

export interface Finding {
  page: FindingPage;
  /** Stable while the problem stays the same, so a finding opened once stays opened. */
  key: string;
  check: Check;
}

/** The checks of one event row that differ, including its properties, as checks. */
export function rowFindings(row: EventRow): Check[] {
  const name = row.label ?? row.name;
  const out: Check[] = row.props
    .filter((p) => p.status === 'differs')
    .map((p) => ({ id: `event.${p.key.replace(/\s+/g, '-')}`, label: `${name}: ${p.key}`, status: 'differs' as const, detail: `Sent ${p.sent}: ${p.check}`, value: p.sent, ...(p.fix ? { fix: p.fix } : {}) }));
  for (const c of row.checks) if (c.status === 'differs') out.push({ ...c, label: `${name}: ${c.label}` });
  return out;
}

export function findingsOf(r: Reports, now = Infinity): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const f of checksOf(r, (c) => c.status === 'differs', now)) {
    if (seen.has(f.key)) continue;
    seen.add(f.key);
    out.push(f);
  }
  return out;
}

/**
 * Every check the pages show, with the page it is on and its finding key. Event rows add their
 * properties as checks, but only those that differ (the rest aren't checks of their own).
 * The Context page's checks wait until the page load settles (`now`, on the browser's clock), so
 * the dots and the toolbar count don't flicker while a page loads; opened files pass nothing.
 */
export function checksOf(r: Reports, keep: (c: Check) => boolean = () => true, now = Infinity): Finding[] {
  const out: Finding[] = [];
  const add = (page: FindingPage, key: string, c: Check) => {
    if (keep(c)) out.push({ page, key: `${page}:${key}`, check: c });
  };
  for (const c of r.setup?.checks ?? []) add('setup', c.id, c);
  if (now >= r.context.settleAt) for (const c of [...r.context.timing, ...r.context.format, ...r.context.signals]) add('context', c.id, c);
  for (const c of r.events.checks) add('events', c.id, c);
  for (const g of r.events.groups) {
    for (const c of g.checks) add('events', c.id, c);
    for (const row of g.rows) {
      for (const c of rowFindings(row)) add('events', `${c.label}:${c.detail.replace(/^Sent .*?: /, '')}`, c);
      for (const c of row.checks) if (c.status !== 'differs') add('events', `${row.label ?? row.name}: ${c.label}`, { ...c, label: `${row.label ?? row.name}: ${c.label}` });
    }
  }
  for (const c of r.api.checks) add('api', c.id, c);
  for (const l of r.api.loads) for (const c of l.checks) add('api', c.id, c);
  if (r.api.device) add('api', r.api.device.id, r.api.device);
  for (const c of [...r.identity.checks, ...r.identity.consent.checks]) add('identity', c.id, c);
  // A new error or failure is a new finding: its detail is part of its key.
  for (const c of r.errors.checks) add('errors', `${c.id}:${c.detail}`, c);
  return out;
}

/** Findings not yet opened, by page. */
export function unseenByPage(findings: Finding[], seen: ReadonlySet<string>): Record<FindingPage, number> {
  const out: Record<FindingPage, number> = { setup: 0, context: 0, events: 0, api: 0, identity: 0, errors: 0 };
  for (const f of findings) if (!seen.has(f.key)) out[f.page]++;
  return out;
}
