// The comparison with the good run. A run keeps what DY did on each step as shapes: the page type
// and how its data looked, the events with the type of each property, which Choose selectors
// decided, and every check's status. Never IDs, prices or which variation was served: those change
// from visitor to visitor. Two runs differ only where those shapes differ.

import { chooseRequest, isNoDecision } from '../shared/api.ts';
import { alignNotes, groupByPage, type LogEntry, type PageGroup } from '../shared/log.ts';
import {
  KIND_LABEL,
  pageKey,
  pageKindOf,
  type Area,
  type CheckMark,
  type EventShape,
  type PageKind,
  type RunMode,
  type RunRecord,
  type Shape,
  type SiteRuns,
  type StepKind,
  type StepResult,
} from '../shared/recheck.ts';
import type { EventRow } from './events.ts';
import { apiLoadOf, eventGroupOf, reportsOf, type Finding, type Reports } from './findings.ts';
import { dpxEvent, pageViews, type Ctx } from './signals.ts';
import type { Check, CheckStatus } from './types.ts';

export function areaOf(id: string): Area {
  if (id.startsWith('setup.')) return 'Setup';
  if (id.startsWith('context.')) return 'Context';
  if (id.startsWith('api.')) return 'API calls';
  if (id.startsWith('identity.') || id.startsWith('consent.')) return 'Identity';
  if (id.startsWith('errors.')) return 'Errors';
  return 'Events';
}

const RANK: Record<CheckStatus, number> = { differs: 3, ok: 2, unknown: 1, na: 0 };

/** Checks by ID; where one ID shows more than once, the one that differs wins. */
export function marksOf(checks: Check[], area?: Area): Record<string, CheckMark> {
  const out: Record<string, CheckMark> = {};
  for (const c of checks) {
    const had = out[c.id];
    if (!had || RANK[c.status] > RANK[had.s]) out[c.id] = { s: c.status, label: c.label, detail: c.detail, area: area ?? areaOf(c.id) };
  }
  return out;
}

/** A value's type in words, never the value. */
export function typeWord(v: unknown): string {
  if (v === null || v === undefined || v === '') return 'empty';
  if (Array.isArray(v)) return 'a list';
  if (typeof v === 'number') return 'a number';
  if (typeof v === 'string') return /^-?\d+(\.\d+)?$/.test(v.trim()) ? 'text holding a number' : 'text';
  if (typeof v === 'boolean') return 'true or false';
  return 'an object';
}

/** Each property's type, and for a list of objects (a cart) the type of each of its items' properties. */
export function propTypes(props: Record<string, unknown> | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!props) return out;
  for (const [k, v] of Object.entries(props)) {
    if (k === 'dyType') continue;
    out[k] = typeWord(v);
    if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
      const items = new Map<string, Set<string>>();
      for (const item of v.slice(0, 20) as Array<Record<string, unknown>>) {
        for (const [ik, iv] of Object.entries(item)) {
          const set = items.get(ik) ?? new Set<string>();
          set.add(typeWord(iv));
          items.set(ik, set);
        }
      }
      for (const [ik, types] of items) out[`${k}[].${ik}`] = [...types].sort().join(' or ');
    }
  }
  return out;
}

/** How a context's data looked: no data, empty, 1 item, several items, text, an object. */
export function dataWord(c: Ctx | null): string {
  const d = c?.data;
  if (d === undefined || d === null) return 'no data';
  if (Array.isArray(d)) return d.length === 0 ? 'empty' : d.length === 1 ? '1 item' : 'several items';
  if (typeof d === 'string') return d ? 'text' : 'empty';
  return 'an object';
}

function mergeTypes(a: string | undefined, b: string): string {
  if (!a || a === b) return b;
  return [...new Set([...a.split(' or '), ...b.split(' or ')])].sort().join(' or ');
}

/** dpx events as shapes, with each property's check and the event's own checks. */
export function eventShapes(rows: EventRow[]): Record<string, EventShape> {
  const out: Record<string, EventShape> = {};
  for (const row of rows) {
    if (row.source !== 'dpx') continue;
    const key = row.dyType ?? row.name;
    const ev = dpxEvent(row.entry);
    const shape = out[key] ?? { name: row.label ?? row.name, count: 0, props: {}, checks: {} };
    shape.count++;
    for (const [p, t] of Object.entries(propTypes(ev.props))) shape.props[p] = mergeTypes(shape.props[p], t);
    const checks: Check[] = row.props
      .filter((p) => p.status && !p.sub)
      .map((p) => ({ id: `prop:${p.key}`, label: `${p.key}: ${p.check}`, status: p.status!, detail: `Sent ${p.sent}` }));
    const marks = marksOf([...checks, ...row.checks], 'Events');
    for (const [id, m] of Object.entries(marks)) if (!shape.checks[id] || RANK[m.s] > RANK[shape.checks[id].s]) shape.checks[id] = m;
    out[key] = shape;
  }
  return out;
}

