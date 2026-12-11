// Recording as the TAM browses: each page on the site with what DY did there on its own, and each
// click or choice DY answered within 2 seconds, with the choices just before it (such as a size).
// Nothing typed is kept: a search is kept as its results page's address, a sign-in as the fields
// to fill. Then the replay set: several pages of each type, most varied first, covering every DY
// signal seen, in an order where what a step needs runs first.

import { chooseRequest, engagementItems } from '../shared/api.ts';
import { alignNotes, groupByPage, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import type { UserClick } from '../shared/messages.ts';
import {
  KIND_LABEL,
  MAX_ACTIONS,
  MAX_PAGES,
  PAGE_KINDS,
  cleanUrl,
  neverReason,
  pageKey,
  pageKindOf,
  parseUrl,
  placesOrder,
  searchTerm,
  targetText,
  urlPattern,
  type ActionKind,
  type PageKind,
  type RecAction,
  type RecPage,
  type Recording,
  type RunMode,
  type StepKind,
  type Target,
} from '../shared/recheck.ts';
import { hostOnSite } from '../shared/site.ts';
import { ctxData, ctxOf, dpxEvent, isDpx, pageViews, type Ctx } from './signals.ts';
import { dataOf } from './types.ts';

/** A click or choice counts as an action when DY answers it within this long, as agreed in the plan. */
export const ACTION_MS = 2000;
/** Choices this long before an action count as made for it. */
export const CHOICE_MS = 60_000;
/** A move to a new address on a single-page site is a new page when DY counts a page view this soon. */
const ROUTE_VIEW_MS = 3000;
/** A sign-in counts as answered when DY hears of it this soon. */
const LOGIN_MS = 10_000;

const byT = (a: { t: number }, b: { t: number }) => a.t - b.t;
const isNote = (kind: string) => (e: LogEntry): e is NoteEntry => e.k === 'note' && e.kind === kind;

/** What the bridge notes when the TAM submits a form with a password field. Never the values. */
export interface LoginNote {
  user: Target | null;
  password: Target | null;
  submit: Target | null;
  /** Password fields in the form: a sign-up form usually has two. */
  passwords: number;
  /** Fields to fill in the form, of any kind. */
  fields: number;
}

/** Part of a page load at one address: a single-page site's moves to new addresses split a load. */
interface Segment {
  url: string;
  t0: number;
  t1: number;
  group: PageGroup;
  ctx: Ctx | null;
  entries: LogEntry[];
}

/** The context the page set first, when DY sent no page view (before consent, say). */
function pageCtx(entries: LogEntry[]): Ctx | null {
  for (const n of entries.filter(isNote('context')).sort(byT)) {
    const c = ctxOf(dataOf(n.data).value);
    if (c) return c;
  }
  return null;
}

function segmentsOf(group: PageGroup): Segment[] {
  if (!group.page) return [];
  const views = pageViews(group);
  const cuts: Array<{ t: number; url: string }> = [{ t: group.page.t, url: group.page.url }];
  for (const r of group.entries.filter(isNote('url-change')).sort(byT)) {
    const url = String(dataOf(r.data).url ?? '');
    if (!url || pageKey(url) === pageKey(cuts[cuts.length - 1].url)) continue;
    if (!views.some((v) => v.e.t >= r.t - 100 && v.e.t - r.t <= ROUTE_VIEW_MS)) continue;
    cuts.push({ t: r.t, url });
  }
  return cuts.map((c, i) => {
    const from = i === 0 ? -Infinity : c.t;
    const to = i + 1 < cuts.length ? cuts[i + 1].t : Infinity;
    const entries = group.entries.filter((e) => e.t >= from && e.t < to);
    const first = views.find((v) => v.e.t >= (i === 0 ? -Infinity : c.t - 100) && v.e.t < to);
    return { url: c.url, t0: c.t, t1: to, group, ctx: first?.ctx ?? pageCtx(entries), entries };
  });
}

/** What DY did on a page on its own: events within 2 s of a click of the TAM's are the click's. */
function signalsOf(seg: Segment): string[] {
  const clicks = seg.entries.filter(isNote('user-click')).map((n) => n.t);
  const out = new Set<string>();
  for (const v of pageViews(seg.group)) if (v.e.t >= seg.t0 - 100 && v.e.t < seg.t1 && v.ctx?.type) out.add(`ctx:${v.ctx.type}`);
  for (const e of seg.entries) {
    if (e.k !== 'dy' || e.method === 'OPTIONS') continue;
    if (e.kind === 'event') {
      if (clicks.some((t) => e.t > t && e.t - t <= ACTION_MS)) continue;
      const ev = dpxEvent(e);
      out.add(`event:${ev.dyType ?? ev.name}`);
    } else if (e.kind === 'choose') {
      for (const name of chooseRequest(e.body?.value).names) out.add(`choose:${name}`);
    } else if (e.kind === 'engagement-api') {
      for (const it of engagementItems(e.body?.value)) out.add(`engagement:${it.type}`);
    }
  }
  return [...out].sort();
}

/** A click note's element, as a target. Older logs have no role or attributes. */
export function targetOfClick(c: UserClick): Target {
  const t: Target = { selector: c.selector, tag: c.tag, text: c.text };
  if (c.role) t.role = c.role;
  if (c.attrs && Object.keys(c.attrs).length) t.attrs = c.attrs;
  return t;
}

/** A click that picks something on the page (a size, a colour) rather than moving to another page. */
function choiceLike(c: UserClick): boolean {
  if (c.link) return false;
  if (c.tag === 'a' && c.link !== false) return false;
  const typed = ['text', 'email', 'password', 'search', 'tel', 'number', 'url'];
  if (c.tag === 'input' && typed.includes(c.attrs?.type ?? 'text')) return false;
  if (c.tag === 'textarea') return false;
  if (['button', 'label', 'input', 'select', 'option', 'summary'].includes(c.tag)) return true;
  return ['button', 'radio', 'option', 'tab', 'checkbox', 'menuitemradio', 'switch'].includes(c.role ?? '');
}

function sameTarget(a: Target, b: Target): boolean {
  return a.selector !== null ? a.selector === b.selector : a.tag === b.tag && a.text === b.text;
}

/** The choices made just before an action, last three, a target chosen twice counted once. */
function choicesBefore(seg: Segment, from: number, to: number, actionTimes: Set<number>): Target[] {
  const out: Target[] = [];
  for (const n of seg.entries.filter((e): e is NoteEntry => e.k === 'note' && (e.kind === 'user-click' || e.kind === 'user-choice')).sort(byT)) {
    if (n.t < from || n.t >= to || actionTimes.has(n.t)) continue;
    let t: Target | null = null;
    if (n.kind === 'user-choice') t = (dataOf(n.data).target as Target | undefined) ?? null;
    else if (choiceLike(n.data as UserClick)) t = targetOfClick(n.data as UserClick);
    if (!t) continue;
    const i = out.findIndex((x) => sameTarget(x, t!));
    if (i >= 0) out.splice(i, 1);
    out.push(t);
  }
  return out.slice(-3);
}

export interface Found {
  pages: RecPage[];
  actions: RecAction[];
}

/**
 * Pages and actions in a tab's log, on one site. Pure and repeatable: the same log gives the same
 * result, so the background can read a tab's whole log again whenever it grows.
 */
export function recordingOf(log: LogEntry[], site: string): Found {
  const aligned = alignNotes(log);
  const groups = groupByPage(aligned).filter((g) => g.page && (g.entries.some(isNote('start')) || pageViews(g).length));
  const pages = new Map<string, RecPage>();
  const actions = new Map<string, RecAction>();
  const onSite = (url: string) => {
    const u = parseUrl(url);
    return !!u && hostOnSite(u.hostname, site);
  };
  const consentNotes = aligned.filter(isNote('consent-changed')).sort(byT);
  const dyidSets = aligned.filter((e) => e.k === 'cookie-change' && !e.removed && e.cookie.name === '_dyid').sort(byT);
  const firstDyid = aligned.find((e) => (e.k === 'cookies' && e.cookies.some((c) => c.name === '_dyid')) || (e.k === 'page' && e.sentDyCookies.includes('_dyid')));
  const consented = (t: number) =>
    consentNotes.some((n) => n.t > t && n.t - t <= ACTION_MS && dataOf(dataOf(n.data).value).accepted === true) ||
    (dyidSets.some((e) => e.t > t && e.t - t <= ACTION_MS) && !(firstDyid && firstDyid.t < t) && !dyidSets.some((e) => e.t <= t));
  const loginEvents = aligned.filter(isDpx).filter((e) => ['login-v1', 'signup-v1'].includes(dpxEvent(e).dyType ?? ''));

  let prev: Segment | null = null;
  for (const g of groups) {
    const segs = segmentsOf(g);
    const segAt = (t: number) => segs.find((s) => t >= s.t0 && t < s.t1) ?? segs[0];
    for (const seg of segs) {
      if (!onSite(seg.url)) {
        prev = seg;
        continue;
      }
      const url = cleanUrl(seg.url);
      const key = pageKey(url);
      const kind = pageKindOf(seg.ctx?.type ?? null, url);
      const purchase = seg.entries.some((e) => isDpx(e) && dpxEvent(e).dyType === 'purchase-v1');
      const never = purchase ? 'order' : neverReason(url);
      const category = kind === 'product' && prev?.ctx?.type === 'CATEGORY' ? ctxData(prev.ctx).join(' › ') || null : null;
      const page: RecPage = {
        key,
        url,
        kind,
        ctx: seg.ctx?.type ?? null,
        pattern: urlPattern(url),
        category,
        signals: signalsOf(seg),
        first: seg.t0,
        last: seg.t0,
        ...(never ? { never } : {}),
      };
      const had = pages.get(key);
      pages.set(key, had ? mergePage(had, page) : page);
      prev = seg;
    }

    // Clicks DY answered within 2 seconds, in the order they happened. An event answers the last
    // click before it: a size picked a moment before Add to Cart is a choice, not the action.
    const actionTimes = new Set<number>();
    const clicks = g.entries.filter(isNote('user-click')).sort(byT);
    clicks.forEach((c, i) => {
      const seg = segAt(c.t);
      if (!onSite(seg.url)) return;
      const next = clicks[i + 1]?.t ?? Infinity;
      const evs = seg.entries.filter(isDpx).filter((e) => e.t > c.t && e.t - c.t <= ACTION_MS && e.t <= next).sort(byT).map(dpxEvent);
      const has = (type: string) => evs.some((e) => e.dyType === type);
      // Sync Cart goes with every page load, not with a click.
      const answers = evs.filter((e) => e.dyType !== 'sync-cart-v1');
      let kind: ActionKind | null = null;
      let signal = '';
      let label = '';
      if (has('purchase-v1')) [kind, signal, label] = ['order', 'event:purchase-v1', 'Place the order'];
      else if (has('add-to-cart-v1')) [kind, signal, label] = ['cart', 'event:add-to-cart-v1', 'Add to Cart'];
      else if (has('newsletter-subscription-v1')) [kind, signal, label] = ['signup', 'event:newsletter-subscription-v1', 'Newsletter signup'];
      else if (has('login-v1') || has('signup-v1') || has('keyword-search-v1')) return;
      else if (consented(c.t)) [kind, signal, label] = ['consent', 'consent', 'Accept the cookie banner'];
      else if (answers.length) [kind, signal, label] = ['click', `event:${answers[0].dyType ?? answers[0].name}`, answers[0].name];
      if (!kind) return;
      const data = c.data as UserClick;
      const target = targetOfClick(data);
      const lastAction = Math.max(-Infinity, ...[...actionTimes].filter((t) => t >= seg.t0 && t < c.t));
      const before = kind === 'cart' || kind === 'click' ? choicesBefore(seg, Math.max(seg.t0, c.t - CHOICE_MS, lastAction), c.t, actionTimes) : [];
      actionTimes.add(c.t);
      const url = cleanUrl(seg.url);
      const pk = pageKey(url);
      const never = kind === 'order' ? 'order' : kind === 'signup' ? 'typing' : placesOrder(data.text) ? 'order' : undefined;
      const key = kind === 'consent' ? 'consent' : `${kind}|${pk}|${target.selector ?? target.text}`;
      const a: RecAction = {
        key,
        kind,
        page: pk,
        url,
        pageKind: pageKindOf(seg.ctx?.type ?? null, url),
        target,
        before,
        signal,
        label,
        first: c.t,
        last: c.t,
        ...(never ? { never } : {}),
      };
      const had = actions.get(key);
      actions.set(key, had ? mergeAction(had, a) : a);
    });

    // Sign-ins: a form with one password field and few others. More is a sign-up: never run.
    for (const n of g.entries.filter(isNote('user-login')).sort(byT)) {
      const d = n.data as LoginNote;
      if (!d?.password) continue;
      const seg = segAt(n.t);
      if (!onSite(seg.url)) continue;
      const login = d.passwords === 1 && d.fields <= 4;
      const url = cleanUrl(seg.url);
      const pk = pageKey(url);
      const answered = loginEvents.some((e) => e.t > n.t && e.t - n.t <= LOGIN_MS);
      const before = choicesBefore(seg, Math.max(seg.t0, n.t - CHOICE_MS), n.t, actionTimes);
      const a: RecAction = {
        key: `${login ? 'login' : 'signup'}|${pk}`,
        kind: login ? 'login' : 'signup',
        page: pk,
        url,
        pageKind: pageKindOf(seg.ctx?.type ?? null, url),
        target: d.submit ?? d.password,
        before,
        signal: answered ? 'event:login-v1' : 'login',
        label: login ? 'Sign in with the test login' : 'Sign up',
        login: { user: d.user, password: d.password, submit: d.submit },
        first: n.t,
        last: n.t,
        ...(login ? {} : { never: 'signup' }),
      };
      const had = actions.get(a.key);
      actions.set(a.key, had ? mergeAction(had, a) : a);
    }
  }
  return { pages: [...pages.values()], actions: [...actions.values()] };
}

function mergePage(a: RecPage, b: RecPage): RecPage {
  const [older, newer] = a.last <= b.last ? [a, b] : [b, a];
  const out: RecPage = {
    ...older,
    ...newer,
    category: newer.category ?? older.category,
    signals: [...new Set([...a.signals, ...b.signals])].sort(),
    first: Math.min(a.first, b.first),
    last: Math.max(a.last, b.last),
  };
  // A page seen after an order stays out of runs.
  const never = a.never ?? b.never;
  if (never) out.never = never;
  else delete out.never;
  if (a.pin || b.pin) out.pin = true;
  if (a.drop || b.drop) out.drop = true;
  return out;
}

function mergeAction(a: RecAction, b: RecAction): RecAction {
  const [older, newer] = a.last <= b.last ? [a, b] : [b, a];
  const out: RecAction = { ...older, ...newer, first: Math.min(a.first, b.first), last: Math.max(a.last, b.last) };
  // A target a run learned from the TAM's click wins over clicks recorded before it.
  const learned = [a, b].filter((x) => x.learned).sort((x, y) => y.learned! - x.learned!)[0];
  if (learned && learned.learned! >= out.last) {
    out.target = learned.target;
    out.before = learned.before;
    out.learned = learned.learned;
  }
  const never = a.never ?? b.never;
  if (never) out.never = never;
  else delete out.never;
  if (a.pin || b.pin) out.pin = true;
  if (a.drop || b.drop) out.drop = true;
  return out;
}

/** The site's recording with what a tab's log adds. Returns the same object when nothing changed. */
export function mergeRecording(rec: Recording | null, found: Found, site: string, now: number): Recording {
  const base: Recording = rec ?? { site, since: now, updated: now, pages: [], actions: [] };
  if (!found.pages.length && !found.actions.length) return base;
  const pages = new Map(base.pages.map((p) => [p.key, p]));
  for (const p of found.pages) {
    const had = pages.get(p.key);
    pages.set(p.key, had ? { ...mergePage(had, p), pin: had.pin, drop: had.drop } : p);
  }
  const actions = new Map(base.actions.map((a) => [a.key, a]));
  for (const a of found.actions) {
    const had = actions.get(a.key);
    actions.set(a.key, had ? { ...mergeAction(had, a), pin: had.pin, drop: had.drop } : a);
  }
  const keep = <T extends { last: number; pin?: boolean }>(list: T[], max: number): T[] => {
    const sorted = [...list].sort((x, y) => y.last - x.last);
    const pinned = sorted.filter((x) => x.pin);
    return [...pinned, ...sorted.filter((x) => !x.pin).slice(0, Math.max(0, max - pinned.length))];
  };
  const clean = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
  const next: Recording = {
    ...base,
    pages: clean(keep([...pages.values()], MAX_PAGES)),
    actions: clean(keep([...actions.values()], MAX_ACTIONS)),
  };
  next.since = Math.min(base.since, ...next.pages.map((p) => p.first), ...next.actions.map((a) => a.first));
  if (sameJson(sortedRec(next), sortedRec(base))) return base;
  next.updated = now;
  return next;
}

/**
 * Whether two values hold the same data, whatever order their keys are in. chrome.storage hands
 * objects back with their keys sorted, so a recording read from it never stringifies the same as
 * one built here, and every pass would write it again with only its time changed.
 */
export function sameJson(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

function canonical(x: unknown): string {
  return JSON.stringify(x, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0))) : v,
  );
}

