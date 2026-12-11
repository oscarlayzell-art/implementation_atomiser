// Words for the Re-check page: the run's mode, the replay set in a line, the last run's headline
// and the note copied for the site's developers. Kept apart from the page so Node can test them.

import { stampOf } from '../checks/notes.ts';
import { changeLine, type Comparison } from '../checks/recheck.ts';
import type { Plan } from '../checks/recording.ts';
import type { Recording, RunMode, RunRecord } from '../shared/recheck.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export function list(items: string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** 9 Dec, or today and yesterday. */
export function dayText(t: number, now = Date.now()): string {
  const d = new Date(t);
  const n = new Date(now);
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, n)) return 'today';
  if (sameDay(d, new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1))) return 'yesterday';
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** When a run happened, after a noun: "at 18:16" today, "yesterday", "on 9 Dec". */
export function whenText(t: number, now = Date.now()): string {
  const day = dayText(t, now);
  return day === 'today' ? `at ${hhmm(t)}` : day === 'yesterday' ? day : `on ${day}`;
}

/** The start of a count: "since 18:16" today, "since yesterday", "since 9 Dec". */
export function sinceText(t: number, now = Date.now()): string {
  const day = dayText(t, now);
  return `since ${day === 'today' ? hhmm(t) : day}`;
}

export function hhmm(t: number): string {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const MODE_NAME: Record<RunMode, string> = { quick: 'Quick check', full: 'Full check' };

/** What a run of this mode will do, from its replay set. */
export function modeText(plan: Plan, mode: RunMode): string {
  const steps = plan.steps.length;
  const pages = plan.steps.filter((s) => s.kind === 'page');
  const searches = pages.filter((s) => s.pageKind === 'search').length;
  const pagesText = `${plural(pages.length, 'page')}${searches ? ` (${plural(searches, 'search', 'searches')})` : ''}`;
  if (mode === 'quick') return `Accepts the cookie banner, then opens ${pagesText}. ${plural(steps, 'step')}.`;
  const carts = plan.steps.filter((s) => s.kind === 'cart').length;
  const clicks = plan.steps.filter((s) => s.kind === 'click').length;
  const login = plan.steps.some((s) => s.kind === 'login');
  const acts = [
    carts ? `adds to cart on ${plural(carts, 'product')}` : '',
    clicks ? `repeats ${plural(clicks, 'other click')}` : '',
    login ? 'signs in with the test login' : '',
  ].filter(Boolean);
  return `Opens ${pagesText}${acts.length ? `, ${list(acts)}` : ''}. Stops before the order. ${plural(steps, 'step')}.`;
}

/** The replay set in a line: 6 page types · 3 events · 8 selectors. */
export function setSummary(rec: Recording | null, plan: Plan): string {
  if (!rec) return '';
  const signals = [...rec.pages.flatMap((p) => (p.never || p.drop ? [] : p.signals)), ...rec.actions.filter((a) => !a.never && !a.drop).map((a) => a.signal)];
  const events = new Set(signals.filter((s) => s.startsWith('event:')));
  const chooses = new Set(signals.filter((s) => s.startsWith('choose:')));
  const parts = [plural(plan.kinds.length, 'page type')];
  if (events.size) parts.push(plural(events.size, 'event'));
  if (chooses.size) parts.push(plural(chooses.size, 'selector'));
  return parts.join(' · ');
}

/** Full · today 13:12 · 20 steps */
export function runHead(r: RunRecord, now = Date.now()): string {
  return `${r.mode === 'full' ? 'Full' : 'Quick'} · ${dayText(r.started, now)} ${hhmm(r.started)} · ${plural(r.steps.length, 'step')}`;
}

/** The note copied for the site's developers: what changed since the good run, and what didn't count. */
export function changesNote(site: string, run: RunRecord, cmp: Comparison | null, version: string): string {
  const lines: string[] = [];
  lines.push(`Re-check on ${site}: ${MODE_NAME[run.mode].toLowerCase()}, ${stampOf(run.started)}${run.newVisitor ? ', as a new visitor' : ''}.`);
  if (!cmp) {
    lines.push('No good run to compare with yet.');
  } else {
    lines.push(`Compared with the good run of ${stampOf(cmp.good.started)}, ${plural(cmp.compared, 'step')} in both.`);
    lines.push('');
    if (cmp.changes.length) {
      lines.push(`${plural(cmp.changes.length, 'change')} since the good run:`);
      for (const c of cmp.changes) lines.push(`- ${changeLine(c)}`);
    } else {
      lines.push('No changes since the good run.');
    }
    if (cmp.better.length) {
      lines.push('');
      lines.push('Now as expected, where the good run differed:');
      for (const c of cmp.better) lines.push(`- ${changeLine(c)}`);
    }
    if (cmp.controlGroup) lines.push('', 'Every Choose came back NO_DECISION: this visitor may be in DY’s global control group.');
    for (const f of cmp.failed) lines.push(`Didn’t run: ${f}`);
    for (const n of cmp.notCounted) lines.push(`Not counted: ${n}.`);
  }
  for (const p of run.pauses) lines.push(p);
  for (const n of run.notes ?? []) lines.push(n);
  lines.push('', `Implementation Atomiser ${version}`);
  return lines.join('\n');
}