/** The shape of the report's current load. Events in the skipped windows belong to actions. */
export function loadShape(r: Reports, skip: (t: number) => boolean = () => false): Shape | null {
  const g = r.current;
  if (!g?.page) return null;
  const views = pageViews(g);
  const first = views[0]?.ctx ?? null;
  const egroup = eventGroupOf(r);
  const load = apiLoadOf(r);
  const chooses: Shape['chooses'] = {};
  const variations: Shape['variations'] = {};
  for (const call of load?.calls ?? []) {
    if (call.kind !== 'choose') continue;
    for (const c of call.answer?.choices ?? []) {
      if (!c.name) continue;
      chooses[c.name] = isNoDecision(c) && chooses[c.name] !== 'decided' ? 'no-decision' : 'decided';
      if (!isNoDecision(c)) variations[c.name] = c.variations.map((v) => v.id ?? '?').sort().join(',');
    }
    // A selector asked for with no answer kept: still a selector asked for.
    if (!call.answer) for (const name of call.request?.names ?? chooseRequest(call.entry.body?.value).names) chooses[name] ??= 'no-decision';
  }
  const checks = marksOf([
    ...(r.setup?.checks ?? []),
    ...r.context.timing,
    ...r.context.format,
    ...r.context.signals,
    ...(egroup?.checks ?? []),
    ...(load?.checks ?? []),
    ...r.errors.checks,
  ]);
  return {
    ctx: views.length ? { type: first?.type ?? null, data: dataWord(first) } : null,
    views: views.length,
    events: eventShapes((egroup?.rows ?? []).filter((row) => !skip(row.t))),
    chooses,
    variations,
    checks,
  };
}

/** A step of a run, as the runner timed it. */
export interface StepWindow {
  key: string;
  kind: StepKind;
  from: number;
  to: number;
}

export interface RunShapes {
  shapes: Map<string, Shape>;
  visit: Record<string, CheckMark>;
  allNoDecision: boolean;
  chooses: number;
}

function flatten(groups: PageGroup[]): LogEntry[] {
  return groups.flatMap((g) => (g.page ? [g.page, ...g.entries] : g.entries));
}

/** Shapes for each step of a run, from the run tab's log. */
export function shapeRun(log: LogEntry[], steps: StepWindow[]): RunShapes {
  const aligned = alignNotes(log);
  const groups = groupByPage(aligned);
  const all = reportsOf(aligned);
  const actionWindows = steps.filter((s) => s.kind !== 'page' && s.kind !== 'login').map((s) => [s.from, s.to + 1000] as const);
  const inAction = (t: number) => actionWindows.some(([a, b]) => t >= a && t <= b);
  const shapes = new Map<string, Shape>();
  const started = (g: PageGroup) => g.entries.some((e) => e.k === 'note' && e.kind === 'start');
  for (const s of steps) {
    if (s.kind === 'page' || s.kind === 'login') {
      // The load the step opened: the first one the watcher saw start in the step's time.
      const i = groups.findIndex((g) => g.page && !g.page.speculative && g.page.t >= s.from - 100 && g.page.t <= s.to && started(g));
      if (i < 0) continue;
      const r = reportsOf(flatten(groups.slice(0, i + 1)));
      if (r.current?.page?.t !== groups[i].page!.t) continue;
      const shape = loadShape(r, inAction);
      if (shape) shapes.set(s.key, shape);
    } else {
      const rows = all.events.groups.flatMap((g) => g.rows).filter((row) => row.t >= s.from && row.t <= s.to + 1000);
      shapes.set(s.key, { ctx: null, views: 0, events: eventShapes(rows), chooses: {}, variations: {}, checks: {} });
    }
  }
  const choices = all.api.calls.filter((c) => c.kind === 'choose').flatMap((c) => c.answer?.choices ?? []);
  return {
    shapes,
    visit: marksOf([...all.events.checks, ...all.api.checks, ...(all.api.device ? [all.api.device] : []), ...all.identity.checks, ...all.identity.consent.checks]),
    allNoDecision: choices.length > 0 && choices.every(isNoDecision),
    chooses: choices.length,
  };
}

// ---- Two runs side by side ---------------------------------------------------------------------------------