function sortedRec(r: Recording): unknown {
  return {
    pages: [...r.pages].sort((a, b) => a.key.localeCompare(b.key)),
    actions: [...r.actions].sort((a, b) => a.key.localeCompare(b.key)),
    since: r.since,
  };
}

// ---- The replay set -------------------------------------------------------------------------------------

export interface PlanOptions {
  /** Pages of each type to keep, most varied first, or all. */
  perType: number | 'all';
  mode: RunMode;
}

export interface PlanStep {
  /** page:<page key>, or the action's key. Steps of two runs with the same key are compared. */
  key: string;
  kind: StepKind;
  label: string;
  url: string;
  pageKey: string;
  pageKind: PageKind;
  pattern: string;
  /** For a product page: its category, so a sold-out product can be swapped for another in it. */
  category: string | null;
  action?: RecAction;
  pinned: boolean;
}

export interface KindRow {
  kind: PageKind;
  kept: number;
  /** Pages of this kind recorded and allowed in runs. */
  of: number;
  patterns: string[];
  fullOnly: boolean;
}

export interface ActionRow {
  key: string;
  kind: ActionKind;
  label: string;
  detail: string;
  never: boolean;
}

export interface Plan {
  steps: PlanStep[];
  kinds: KindRow[];
  actions: ActionRow[];
  /** DY signals seen while recording, and how many the set covers. */
  signals: { covered: number; of: number; missing: string[] };
  /** Recorded pages not in the set (and not dropped), for pinning. */
  left: RecPage[];
}

