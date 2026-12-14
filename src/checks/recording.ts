// A Go-live QA run's journey, for replaying it: each page on the site with what DY did there on its
// own, and each click DY answered within 2 seconds (or a click on content Choose picked), with the
// choices just before it (such as a size). Nothing typed is kept: a search is kept as its results
// page's address, a sign-in as the fields to fill. The journey keeps the order the TAM went in;
// the test order is handed back to the TAM, never run.

import { chooseRequest, engagementItems } from '../shared/api.ts';
import { apiReport } from './api.ts';
import { alignNotes, groupByPage, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import type { UserClick } from '../shared/messages.ts';
import {
  KIND_LABEL,
  MAX_STEPS,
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
/** Clicks this long before withdrawing consent count as the way there (Cookie settings, say). */
const OPTOUT_MS = 20_000;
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
function choicesBefore(seg: Segment, from: number, to: number, actionTimes: Set<number>, anyClick = false): Target[] {
  const out: Target[] = [];
  for (const n of seg.entries.filter((e): e is NoteEntry => e.k === 'note' && (e.kind === 'user-click' || e.kind === 'user-choice')).sort(byT)) {
    if (n.t < from || n.t >= to || actionTimes.has(n.t)) continue;
    let t: Target | null = null;
    if (n.kind === 'user-choice') t = (dataOf(n.data).target as Target | undefined) ?? null;
    else if (anyClick || choiceLike(n.data as UserClick)) t = targetOfClick(n.data as UserClick);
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
  // A consent change answers the last click before it, as an event does.
  const consented = (t: number, next = Infinity) =>
    consentNotes.some((n) => n.t > t && n.t - t <= ACTION_MS && n.t <= next && dataOf(dataOf(n.data).value).accepted === true) ||
    (dyidSets.some((e) => e.t > t && e.t - t <= ACTION_MS && e.t <= next) && !(firstDyid && firstDyid.t < t) && !dyidSets.some((e) => e.t <= t));
  const loginEvents = aligned.filter(isDpx).filter((e) => ['login-v1', 'signup-v1'].includes(dpxEvent(e).dyType ?? ''));
  // Withdrawing consent: the click that set DY's consent to false.
  const optedOut = (t: number, next = Infinity) => consentNotes.some((n) => n.t > t && n.t - t <= ACTION_MS && n.t <= next && dataOf(dataOf(n.data).value).accepted === false);
  // Clicks on content Choose picked, as the API page finds them: the QA run's API engagement step.
  const picked = new Set(apiReport(aligned).clicks.map((c) => c.t));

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
      else if (consented(c.t, next)) [kind, signal, label] = ['consent', 'consent', 'Accept the cookie banner'];
      else if (optedOut(c.t, next)) [kind, signal, label] = ['optout', 'optout', 'Withdraw consent'];
      else if (answers.length) [kind, signal, label] = ['click', `event:${answers[0].dyType ?? answers[0].name}`, answers[0].name];
      else if (picked.has(c.t)) [kind, signal, label] = ['click', 'engagement', 'Click on content Choose picked'];
      if (!kind) return;
      const data = c.data as UserClick;
      const target = targetOfClick(data);
      const lastAction = Math.max(-Infinity, ...[...actionTimes].filter((t) => t >= seg.t0 && t < c.t));
      const from = Math.max(seg.t0, c.t - CHOICE_MS, lastAction);
      // Opting out often takes a click or two first (Cookie settings, then Reject all): those are kept too.
      const before = kind === 'cart' || kind === 'click' ? choicesBefore(seg, from, c.t, actionTimes) : kind === 'optout' ? choicesBefore(seg, Math.max(from, c.t - OPTOUT_MS), c.t, actionTimes, true) : [];
      actionTimes.add(c.t);
      const url = cleanUrl(seg.url);
      const pk = pageKey(url);
      const never = kind === 'order' ? 'order' : kind === 'signup' ? 'typing' : placesOrder(data.text) ? 'order' : undefined;
      const key = kind === 'consent' || kind === 'optout' ? kind : `${kind}|${pk}|${target.selector ?? target.text}`;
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

/** One step of a replay: open a page, repeat a click, sign in, or hand the test order to the TAM. */
export interface PlanStep {
  /** page:<page key>, or the action's key. */
  key: string;
  kind: StepKind;
  label: string;
  /** Where it happens: the page, in a few words, for the step list. */
  url: string;
  pageKey: string;
  pageKind: PageKind;
  pattern: string;
  /** For a product page: its category, so a sold-out product can be swapped for another in it. */
  category: string | null;
  action?: RecAction;
}

const quote = (s: string) => `“${s}”`;
const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** The label of an action step, with the choices before it: Choose “M”, then Add to Cart. */
export function actionLabel(a: RecAction): string {
  if (a.kind === 'consent' || a.kind === 'login' || a.kind === 'order' || a.kind === 'signup') return a.label;
  if (a.kind === 'optout') return a.before.length ? `${list(a.before.map((b) => quote(targetText(b))))}, then ${quote(targetText(a.target))}` : `Withdraw consent with ${quote(targetText(a.target))}`;
  if (a.signal === 'engagement') return `Click ${quote(targetText(a.target))} (content Choose picked)`;
  const what = a.kind === 'cart' ? 'Add to Cart' : `Click ${quote(targetText(a.target))} (${a.label})`;
  return a.before.length ? `Choose ${list(a.before.map((b) => quote(targetText(b))))}, then ${what}` : what;
}

/** The step's title in the replay list, in a few words. */
export function stepTitle(s: PlanStep): string {
  if (s.kind === 'page') {
    const term = s.pageKind === 'search' ? searchTerm(s.url) : null;
    return term ? `Search: ${quote(term)}` : KIND_LABEL[s.pageKind];
  }
  if (s.kind === 'consent') return 'Cookie banner';
  if (s.kind === 'cart') return 'Add to Cart';
  if (s.kind === 'login') return 'Sign in with the test login';
  if (s.kind === 'optout') return 'Withdraw consent';
  if (s.kind === 'order') return 'Test order: your turn';
  return s.action?.signal === 'engagement' ? 'Click on content Choose picked' : s.action?.label ?? 'Click';
}

const pageStep = (p: RecPage): PlanStep => ({ key: `page:${p.key}`, kind: 'page', label: KIND_LABEL[p.kind], url: p.url, pageKey: p.key, pageKind: p.kind, pattern: p.pattern, category: p.category });

/**
 * The journey of a QA run, to replay it: its pages and the clicks DY answered, in the order the TAM
 * went, a page once (where it was first opened). The cookie banner comes right after the first page
 * (if none was clicked, the replay accepts whatever banner shows). The test order is a hand-over:
 * checkout and order pages are never opened, and the order button never clicked. Sign-ups and
 * anything typed are left out.
 */
export function journeyOf(log: LogEntry[], site: string): PlanStep[] {
  const found = recordingOf(log, site);
  const items: Array<{ t: number; step: PlanStep }> = [];
  const pageOf = new Map(found.pages.map((p) => [p.key, p]));
  const firstPage = [...found.pages].filter((p) => !p.never).sort(byT0)[0] ?? null;
  let orderAt = Infinity;
  let orderFrom: RecPage | null = null;
  for (const p of found.pages) {
    if (p.never) {
      if (p.first < orderAt) orderAt = p.first;
      continue;
    }
    items.push({ t: p.first, step: pageStep(p) });
  }
  for (const a of found.actions) {
    if (a.kind === 'order' || a.never === 'order' || placesOrder(a.target.text) || placesOrder(a.label)) {
      if (a.first < orderAt) orderAt = a.first;
      continue;
    }
    if (a.never) continue;
    const page = pageOf.get(a.page);
    // A click on a checkout or order page (opting out on the thank-you page, say) runs on the first page instead.
    const at = page?.never && a.kind === 'optout' && firstPage ? firstPage : page && !page.never ? page : null;
    if (!at) continue;
    const kind: StepKind = a.kind === 'cart' ? 'cart' : a.kind === 'consent' ? 'consent' : a.kind === 'login' ? 'login' : a.kind === 'optout' ? 'optout' : 'click';
    items.push({
      t: a.first,
      step: { key: a.key, kind, label: actionLabel(a), url: at.url, pageKey: at.key, pageKind: at.kind, pattern: at.pattern, category: at.category, action: at === page ? a : { ...a, url: at.url, page: at.key } },
    });
  }
  if (Number.isFinite(orderAt)) {
    // The order is placed from the last page before checkout, usually the cart.
    orderFrom = [...found.pages].filter((p) => !p.never && p.first < orderAt).sort((a, b) => b.first - a.first)[0] ?? null;
    const at = orderFrom ?? firstPage;
    if (at) items.push({ t: orderAt, step: { key: 'order', kind: 'order', label: 'Place the test order yourself', url: at.url, pageKey: at.key, pageKind: at.kind, pattern: at.pattern, category: at.category } });
  }
  items.sort((a, b) => a.t - b.t);
  const steps: PlanStep[] = [];
  for (const { step } of items) {
    const prev = steps[steps.length - 1];
    // The test login opens its own page.
    if (step.kind === 'login' && prev?.kind === 'page' && prev.pageKey === step.pageKey) steps.pop();
    steps.push(step);
  }
  if (steps.length && !steps.some((s) => s.kind === 'consent')) {
    const p = steps[0];
    steps.splice(1, 0, { key: 'consent', kind: 'consent', label: 'Accept the cookie banner, if one shows', url: p.url, pageKey: p.pageKey, pageKind: p.pageKind, pattern: p.pattern, category: p.category });
  }
  return steps.slice(0, MAX_STEPS);
}

const byT0 = (a: RecPage, b: RecPage) => a.first - b.first;