export interface Change {
  /** What changed, for grouping the same change across steps. */
  key: string;
  area: Area;
  /** The type of page it happened on; null for checks across the run. */
  kind: PageKind | null;
  /** What happened now, in a line. Code (property and field names) between backticks. */
  what: string;
  /** What the check found now, when the change is a check's. */
  detail: string | null;
  /** How it was in the good run. */
  was: string;
  /** Steps it happened on, of the steps of that kind both runs did. */
  count: number;
  of: number;
  /** Address patterns of the steps it happened on. */
  where: string[];
  /** Now as expected where the good run differed. */
  better: boolean;
}

export interface Comparison {
  good: RunRecord;
  changes: Change[];
  better: Change[];
  /** Differences that don't count, in a line each: variations served. */
  notCounted: string[];
  /** Steps only one of the two runs did. */
  unmatched: { missing: number; added: number };
  /** Steps the good run did that failed now, in words. */
  failed: string[];
  /** Every Choose came back NO_DECISION now, but not in the good run: the visitor may be in the control group. */
  controlGroup: boolean;
  /** Steps compared. */
  compared: number;
}

interface Hit {
  key: string;
  area: Area;
  what: string;
  detail: string | null;
  was: string;
  better: boolean;
}

const ucfirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Differences between two shapes of the same step. */
export function diffShapes(good: Shape, now: Shape): Hit[] {
  const out: Hit[] = [];
  const hit = (key: string, area: Area, what: string, was: string, detail: string | null = null, better = false) => out.push({ key, area, what, was, detail, better });
  if (good.ctx && !now.ctx) hit('views:none', 'Events', 'DY got no page view', 'A page view in the good run');
  else if (!good.ctx && now.ctx) hit('views:new', 'Events', 'DY got a page view', 'No page view in the good run');
  if (good.ctx && now.ctx) {
    if (good.ctx.type !== now.ctx.type) hit(`ctx.type:${good.ctx.type}>${now.ctx.type}`, 'Context', `DY was told ${now.ctx.type ?? 'no type'}`, `${good.ctx.type ?? 'No type'} in the good run`);
    else if (good.ctx.data !== now.ctx.data) hit(`ctx.data:${good.ctx.data}>${now.ctx.data}`, 'Context', `\`data\` was ${now.ctx.data}`, `${ucfirst(good.ctx.data)} in the good run`);
  }
  if (good.views && now.views && good.views !== now.views) {
    hit(`views:${good.views}>${now.views}`, 'Events', `${now.views} page views on the load`, `${good.views} in the good run`);
  }
  for (const [k, g] of Object.entries(good.events)) {
    const n = now.events[k];
    if (!n) {
      hit(`ev.missing:${k}`, 'Events', `${g.name} wasn't sent`, 'Sent in the good run');
      continue;
    }
    for (const [p, t] of Object.entries(g.props)) {
      const nt = n.props[p];
      if (nt === undefined) hit(`ev.prop.missing:${k}:${p}`, 'Events', `${n.name}: \`${p}\` wasn't sent`, 'Sent in the good run');
      else if (nt !== t) hit(`ev.prop.type:${k}:${p}:${t}>${nt}`, 'Events', `${n.name}: \`${p}\` was sent as ${nt}`, `${ucfirst(t)} in the good run`);
    }
    for (const p of Object.keys(n.props)) if (!(p in g.props) && !p.includes('[].')) hit(`ev.prop.new:${k}:${p}`, 'Events', `${n.name}: \`${p}\` was sent`, 'Not in the good run');
    for (const [id, m] of Object.entries(n.checks)) {
      const gm = g.checks[id];
      if (!gm || id.startsWith('prop:')) continue;
      if (gm.s === 'ok' && m.s === 'differs') hit(`ev.check:${k}:${id}`, 'Events', `${n.name}: ${m.label}`, 'As expected in the good run', m.detail);
      if (gm.s === 'differs' && m.s === 'ok') hit(`ev.check:${k}:${id}`, 'Events', `${n.name}: ${m.label}`, 'Differed in the good run', m.detail, true);
    }
  }
  for (const [k, n] of Object.entries(now.events)) if (!good.events[k]) hit(`ev.new:${k}`, 'Events', `${n.name} was sent`, 'Not in the good run');
  for (const [name, g] of Object.entries(good.chooses)) {
    const n = now.chooses[name];
    if (!n) hit(`ch.missing:${name}`, 'API calls', `Choose didn't ask for ${name}`, 'Asked for in the good run');
    else if (g === 'decided' && n === 'no-decision') hit(`ch.nd:${name}`, 'API calls', `${name} returned NO_DECISION`, 'Decided in the good run');
    else if (g === 'no-decision' && n === 'decided') hit(`ch.d:${name}`, 'API calls', `${name} decided`, 'NO_DECISION in the good run');
  }
  for (const name of Object.keys(now.chooses)) if (!(name in good.chooses)) hit(`ch.new:${name}`, 'API calls', `Choose asked for ${name}`, 'Not in the good run');
  for (const [id, m] of Object.entries(now.checks)) {
    const gm = good.checks[id];
    if (!gm) continue;
    if (gm.s === 'ok' && m.s === 'differs') hit(`chk:${id}`, m.area, m.label, 'As expected in the good run', m.detail);
    if (gm.s === 'differs' && m.s === 'ok') hit(`chk:${id}`, m.area, m.label, 'Differed in the good run', m.detail, true);
  }
  return out;
}