const quote = (s: string) => `“${s}”`;
const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** The label of an action step, with the choices before it: Choose “M”, then Add to Cart. */
export function actionLabel(a: RecAction): string {
  if (a.kind === 'consent' || a.kind === 'login' || a.kind === 'order' || a.kind === 'signup') return a.label;
  const what = a.kind === 'cart' ? 'Add to Cart' : `Click ${quote(targetText(a.target))} (${a.label})`;
  return a.before.length ? `Choose ${list(a.before.map((b) => quote(targetText(b))))}, then ${what}` : what;
}

/** Pages ordered for variety: a new address pattern before a second of one already kept, then categories in turn. */
function varietyOrder(pages: RecPage[], keptPatterns: Set<string>): RecPage[] {
  const byPattern = new Map<string, RecPage[]>();
  for (const p of [...pages].sort((a, b) => b.last - a.last)) {
    const l = byPattern.get(p.pattern);
    if (l) l.push(p);
    else byPattern.set(p.pattern, [p]);
  }
  // Within a pattern, products of different categories in turn.
  const buckets = [...byPattern.entries()].map(([pattern, ps]) => {
    const byCat = new Map<string, RecPage[]>();
    for (const p of ps) {
      const k = p.category ?? '';
      const l = byCat.get(k);
      if (l) l.push(p);
      else byCat.set(k, [p]);
    }
    return { pattern, list: roundRobin([...byCat.values()]) };
  });
  buckets.sort((a, b) => Number(keptPatterns.has(a.pattern)) - Number(keptPatterns.has(b.pattern)) || b.list[0].last - a.list[0].last);
  return roundRobin(buckets.map((b) => b.list));
}