/**
 * Whether a step of the good run had what a change is about, so "2 of 5" counts only the steps where
 * it could have happened: an event's change among the steps that sent the event, a context change
 * among the page loads.
 */
function hadSubject(key: string, good: Shape): boolean {
  const [what, rest = ''] = key.split(/:(.*)/s);
  const first = rest.split(':')[0];
  if (what.startsWith('ev.') && what !== 'ev.new') return !!good.events[first];
  if (what.startsWith('ctx.') || what.startsWith('views')) return good.ctx !== null || good.views > 0;
  if (what === 'ch.missing' || what === 'ch.nd' || what === 'ch.d') return good.chooses[rest] !== undefined;
  if (what === 'chk') return good.checks[rest] !== undefined;
  return true;
}

/** Selectors whose variation differed: expected for a new visitor, never counted. */
function variationsDiffer(good: Shape, now: Shape): string[] {
  return Object.keys(now.variations).filter((name) => good.variations[name] !== undefined && good.variations[name] !== now.variations[name]);
}

export function compareRuns(good: RunRecord, now: RunRecord): Comparison {
  const goodSteps = new Map(good.steps.map((s) => [s.key, s]));
  const nowKeys = new Set(now.steps.map((s) => s.key));
  const groups = new Map<string, { hit: Hit; kind: PageKind | null; steps: StepResult[] }>();
  const comparedByKind = new Map<PageKind, Shape[]>();
  const variations = new Set<string>();
  const failed: string[] = [];
  let compared = 0;
  for (const s of now.steps) {
    const g = goodSteps.get(s.key);
    if (!g) continue;
    if ((g.status !== 'skipped' && g.status !== 'failed') && s.status === 'failed') failed.push(`${s.label} on ${s.pattern}: ${s.note ?? 'it failed'}`);
    if (g.kind !== 'page' && g.answered && s.answered === false && s.status !== 'skipped') {
      const hitKey = `answered:${s.kind}`;
      const entry = groups.get(`${hitKey}|${s.pageKind}`) ?? { hit: { key: hitKey, area: 'Events' as Area, what: `${s.label}: DY didn't answer`, detail: s.note ?? null, was: 'DY answered in the good run', better: false }, kind: s.pageKind, steps: [] };
      entry.steps.push(s);
      groups.set(`${hitKey}|${s.pageKind}`, entry);
    }
    if (!g.shape || !s.shape) continue;
    compared++;
    comparedByKind.set(s.pageKind, [...(comparedByKind.get(s.pageKind) ?? []), g.shape]);
    for (const v of variationsDiffer(g.shape, s.shape)) variations.add(v);
    for (const hit of diffShapes(g.shape, s.shape)) {
      const k = `${hit.area}|${s.pageKind}|${hit.key}`;
      const entry = groups.get(k) ?? { hit, kind: s.pageKind, steps: [] };
      entry.steps.push(s);
      groups.set(k, entry);
    }
  }
  for (const [id, m] of Object.entries(now.visit)) {
    const gm = good.visit[id];
    if (!gm) continue;
    const better = gm.s === 'differs' && m.s === 'ok';
    if ((gm.s === 'ok' && m.s === 'differs') || better) {
      groups.set(`visit|${id}`, { hit: { key: `visit:${id}`, area: m.area, what: m.label, detail: m.detail, was: better ? 'Differed in the good run' : 'As expected in the good run', better }, kind: null, steps: [] });
    }
  }
  const ofKind = (kind: PageKind, key: string, count: number): number => {
    if (key.startsWith('answered:')) return Math.max(count, now.steps.filter((x) => x.pageKind === kind && `answered:${x.kind}` === key && goodSteps.get(x.key)?.answered).length);
    return Math.max(count, (comparedByKind.get(kind) ?? []).filter((g) => hadSubject(key, g)).length);
  };
  const all: Change[] = [...groups.values()].map(({ hit, kind, steps }) => ({
    key: hit.key,
    area: hit.area,
    kind,
    what: hit.what,
    detail: hit.detail,
    was: hit.was,
    count: kind ? steps.length : 1,
    of: kind ? ofKind(kind, hit.key, steps.length) : 1,
    where: [...new Set(steps.map((s) => s.pattern))],
    better: hit.better,
  }));
  const order: Area[] = ['Setup', 'Context', 'Events', 'API calls', 'Identity', 'Errors'];
  const sort = (a: Change, b: Change) => order.indexOf(a.area) - order.indexOf(b.area) || b.count - a.count;
  return {
    good,
    changes: all.filter((c) => !c.better).sort(sort),
    better: all.filter((c) => c.better).sort(sort),
    notCounted: variations.size ? [`variations differed on ${variations.size} ${variations.size === 1 ? 'selector' : 'selectors'}, as expected for a new visitor`] : [],
    unmatched: { missing: good.steps.filter((s) => !nowKeys.has(s.key)).length, added: now.steps.filter((s) => !goodSteps.has(s.key)).length },
    failed,
    controlGroup: now.allNoDecision && now.chooses > 0 && !good.allNoDecision,
    compared,
  };
}

/** The good run of a mode, or of either (full first) when no mode is given. */
export function goodRun(runs: SiteRuns | null | undefined, mode?: RunMode): RunRecord | null {
  if (!runs) return null;
  const find = (m: RunMode) => runs.runs.find((r) => r.id === runs.good[m]) ?? null;
  return mode ? find(mode) : find('full') ?? find('quick');
}

/** A change in words, on one line, for the copied note. */
export function changeLine(c: Change): string {
  const where = c.kind ? `${c.area} · ${KIND_LABEL[c.kind]} (${c.count} of ${c.of})` : `${c.area} · across the run`;
  return `${where}: ${c.what.replace(/`/g, '')}${c.detail ? `. ${c.detail}` : ''} (${c.was}).`;
}

// ---- While browsing by hand ------------------------------------------------------------------------------

/**
 * The current page load against the good run: a check that differs now but was as expected on the
 * same page (or every page of its kind) in the good run, and an event property whose type changed.
 * These light the Re-check dot.
 */
export function liveDifferences(r: Reports, good: RunRecord | null): Finding[] {
  const g = r.current;
  if (!good || !g?.page) return [];
  const url = r.context.url ?? g.page.url;
  const kind = pageKindOf(pageViews(g)[0]?.ctx?.type ?? null, url);
  const now = loadShape(r);
  if (!now) return [];
  const shaped = good.steps.filter((s) => s.shape);
  const same = shaped.filter((s) => s.kind === 'page' && pageKey(s.url) === pageKey(url));
  const refs = same.length ? same : shaped.filter((s) => s.kind === 'page' && s.pageKind === kind);
  const when = new Date(good.ended).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const where = same.length ? 'this page' : `every ${KIND_LABEL[kind].toLowerCase()} page it opened`;
  const out: Finding[] = [];
  for (const [id, m] of Object.entries(now.checks)) {
    if (m.s !== 'differs') continue;
    const marks = refs.map((s) => s.shape!.checks[id]).filter(Boolean);
    if (!marks.length || !marks.every((x) => x.s === 'ok')) continue;
    out.push({
      page: 'recheck',
      key: `recheck:${id}`,
      check: { id, label: m.label, status: 'differs', detail: `${m.detail} In the good run on ${when} this was as expected on ${where}.` },
    });
  }
  // Events: the same event on pages of this kind in the good run, with one type per property.
  const evRefs = shaped.filter((s) => s.pageKind === kind);
  for (const [k, ev] of Object.entries(now.events)) {
    const types = new Map<string, Set<string>>();
    for (const s of evRefs) {
      const ge = s.shape!.events[k];
      if (!ge) continue;
      for (const [p, t] of Object.entries(ge.props)) {
        const set = types.get(p) ?? new Set<string>();
        set.add(t);
        types.set(p, set);
      }
    }
    for (const [p, set] of types) {
      if (set.size !== 1) continue;
      const was = [...set][0];
      const t = ev.props[p];
      if (t === undefined || t === was) continue;
      out.push({
        page: 'recheck',
        key: `recheck:event:${k}:${p}:${t}`,
        check: { id: `recheck.event.${p}`, label: `${ev.name}: ${p} sent as ${t}`, status: 'differs', detail: `It was ${was} in the good run on ${when}.` },
      });
    }
  }
  return out;
}