function roundRobin<T>(lists: T[][]): T[] {
  const out: T[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return out;
}

export function replayPlan(rec: Recording | null, opts: PlanOptions): Plan {
  const empty: Plan = { steps: [], kinds: [], actions: [], signals: { covered: 0, of: 0, missing: [] }, left: [] };
  if (!rec) return empty;
  const cap = opts.perType === 'all' ? Infinity : Math.max(1, opts.perType);
  const full = opts.mode === 'full';
  const eligible = rec.pages.filter((p) => !p.never && !p.drop && (full || p.kind !== 'account'));
  const runnable = (a: RecAction) => !a.never && !a.drop && !placesOrder(a.target.text) && !placesOrder(a.label);
  const login = full ? [...rec.actions].filter((a) => a.kind === 'login' && runnable(a)).sort((a, b) => b.last - a.last)[0] ?? null : null;
  const consent = rec.actions.find((a) => a.kind === 'consent' && !a.drop) ?? null;
  // Actions on pages, newest first; pinned ones always, others up to the cap per page type.
  const onPages = full
    ? [...rec.actions].filter((a) => (a.kind === 'cart' || a.kind === 'click') && runnable(a)).sort((a, b) => Number(!!b.pin) - Number(!!a.pin) || b.last - a.last)
    : [];
  const pageByKey = new Map(eligible.map((p) => [p.key, p]));

  const chosen: RecPage[] = [];
  const has = (p: RecPage) => chosen.includes(p);
  const add = (p: RecPage | undefined) => {
    if (p && !has(p)) chosen.push(p);
  };
  for (const p of eligible) if (p.pin) add(p);
  const actionsKept: RecAction[] = [];
  const perKindActions = new Map<PageKind, number>();
  for (const a of onPages) {
    const page = pageByKey.get(a.page);
    if (!page) continue;
    const n = perKindActions.get(page.kind) ?? 0;
    if (!a.pin && n >= cap) continue;
    perKindActions.set(page.kind, n + 1);
    actionsKept.push(a);
    add(page);
  }
  // Every DY signal seen while recording, by the fewest extra pages.
  const allSignals = new Set(eligible.flatMap((p) => p.signals));
  const covered = new Set(chosen.flatMap((p) => p.signals));
  for (;;) {
    let best: RecPage | null = null;
    let gain = 0;
    for (const p of eligible) {
      if (has(p)) continue;
      const g = p.signals.filter((s) => !covered.has(s)).length;
      if (g > gain || (g === gain && g > 0 && best && p.last > best.last)) {
        best = p;
        gain = g;
      }
    }
    if (!best || !gain) break;
    add(best);
    for (const s of best.signals) covered.add(s);
  }
  // Then several of each type, most varied first.
  for (const kind of PAGE_KINDS) {
    const kept = chosen.filter((p) => p.kind === kind);
    const need = cap - kept.length;
    if (need <= 0) continue;
    const order = varietyOrder(eligible.filter((p) => p.kind === kind && !has(p)), new Set(kept.map((p) => p.pattern)));
    for (const p of order.slice(0, need)) add(p);
  }

  // Order: Home first, then each type in turn; a product's actions right after it; the test login
  // before account pages; the cookie banner right after the first page.
  const rank = (p: RecPage) => PAGE_KINDS.indexOf(p.kind);
  const ordered = [...chosen].sort((a, b) => rank(a) - rank(b) || chosen.indexOf(a) - chosen.indexOf(b));
  const byKind = new Map<PageKind, number>();
  for (const p of ordered) byKind.set(p.kind, (byKind.get(p.kind) ?? 0) + 1);
  const seenKind = new Map<PageKind, number>();
  const steps: PlanStep[] = [];
  const pageStep = (p: RecPage): PlanStep => {
    const i = (seenKind.get(p.kind) ?? 0) + 1;
    seenKind.set(p.kind, i);
    const n = byKind.get(p.kind) ?? 1;
    const term = p.kind === 'search' ? searchTerm(p.url) : null;
    const name = p.kind === 'home' ? 'Home' : p.kind === 'cart' ? 'Cart' : `${KIND_LABEL[p.kind]} page`;
    const label = `${name}${n > 1 ? ` ${i} of ${n}` : ''}${term ? `: ${quote(term)}` : ''}`;
    return { key: `page:${p.key}`, kind: 'page', label, url: p.url, pageKey: p.key, pageKind: p.kind, pattern: p.pattern, category: p.category, pinned: !!p.pin };
  };
  const actionStep = (a: RecAction, kind: StepKind): PlanStep => {
    const page = pageByKey.get(a.page);
    return {
      key: a.key,
      kind,
      label: actionLabel(a),
      url: a.url,
      pageKey: a.page,
      pageKind: a.pageKind,
      pattern: page?.pattern ?? urlPattern(a.url),
      category: page?.category ?? null,
      action: a,
      pinned: !!a.pin,
    };
  };
  let loginPlaced = false;
  for (const p of ordered) {
    if (login && !loginPlaced && p.kind === 'account') {
      steps.push(actionStep(login, 'login'));
      loginPlaced = true;
    }
    // The login step opens its own page.
    if (login && p.key === login.page) continue;
    steps.push(pageStep(p));
    if (steps.length === 1) {
      steps.push(
        consent
          ? actionStep(consent, 'consent')
          : { key: 'consent', kind: 'consent', label: 'Accept the cookie banner', url: p.url, pageKey: p.key, pageKind: p.kind, pattern: p.pattern, category: p.category, pinned: false },
      );
    }
    for (const a of actionsKept) if (a.page === p.key) steps.push(actionStep(a, a.kind === 'cart' ? 'cart' : 'click'));
  }
  if (login && !loginPlaced) steps.push(actionStep(login, 'login'));

  const kinds: KindRow[] = PAGE_KINDS.map((kind) => {
    const of = rec.pages.filter((p) => p.kind === kind && !p.never && !p.drop).length;
    const keptPages = chosen.filter((p) => p.kind === kind);
    return { kind, kept: keptPages.length, of, patterns: [...new Set(keptPages.map((p) => p.pattern))].slice(0, 3), fullOnly: kind === 'account' };
  }).filter((r) => r.of > 0);

  const actions: ActionRow[] = [];
  actions.push({ key: 'consent', kind: 'consent', label: 'Accept the cookie banner', detail: consent ? 'every run' : 'every run, if one shows', never: false });
  const carts = rec.actions.filter((a) => a.kind === 'cart' && runnable(a));
  if (carts.length) {
    const withChoice = carts.some((a) => a.before.length);
    actions.push({ key: 'cart', kind: 'cart', label: withChoice ? 'Choose an option, then Add to Cart' : 'Add to Cart', detail: `${carts.length} ${carts.length === 1 ? 'product' : 'products'} · full`, never: false });
  }
  const clicks = rec.actions.filter((a) => a.kind === 'click' && runnable(a));
  for (const label of [...new Set(clicks.map((a) => a.label))]) {
    const n = clicks.filter((a) => a.label === label).length;
    actions.push({ key: `click:${label}`, kind: 'click', label: `${label}`, detail: `${n} ${n === 1 ? 'page' : 'pages'} · full`, never: false });
  }
  if (rec.actions.some((a) => a.kind === 'login' && runnable(a))) actions.push({ key: 'login', kind: 'login', label: 'Sign in with the test login', detail: 'full', never: false });
  for (const a of rec.actions.filter((x) => x.never || placesOrder(x.target.text) || placesOrder(x.label))) {
    if (actions.some((r) => r.key === `never:${a.kind}:${a.label}`)) continue;
    const why = a.kind === 'order' || a.never === 'order' || placesOrder(a.target.text) ? 'kept as a reminder, never run' : 'never run: it needs typing or a new account';
    actions.push({ key: `never:${a.kind}:${a.label}`, kind: a.kind, label: a.kind === 'order' ? 'Place the order' : a.label, detail: why, never: true });
  }

  const sig = [...allSignals].sort();
  return {
    steps,
    kinds,
    actions,
    signals: { covered: sig.filter((s) => covered.has(s)).length, of: sig.length, missing: sig.filter((s) => !covered.has(s)) },
    left: eligible.filter((p) => !has(p)).sort((a, b) => b.last - a.last),
  };
}

/** A DY signal in words: event:add-to-cart-v1 → add-to-cart-v1 event; choose:PDP Recs → Choose PDP Recs. */
export function signalText(s: string): string {
  const [kind, ...rest] = s.split(':');
  const name = rest.join(':');
  if (kind === 'ctx') return `${name} page view`;
  if (kind === 'event') return `${name} event`;
  if (kind === 'choose') return `Choose ${name}`;
  if (kind === 'engagement') return `${name} engagement`;
  return s;
}
