// The Context page: what DY was told about each page, when the page set it, whether it is in DY's
// format, and whether it agrees with DY's other signals: the Add to Cart fired on a product page,
// Sync Cart beside a cart context, the URL on single-page sites, and the category map built while
// browsing. Rules: the check catalogue (plan doc, tab 2) and dy.dev's Page Context for Web; each
// fix is the catalogue's "Next step".

import { fromPageClock, groupByPage, pageIndexAt, pagesOf, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import { formatGap, formatMs, formatOffset, asSent } from '../shared/text.ts';
import { clockOf, currentLoad, HAR_NO_HTML, HAR_ONLY, htmlHeadOf, isFullLoad, isHarLoad, isKnownLoad, notesOf, scriptFileOf, scriptRanAt, setByPage, unwatchedText } from './setup.ts';
import {
  BURST_MS,
  burstsOf,
  ctxData,
  ctxMoments,
  ctxOf,
  ctxText,
  dpxEvent,
  eventOrder,
  FIX_BURST,
  FIX_ORDER,
  isDpx,
  isUia,
  loadedAt,
  ORDER,
  pageFactsOf,
  pageViews,
  PAGE_TYPES,
  productCtxAt,
  sameCtx,
  tabViews,
  type Ctx,
  type CtxMoment,
  type PageView,
} from './signals.ts';
import { check, dataOf, type Check, type CheckStatus } from './types.ts';

const FIX_SET = "Set the context once, in the page's own code, above the DY scripts";
const FIX_FORMAT = 'Send the type in capitals and data as an array of strings, with one SKU for a product page';
const FIX_SKU = 'Check both SKUs in the feed. Picking another variant before adding explains a difference';
const FIX_SKU_EMPTY = 'Send the SKU of the product added as productId';
const FIX_CART = 'Build the cart context and Sync Cart from the same cart data';
const FIX_SPA = 'Set the context on every route change, or enable context detection rules for the section';
const FIX_CLEARED = 'Replace the context with the next one in a single step: never leave DY.recommendationContext empty, even for a moment between routes';
const FIX_LNG = 'Send lng as text: the locale your product feed uses, such as en or en_GB';

/** Without a load event, a change this soon after the start still counts as during the load. */
const LOADING_MS = 3000;

/** When DY's script read the context on a load: when api_dynamic.js ran, else api_static.js. */
function readAt(group: PageGroup): number | null {
  return scriptRanAt(group, 'api_dynamic.js') ?? scriptRanAt(group, 'api_static.js');
}

/**
 * Values the page replaced before DY's script read the context. DY never saw them: it reads the
 * context when its script runs (a tag manager may set it several times before that).
 */
function unseenByDy(moments: CtxMoment[], ran: number | null): Set<CtxMoment> {
  const out = new Set<CtxMoment>();
  if (ran === null) return out;
  moments.forEach((m, i) => {
    const next = moments[i + 1];
    if (next && next.at <= ran) out.add(m);
  });
  return out;
}

/** A context assigned with no usable value, such as undefined from a tag manager's empty variable. */
function emptySets(group: PageGroup): { at: number; what: string }[] {
  const { rel } = clockOf(group);
  return notesOf(group.entries, 'context')
    .filter((n) => setByPage(n) && !ctxOf(dataOf(n.data).value))
    .map((n) => {
      const d = dataOf(n.data);
      let what = 'undefined';
      if ('value' in d) {
        try {
          what = JSON.stringify(d.value).slice(0, 40);
        } catch {
          what = String(d.value).slice(0, 40);
        }
      }
      return { at: rel(n.t), what };
    });
}
/** A context change this soon after a URL change belongs to it. */
const ROUTE_MS = 2000;
/** An event this close to a cart context was sent with it. */
const PAIR_MS = 1000;

/**
 * When the evidence of a check happened, for checks about one moment of a load (a page view, an
 * Add to Cart): on a single-page site it says which of the load's pages the check belongs to.
 */
const evidenceAt = new WeakMap<Check, number>();
function when(c: Check, t: number | null | undefined): Check {
  if (typeof t === 'number') evidenceAt.set(c, t);
  return c;
}

export interface TimelineStep {
  at: number;
  text: string;
  kind: 'muted' | 'ctx' | 'script' | 'uia' | 'event';
}

export interface CategoryNode {
  name: string;
  path: string[];
  /** SKUs whose product page was opened straight from this category. */
  skus: string[];
  children: CategoryNode[];
  /** The current page's category, or the one its SKU was reached from. */
  current: boolean;
}

export interface HistoryRow {
  t: number;
  ctx: Ctx;
  path: string;
  note: string;
  status: CheckStatus;
}

export interface ContextReport {
  /** The page load shown. */
  url: string | null;
  /** Whether the watcher saw the context set; if not, it comes from DY's page view. */
  watched: boolean;
  /** The current load's context: the latest the page set, else the latest DY used. */
  ctx: Ctx | null;
  /** Who set it, such as "by an inline script (line 12)". */
  by: string | null;
  moments: CtxMoment[];
  timeline: TimelineStep[];
  /** Set before the scripts, by the page, and steady while the page loads. */
  timing: Check[];
  format: Check[];
  /** Against DY's other signals: Add to Cart, Sync Cart and the URL. */
  signals: Check[];
  /** For a product page: the category its SKU was opened from. */
  reachedFrom: string[] | null;
  map: CategoryNode[];
  /** Different category paths seen in this tab. */
  categories: number;
  reference: { breadcrumb: string[] | null; lang: string | null; lng: string | null };
  /** Every context in this tab, newest first. */
  history: HistoryRow[];
  /** The load's page request time, as contextReport's `at` takes it; null with no load. */
  load: number | null;
  /** The pages the visitor saw in this load, each judged on its own: one, except on single-page sites. */
  pages: ContextPage[];
  /** When this load's checks stop changing, on the browser's clock (see settleAt). */
  settleAt: number;
}

/** One page a visitor saw, judged on its own for the Context page's summary. */
export interface ContextPage {
  /** Its load's page request time: contextReport(log, load) opens it. */
  load: number;
  /** Which page of its load it is: a single-page site shows several in one load. */
  index: number;
  t: number;
  url: string;
  ctx: Ctx | null;
  by: string | null;
  /** The load's checks that are about this page, and the format of its own context. */
  checks: Check[];
  status: CheckStatus;
  /** One line for the summary: what differs, else what was set. */
  line: string;
  /** On the first page of a load: how long before DY's script read the context the page set it. */
  ahead: number | null;
  /** The script that read it: api_dynamic.js, else api_static.js. */
  file: string | null;
  /** Values set before DY's script read the context (DY read only the last). */
  sets: number;
  /** Changes after DY's script read it, each one a page view. */
  changes: number;
  views: number;
  /** DY's scripts ran on this page load. */
  dyRan: boolean;
}

/** Checks of when and by whom the context was set: they decide a page's status with its format. */
export const TIMING_IDS: ReadonlySet<string> = new Set(['context.before', 'context.own', 'context.steady', 'context.route']);
/** Checks that can't change once the context is known, so they show while a page still loads. */
export const FORMAT_IDS: ReadonlySet<string> = new Set(['context.type', 'context.data', 'context.lng']);

/** A load's checks wait at most this long for the page's load event and DY's page view. */
export const SETTLE_WAIT_MS = 4000;

/**
 * When a load's context checks stop changing, on the browser's clock: once the page has loaded
 * (or SETTLE_WAIT_MS passed), DY's page view went out (or SETTLE_WAIT_MS passed), and the context
 * and the page views have been still for BURST_MS, the window in which a change would still be
 * part of a burst. On the real logs that is about 4 s after the request; a later change (a route
 * on a single-page site) starts the wait again.
 */
export function settleAt(group: PageGroup | null): number {
  if (!group || (!group.page && !group.entries.length)) return -Infinity;
  const { t0 } = clockOf(group);
  const loaded = loadedAt(group);
  const views = pageViews(group);
  const last = Math.max(0, ...ctxMoments(group).map((m) => m.at), ...views.map((v) => v.at));
  return t0 + Math.max(Math.min(loaded ?? Infinity, SETTLE_WAIT_MS), Math.min(views[0]?.at ?? Infinity, SETTLE_WAIT_MS), last + BURST_MS);
}

/**
 * A check's detail cut to one line for a tile: its first sentence, up to any colon.
 * "data holds numbers, not only strings: 40020571." gives "data holds numbers, not only strings".
 */
export function shortOf(detail: string): string {
  const d = detail.replace(/^On the [^:]+: /, '');
  const sentence = /^(.*?)\.(?=\s|$)/.exec(d)?.[1] ?? d;
  return sentence.split(': ')[0];
}

const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** The context in force at time t on a load. */
function ctxAt(moments: CtxMoment[], t: number): Ctx | null {
  let c: Ctx | null = null;
  for (const m of moments) if (m.t <= t) c = m.ctx;
  return c;
}

/** A language and a country, as DY's localisation for Variations needs: en_GB. */
export const LOCALE = /^[a-z]{2}_[A-Z]{2}$/;

/** Format checks for one context, as DY's Page Context for Web describes it. */
export function formatChecks(c: Ctx): Check[] {
  const out: Check[] = [];
  const TYPE = 'type is a DY page type, in capitals';
  if (c.type === null) out.push(check('context.type', TYPE, 'differs', 'No type was sent.', FIX_FORMAT));
  else if (c.type !== c.type.toUpperCase()) out.push(check('context.type', TYPE, 'differs', `${c.type} isn't in capitals.`, FIX_FORMAT));
  else if (!(PAGE_TYPES as readonly string[]).includes(c.type)) out.push(check('context.type', TYPE, 'differs', `${c.type} isn't one of DY's page types: ${PAGE_TYPES.join(', ')}.`, FIX_FORMAT));
  else out.push(check('context.type', TYPE, 'ok', `${c.type}.`));

  const type = c.type?.toUpperCase() ?? null;
  const DATA = type === 'PRODUCT' ? 'data is an array with one SKU'
    : type === 'CATEGORY' ? 'data is the category path, as strings'
      : type === 'CART' ? 'data is the cart SKUs, [] when empty'
        : 'data is an array of strings';
  const data = c.data;
  if (data === undefined || data === null) {
    if (type === 'PRODUCT' || type === 'CATEGORY') out.push(check('context.data', DATA, 'differs', 'No data was sent.', FIX_FORMAT));
    else if (type === 'CART') out.push(check('context.data', DATA, 'differs', 'No data was sent. An empty cart sends [].', FIX_FORMAT));
    else out.push(check('context.data', DATA, 'ok', `None, which ${type ?? 'this type'} doesn't need.`));
  } else if (!Array.isArray(data)) {
    out.push(check('context.data', DATA, 'differs', `data is ${typeof data === 'string' ? 'a string' : `a ${typeof data}`}, not an array.`, FIX_FORMAT));
  } else if (data.some((x) => typeof x !== 'string')) {
    const odd = [...new Set(data.filter((x) => typeof x !== 'string').map((x) => (x === null ? 'null' : typeof x)))];
    // Name the values, and how they should be sent, so the fix needs no lookup.
    const bad = data.filter((x) => typeof x !== 'string').slice(0, 3);
    const shown = bad.map((x) => JSON.stringify(x) ?? String(x));
    const quoted = bad.filter((x) => typeof x === 'number').map((x) => `"${x}"`);
    const more = data.filter((x) => typeof x !== 'string').length - bad.length;
    out.push(check('context.data', DATA, 'differs',
      `data holds ${list(odd.map((x) => `${x}${x === 'null' ? '' : 's'}`))}, not only strings: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
      quoted.length ? `Send each SKU as a string, such as ${quoted[0]}` : FIX_FORMAT));
  } else if (type === 'PRODUCT' && data.length !== 1) {
    out.push(check('context.data', DATA, 'differs', data.length ? `data has ${data.length} SKUs, not one.` : 'data is empty.', FIX_FORMAT));
  } else if (type === 'CATEGORY' && !data.length) {
    out.push(check('context.data', DATA, 'differs', 'data is empty. Send the full path, top level first.', FIX_FORMAT));
  } else {
    const n = data.length;
    out.push(check('context.data', DATA, 'ok',
      type === 'PRODUCT' ? `One SKU: ${data[0]}.`
        : type === 'CATEGORY' ? `${n} level${n === 1 ? '' : 's'}: ${data.join(' › ')}.`
          : type === 'CART' ? (n ? `${n} SKU${n === 1 ? '' : 's'}.` : 'An empty cart.')
            : n ? `${n} string${n === 1 ? '' : 's'}.` : 'An empty array.'));
  }

  if (c.lng !== undefined) {
    // Oscar (2026-12-14): any lng is valid (en, de, en_GB) as long as it matches the product
    // feed's locale, which the tool can't see. Only DY's localisation for Variations needs xx_XX.
    const LNG = "lng is the product feed's locale";
    out.push(typeof c.lng !== 'string' || !c.lng.trim()
      ? check('context.lng', LNG, 'differs', `lng is ${JSON.stringify(c.lng)}.`, FIX_LNG)
      : LOCALE.test(c.lng)
        ? check('context.lng', LNG, 'ok', `${c.lng}, in the form DY's localisation for Variations needs.`)
        : check('context.lng', LNG, 'na', `${c.lng}, as the page set it: fine when it matches the product feed's locale. Only DY's localisation for Variations needs the form en_GB.`));
  }
  return out;
}

/**
 * Page views that carried OTHER right after the page emptied the context (set it to undefined, or
 * to something that isn't one): DY uses OTHER when it finds no context, and counts a page view for
 * it. A change found by looking may have happened any time after the look before, so page views
 * from then count. An OTHER the page set itself, with its caller seen, is the page's own.
 */
export function otherAfterClear(group: PageGroup): Array<{ cleared: number; view: PageView }> {
  const { rel } = clockOf(group);
  const notes = group.entries
    .filter((e): e is NoteEntry => e.k === 'note' && (e.kind === 'context' || e.kind === 'context-changed'))
    .sort((a, b) => a.t - b.t);
  const views = pageViews(group);
  const out: Array<{ cleared: number; view: PageView }> = [];
  for (const [i, n] of notes.entries()) {
    const d = dataOf(n.data);
    if (ctxOf(d.value)) continue;
    const from = typeof d.since === 'number' ? Math.min(n.t, fromPageClock(n, d.since)) : n.t;
    // The page's own next context ends the gap.
    const refill = notes.slice(i + 1).find((x) => ctxOf(dataOf(x.data).value) && setByPage(x) && ctxOf(dataOf(x.data).value)?.type !== 'OTHER');
    const view = views.find((v) => v.e.t > from && v.e.t - n.t <= ROUTE_MS && (!refill || v.e.t <= refill.t));
    if (view?.ctx?.type === 'OTHER' && !out.some((x) => x.view === view)) out.push({ cleared: rel(n.t), view });
  }
  return out;
}

/**
 * A page read from a HAR: what its HTML did with the context, and the page views DY got. A HAR
 * shows no clicks and nothing the page's scripts did, so a burst of page views can't be judged.
 */
function harTimingChecks(group: PageGroup): Check[] {
  const head = htmlHeadOf(group);
  const first = head ? head.dy.filter((x) => scriptFileOf(x.src)).map((x) => x.index).sort((a, b) => a - b)[0] ?? null : null;
  const views = pageViews(group);
  const out: Check[] = [];
  out.push(
    !head
      ? check('context.before', 'Set before the scripts run', 'unknown', HAR_NO_HTML)
      : head.context !== null && first !== null && head.context < first
        ? check('context.before', 'Set before the scripts run', 'ok', `An inline script sets it in the page's HTML, at tag ${head.context + 1} of the head, above DY's scripts at tag ${first + 1}.`)
        : check('context.before', 'Set before the scripts run', 'unknown', `${head.context !== null ? `The page's HTML sets it at tag ${head.context + 1} of the head, below DY's scripts` : "The page's HTML doesn't set it above DY's scripts"}, and a HAR can't show whether another script set it sooner.`),
  );
  const OWN = 'Set by the page, not OTHER from DY';
  const other = views.find((v) => v.ctx?.type === 'OTHER');
  out.push(
    !views.length
      ? check('context.own', OWN, 'unknown', 'DY got no page view on this page load in the HAR.')
      : other
        ? check('context.own', OWN, 'unknown', `The page view at ${formatOffset(other.at)} carried OTHER: the page may have set it, or DY used it because it found no context. A HAR can't tell which.`)
        : check('context.own', OWN, 'ok', `${views.length === 1 ? 'The page view' : `All ${views.length} page views`} carried ${list([...new Set(views.map((v) => ctxText(v.ctx)))])}, never OTHER.`),
  );
  const STEADY = "Doesn't switch while the page loads, or several times at once";
  const close = views.findIndex((v, i) => i > 0 && v.e.t - views[i - 1].e.t <= BURST_MS);
  const story = views.map((v) => `${ctxText(v.ctx)} at ${formatOffset(v.at)}`).join(', then ');
  out.push(
    views.length <= 1
      ? check('context.steady', STEADY, views.length ? 'ok' : 'unknown', views.length ? 'One page view on this page load.' : 'DY got no page view on this page load in the HAR.')
      : close > 0
        ? check('context.steady', STEADY, 'unknown', `DY got ${views.length} page views: ${story}. Two came within ${formatGap(views[close].e.t - views[close - 1].e.t)}, and a HAR doesn't show whether a click came between.`)
        : check('context.steady', STEADY, 'ok', `${story}: DY counts each change as a page view.`),
  );
  return out;
}

function timingChecks(group: PageGroup, moments: CtxMoment[]): Check[] {
  const watched = notesOf(group.entries, 'start').length > 0;
  if (!watched && isHarLoad(group)) return harTimingChecks(group);
  if (!watched) return [check('context.before', 'Set before the scripts run', 'unknown', unwatchedText(group))];
  const dynamic = scriptRanAt(group, 'api_dynamic.js');
  const ran = dynamic ?? scriptRanAt(group, 'api_static.js');
  const file = dynamic !== null ? 'api_dynamic.js' : 'api_static.js';
  const loaded = loadedAt(group);
  const pageSet = moments.find((m) => m.source !== 'dy');
  const dySet = moments.find((m) => m.source === 'dy');
  const empty = emptySets(group)[0] ?? null;
  const out: Check[] = [];

  const BEFORE = 'Set before the scripts run';
  out.push(
    ran === null
      ? check('context.before', BEFORE, 'unknown', "DY's scripts haven't run on this page yet.")
      : !pageSet || (dySet && dySet.t < pageSet.t && dySet.at <= ran)
        ? check('context.before', BEFORE, 'differs', empty && empty.at <= ran && !pageSet
          ? `The page set DY.recommendationContext to ${empty.what} at ${formatMs(empty.at)}, so DY had no context when ${file} ran at ${formatMs(ran)}${dySet ? ` and used ${ctxText(dySet.ctx)}` : ''}.`
          : `The page set no context before ${file} ran at ${formatMs(ran)}${dySet ? `, so DY used ${ctxText(dySet.ctx)}` : ''}.`, FIX_SET)
        : pageSet.at <= ran
          ? check('context.before', BEFORE, 'ok', `Set at ${formatMs(pageSet.at)}, ${Math.max(0, Math.round(ran - pageSet.at))} ms before ${file} ran.`)
          : pageSet.source === 'seen' && pageSet.since !== null && pageSet.since <= ran
            ? check('context.before', BEFORE, 'unknown', `Found at ${formatMs(pageSet.at)} by looking: it was set between ${formatMs(pageSet.since)} and then, and ${file} ran at ${formatMs(ran)}.`)
            : check('context.before', BEFORE, 'differs', `Set at ${formatMs(pageSet.at)}, after ${file} ran at ${formatMs(ran)}.`, FIX_SET),
  );

  const OWN = 'Set by the page, not OTHER from DY';
  const dyOther = moments.find((m) => m.source === 'dy' && m.ctx.type === 'OTHER');
  const firstView = pageViews(group)[0];
  const cleared = otherAfterClear(group);
  out.push(
    dyOther
      ? when(check('context.own', OWN, 'differs', `DY set OTHER itself at ${formatMs(dyOther.at)}${pageSet && pageSet.t < dyOther.t ? ", replacing the page's context" : ", as the page hadn't set one"}.`, FIX_SET), dyOther.t)
      : cleared.length
        ? when(check('context.own', OWN, 'differs', `The page emptied the context at ${formatOffset(cleared[0].cleared)}, and the page view DY sent at ${formatOffset(cleared[0].view.at)} carried OTHER: DY uses OTHER when it finds no context.${cleared.length > 1 ? ` It happened ${cleared.length} times on this page load.` : ''}`, FIX_CLEARED), cleared[0].view.e.t)
      : pageSet
        ? check('context.own', OWN, 'ok', 'DY assigned no OTHER.')
        : firstView
          ? check('context.own', OWN, 'differs', `The page set no context, so DY counted the page view as ${firstView.ctx?.type ?? 'OTHER'}.`, FIX_SET)
          : check('context.own', OWN, 'unknown', 'No context set on this page yet.'),
  );

  const STEADY = "Doesn't switch while the page loads, or several times at once";
  // A value the page replaced before DY's script read the context is no switch DY sees: it reads the
  // last one. A change after that, while the page still loads, is; later changes are page views.
  const before = ran === null ? [] : moments.filter((m) => m.at <= ran);
  const during = (m: CtxMoment) => (ran === null || m.at > ran) && (loaded === null ? m.at < LOADING_MS : m.at <= loaded);
  const switched = moments.findIndex((m, i) => i > 0 && during(m));
  const later = moments.slice(1).filter((m) => !during(m) && (ran === null || m.at > ran));
  const resets = before.length > 1
    ? `Set ${before.length} different ways between ${formatMs(before[0].at)} and ${formatMs(before.at(-1)!.at)}, before ${file} ran at ${formatMs(ran!)}: DY read only the last.`
    : '';
  // Later changes that came in a burst with the value before them: no visitor moves that fast, so
  // something set the context again (a placeholder, then the real one), and DY counted each.
  // The value DY read counts from when its script ran: that is when DY sent its page view.
  const read = before.at(-1);
  const ranT = ran === null ? null : clockOf(group).t0 + ran;
  const burst = ranT === null ? undefined : burstsOf(group, [...(read ? [read] : []), ...later], (m) => (m === read ? Math.max(m.t, ranT) : m.t))[0];
  out.push(
    switched > 0
      ? when(check('context.steady', STEADY, 'differs', `Switched from ${ctxText(moments[switched - 1].ctx)} to ${ctxText(moments[switched].ctx)} at ${formatMs(moments[switched].at)}, while the page loaded.`, FIX_SET), moments[switched].t)
      : burst
        ? when(check('context.steady', STEADY, 'differs', `${burst.map((m) => `${ctxText(m.ctx)} at ${formatOffset(m.at)}`).join(', then ')}: ${burst.length === 2 ? 'a change' : `${burst.length - 1} changes`} within ${formatGap(burst.at(-1)!.t - burst[0].t)}, with no click between. DY counts each change as a page view.`, FIX_BURST), burst[1].t)
        : later.length
        ? check('context.steady', STEADY, 'ok', `${resets || 'Steady while the page loaded.'} Later it changed to ${list(later.map((m) => `${ctxText(m.ctx)} at ${formatOffset(m.at)}`))}, and DY counts each change as a page view.`)
        : resets
          ? check('context.steady', STEADY, 'ok', resets)
          : moments.length
            ? check('context.steady', STEADY, 'ok', 'Set once, and it stayed.')
            : check('context.steady', STEADY, 'unknown', 'No context set on this page yet.'),
  );
  return out;
}

/** SKUs in a cart array, such as Sync Cart's or Add to Cart's. With raw, notes each as it was sent. */
function cartSkus(cart: unknown, raw?: Map<string, unknown>): string[] {
  if (!Array.isArray(cart)) return [];
  const ids = cart.map((x) => dataOf(x).productId).filter((x) => x !== undefined && x !== null);
  if (raw) for (const x of ids) if (!raw.has(String(x))) raw.set(String(x), x);
  return ids.map(String);
}

/**
 * The first event after a moment that lists the whole cart (Add to Cart, Sync Cart and others
 * send it), with the SKUs added or removed from that moment up to it.
 */
function laterCart(log: LogEntry[], from: number, raw?: Map<string, unknown>): { t: number; name: string; skus: string[]; touched: Set<string> } | null {
  const touched = new Set<string>();
  for (const e of log.filter(isDpx).filter((x) => x.t > from).sort((a, b) => a.t - b.t)) {
    const ev = dpxEvent(e);
    const id = ev.props?.productId;
    if ((ev.dyType === 'add-to-cart-v1' || ev.dyType === 'remove-from-cart-v1') && id !== undefined && id !== null && id !== '') touched.add(String(id));
    if (Array.isArray(ev.props?.cart)) return { t: e.t, name: ev.name || 'event', skus: cartSkus(ev.props!.cart, raw), touched };
  }
  return null;
}

interface RouteMove {
  t: number;
  path: string;
  /** ok: the context changed with it. late: it didn't within ROUTE_MS. open: too soon to say. */
  status: 'ok' | 'late' | 'open';
  /** For a late one: how long the context took to change, if it did before the next move. */
  lag: number | null;
  to: Ctx | null;
}

/** Each move to a new path in a load (pushState or popstate), and whether the context moved with it. */
function routeMoves(group: PageGroup, moments: CtxMoment[]): RouteMove[] {
  let lastPath = group.page ? pathOf(group.page.url) : null;
  const moves: Array<{ t: number; path: string }> = [];
  for (const n of notesOf(group.entries, 'url-change')) {
    const path = pathOf(String(dataOf(n.data).url ?? n.url));
    if (path !== lastPath) moves.push({ t: n.t, path });
    lastPath = path;
  }
  const end = group.entries.reduce((m, e) => Math.max(m, e.t), -Infinity);
  return moves.map((m, i) => {
    if (moments.some((x) => x.t >= m.t - 50 && x.t <= m.t + ROUTE_MS)) return { ...m, status: 'ok', lag: null, to: null };
    // The page moved on (another URL, a new page load) or the log ends before the context could change.
    const stop = Math.min(moves[i + 1]?.t ?? Infinity, end);
    if (stop < m.t + ROUTE_MS) return { ...m, status: 'open', lag: null, to: null };
    const later = moments.find((x) => x.t > m.t + ROUTE_MS && x.t <= stop + 50) ?? null;
    return { ...m, status: 'late', lag: later ? later.t - m.t : null, to: later?.ctx ?? null };
  });
}

/** What the context did after a late move: "but the context stayed HOMEPAGE". */
function lateText(move: RouteMove, moments: CtxMoment[]): string {
  const kept = ctxText(ctxAt(moments, move.t));
  return move.lag === null || !move.to
    ? `but the context stayed ${kept}`
    : `but the context changed only ${formatGap(move.lag)} later, to ${ctxText(move.to)}: until then DY kept ${kept}`;
}

function signalChecks(log: LogEntry[], groups: PageGroup[], group: PageGroup, moments: CtxMoment[]): Check[] {
  const out: Check[] = [];
  const events = group.entries.filter(isDpx).map((e) => ({ e, ev: dpxEvent(e) }));
  const views = pageViews(group);
  const types = new Set([...moments.map((m) => m.ctx.type), ...views.map((x) => x.ctx?.type)]);

  // Each page view should carry a context the page set: anything else came from somewhere else.
  const set = moments.filter((m) => m.source !== 'dy');
  if (isHarLoad(group) && views.length && !notesOf(group.entries, 'start').length) {
    out.push(check('context.received', 'DY received the context the page set', 'unknown', `DY received ${list([...new Set(views.map((v) => ctxText(v.ctx)))])}. ${HAR_ONLY} So what the page set isn't known.`));
  } else if (set.length && views.length && notesOf(group.entries, 'start').length) {
    const RECEIVED = 'DY received the context the page set';
    const { rel } = clockOf(group);
    const odd = views.filter((x) => x.ctx && !set.some((m) => sameCtx(m.ctx, x.ctx)));
    out.push(odd.length
      ? when(check('context.received', RECEIVED, 'differs', `The page view at ${formatOffset(rel(odd[0].e.t))} carried ${ctxText(odd[0].ctx)}, but the page set ${list([...new Set(set.map((m) => ctxText(m.ctx)))])}${odd.length > 1 ? ` (${odd.length} page views like this)` : ''}. Something else sent it, such as a second call or a context detection rule.`, FIX_SET), odd[0].e.t)
      : check('context.received', RECEIVED, 'ok', `${views.length === 1 ? 'The page view' : `All ${views.length} page views`} carried the context the page set.`));
  }

  if (types.has('PRODUCT')) {
    const SKU = 'Same SKU as the Add to Cart on this page';
    // Against the product page's own context, even where the page switched to CART as it added.
    const adds = events
      .filter((x) => x.ev.dyType === 'add-to-cart-v1')
      .map((x) => ({ t: x.e.t, id: x.ev.props?.productId, ctx: productCtxAt(moments, views, x.e.t) }))
      .filter((x) => x.ctx !== null);
    const off = adds.filter((x) => String(x.id ?? '') !== ctxData(x.ctx)[0]);
    const skus = [...new Set(adds.map((x) => ctxData(x.ctx)[0]))];
    const sent = (id: unknown) => (id === undefined || id === null ? 'no productId' : id === '' ? 'an empty productId ("")' : `productId ${String(id)}`);
    const which = off.length === adds.length ? (adds.length === 1 ? 'Add to Cart' : `All ${adds.length} Add to Cart events`) : `${off.length} of ${adds.length} Add to Cart events`;
    out.push(when(
      !adds.length
        ? check('context.sku', SKU, 'unknown', 'No Add to Cart on this page yet.')
        : off.length
          ? check('context.sku', SKU, 'differs', `${which} sent ${list([...new Set(off.map((x) => sent(x.id)))])}, but the context said ${list([...new Set(off.map((x) => ctxData(x.ctx)[0] ?? '(none)'))])}.`, off.every((x) => x.id === undefined || x.id === null || x.id === '') ? FIX_SKU_EMPTY : FIX_SKU)
          : check('context.sku', SKU, 'ok', `Add to Cart sent productId ${list(skus)}, the same SKU as the context${adds.length > 1 ? `, ${adds.length} times` : ''}.`),
    // With no Add to Cart yet, the check belongs to the product page.
    (off[0] ?? adds[0])?.t ?? moments.find((m) => m.ctx.type === 'PRODUCT')?.t ?? views.find((v) => v.ctx?.type === 'PRODUCT')?.e.t));
  }

  // DY credits an Add to Cart to the campaigns of the page context it last received.
  const added = events.filter((x) => x.ev.dyType === 'add-to-cart-v1');
  if (added.length) {
    const all = tabViews(groups);
    const orders = added.map((x) => eventOrder(all, groups, group, x.e, 'Add to Cart'));
    const late = orders.filter((o) => o.status === 'differs');
    const closest = orders.filter((o) => o.spare !== null).sort((a, b) => a.spare! - b.spare!)[0];
    const lateAt = added[orders.findIndex((o) => o.status === 'differs')]?.e.t ?? added[0].e.t;
    out.push(when(late.length
      ? check('context.order', ORDER, 'differs', `${added.length > 1 ? `${late.length} of ${added.length} Add to Cart events. ` : ''}${late[0].detail}`, FIX_ORDER)
      : orders.some((o) => o.status === 'unknown')
        ? check('context.order', ORDER, 'unknown', orders.find((o) => o.status === 'unknown')!.detail)
        : check('context.order', ORDER, 'ok', added.length === 1
          ? `Add to Cart: ${orders[0].detail}`
          : closest
            ? `All ${added.length} Add to Cart events. The closest: ${closest.detail}`
            : `All ${added.length} Add to Cart events. ${orders[0].detail.replace('DY got it', 'DY got each')}`), lateAt));
  }

  const cartAt = [...moments.map((m) => ({ t: m.t, ctx: m.ctx })), ...views.map((x) => ({ t: x.e.t, ctx: x.ctx }))]
    .filter((x): x is { t: number; ctx: Ctx } => x.ctx?.type === 'CART')
    .sort((a, b) => a.t - b.t)
    .at(-1);
  if (cartAt) {
    const CART = "Cart context matches the cart in DY's cart events";
    const skus = ctxData(cartAt.ctx);
    // Each SKU as it was sent, so a string shows in quotes and a number bare: the context's, then DY's events'.
    const ctxRaw = new Map<string, unknown>(Array.isArray(cartAt.ctx.data) ? (cartAt.ctx.data as unknown[]).map((x) => [String(x), x]) : []);
    const evRaw = new Map<string, unknown>();
    const inCtx = (xs: string[]) => list(xs.map((x) => asSent(ctxRaw.has(x) ? ctxRaw.get(x) : x)));
    const inEvents = (xs: string[]) => list(xs.map((x) => asSent(evRaw.has(x) ? evRaw.get(x) : x)));
    // Events sent with the cart context, or just before it, count; later ones change the cart again.
    const upTo = cartAt.t + PAIR_MS;
    const syncs = events.filter((x) => x.ev.dyType === 'sync-cart-v1');
    const sync = syncs.filter((x) => x.e.t <= upTo).at(-1) ?? syncs[0];
    const synced = sync ? cartSkus(sync.ev.props?.cart, evRaw) : null;
    // The SKUs in the cart by DY's own events: the latest one before the cart context that listed
    // the whole cart (Add to Cart sends it, with items from earlier visits), then each add and
    // remove after it. Without one, the SKUs added in this visit and not removed since.
    const inCart = new Set<string>();
    const listedBy = new Map<string, { name: string; t: number }>();
    let listing: { name: string; t: number } | null = null;
    let addsSince = 0;
    let adds = 0;
    for (const e of log.filter(isDpx).filter((x) => x.t <= upTo).sort((a, b) => a.t - b.t)) {
      const ev = dpxEvent(e);
      const id = ev.props?.productId;
      const has = id !== undefined && id !== null && id !== '';
      if (has && !evRaw.has(String(id))) evRaw.set(String(id), id);
      if (Array.isArray(ev.props?.cart) && (ev.dyType === 'add-to-cart-v1' || ev.dyType === 'sync-cart-v1' || ev.dyType === 'remove-from-cart-v1')) {
        inCart.clear();
        listedBy.clear();
        listing = { name: ev.name || 'event', t: e.t };
        addsSince = 0;
        for (const sku of cartSkus(ev.props!.cart, evRaw)) {
          inCart.add(sku);
          listedBy.set(sku, listing);
        }
        // An Add to Cart's own cart already holds what it added.
        if (has) listedBy.delete(String(id));
        if (ev.dyType === 'add-to-cart-v1') adds++;
        continue;
      }
      if (!has) continue;
      if (ev.dyType === 'add-to-cart-v1') {
        inCart.add(String(id));
        listedBy.delete(String(id));
        adds++;
        addsSince++;
      } else if (ev.dyType === 'remove-from-cart-v1') inCart.delete(String(id));
    }
    const missing = [...inCart].filter((s) => !skus.includes(s));
    const missingAdded = missing.filter((s) => !listedBy.has(s));
    const missingListed = missing.filter((s) => listedBy.has(s));
    const offSync = synced ? [...new Set([...synced.filter((s) => !skus.includes(s)), ...skus.filter((s) => !synced.includes(s))])] : [];
    // A later event's cart lists the whole cart: what it holds that nothing added in between was
    // in the cart here too, such as an item added on an earlier visit.
    const later = laterCart(log, upTo, evRaw);
    const before = later ? later.skus.filter((s) => !later.touched.has(s) && !skus.includes(s)) : [];
    const was = (n: number) => (n === 1 ? 'was' : 'were');
    const missingText = [
      missingAdded.length ? `${inEvents(missingAdded)} ${was(missingAdded.length)} added in this visit` : '',
      missingListed.length ? `the ${listedBy.get(missingListed[0])!.name} ${formatGap(cartAt.t - listedBy.get(missingListed[0])!.t)} before listed ${inEvents(missingListed)} in the cart` : '',
    ].filter(Boolean).join(', and ');
    out.push(when(
      offSync.length
        ? check('context.cart', CART, 'differs', `The cart context lists ${skus.length ? inCtx(skus) : 'nothing'}, but Sync Cart lists ${synced!.length ? inEvents(synced!) : 'nothing'}.`, FIX_CART)
        : missing.length
          ? check('context.cart', CART, 'differs', `${missingText[0].toUpperCase()}${missingText.slice(1)}, but the cart context lists ${skus.length ? inCtx(skus) : 'nothing'}, and no Remove from Cart was seen.`, FIX_CART)
          : before.length
            ? check('context.cart', CART, 'differs', `The cart context lists ${skus.length ? inCtx(skus) : 'nothing'}, but the ${later!.name} ${formatGap(later!.t - cartAt.t)} later listed ${inEvents(before)} in the cart, and no Add to Cart for ${before.length === 1 ? 'it' : 'them'} came in between, so ${before.length === 1 ? 'it was' : 'they were'} in the cart here already.`, FIX_CART)
          : !synced && !adds && !listing
            ? check('context.cart', CART, 'unknown', 'No Sync Cart or Add to Cart to compare with yet.')
            : check('context.cart', CART, 'ok', `${skus.length} SKU${skus.length === 1 ? '' : 's'}, the same as ${[
              synced ? 'Sync Cart' : '',
              // The cart an earlier event listed, unless that was the Sync Cart just named.
              listing && !(sync && listing.t === sync.e.t && !addsSince)
                ? `the cart listed by the ${listing.name} ${listing.t <= cartAt.t ? `${formatGap(cartAt.t - listing.t)} before` : `${formatGap(listing.t - cartAt.t)} after`}${addsSince ? `, with the ${addsSince === 1 ? 'add' : `${addsSince} adds`} since` : ''}`
                : !listing && adds ? 'the SKUs added in this visit' : '',
            ].filter(Boolean).join(' and ')}.`),
    cartAt.t));
  }

  // Single-page sites: a new route needs a new context, or DY keeps the last page's.
  const moves = routeMoves(group, moments);
  if (moves.length) {
    const SPA = 'Changes with the URL';
    const { rel } = clockOf(group);
    const inTime = moves.filter((m) => m.status === 'ok').length;
    const late = moves.filter((m) => m.status === 'late');
    if (late.length) {
      const [first] = late;
      const longest = Math.max(...late.map((x) => x.lag ?? 0));
      const more = late.length > 1 ? ` (${late.length} times${late.every((x) => x.lag !== null) ? `, the longest ${formatGap(longest)}` : ''})` : '';
      out.push(when(check('context.route', SPA, 'differs', `The URL changed to ${first.path} at ${formatOffset(rel(first.t))}, ${lateText(first, moments)}${more}.`, FIX_SPA), first.t));
    } else if (inTime) {
      out.push(check('context.route', SPA, 'ok', `The context changed with ${inTime === 1 ? 'the URL change' : `each of ${inTime} URL changes`}.`));
    }
  }
  return out;
}

/** Every context in this tab, in order, as DY received it in page views, else as the page set it. */
function journey(groups: PageGroup[]): Array<{ t: number; ctx: Ctx; group: PageGroup }> {
  const out: Array<{ t: number; ctx: Ctx; group: PageGroup }> = [];
  for (const group of groups) {
    const views = pageViews(group).filter((x) => x.ctx);
    if (views.length) for (const x of views) out.push({ t: x.e.t, ctx: x.ctx!, group });
    else for (const m of ctxMoments(group)) out.push({ t: m.t, ctx: m.ctx, group });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** The category paths seen, as a tree, with the SKUs opened straight from each. */
function categoryMap(groups: PageGroup[], current: Ctx | null): { map: CategoryNode[]; reachedFrom: string[] | null; categories: number } {
  const roots: CategoryNode[] = [];
  const find = (path: string[]): CategoryNode => {
    let level = roots;
    let node: CategoryNode | null = null;
    path.forEach((name, i) => {
      node = level.find((n) => n.name === name) ?? null;
      if (!node) {
        node = { name, path: path.slice(0, i + 1), skus: [], children: [], current: false };
        level.push(node);
      }
      level = node.children;
    });
    return node!;
  };
  const seen = new Set<string>();
  let prev: Ctx | null = null;
  let reachedFrom: string[] | null = null;
  const currentSku = current?.type === 'PRODUCT' ? ctxData(current)[0] : null;
  for (const { ctx } of journey(groups)) {
    const data = ctxData(ctx);
    if (ctx.type === 'CATEGORY' && data.length) {
      find(data);
      seen.add(JSON.stringify(data));
    }
    if (ctx.type === 'PRODUCT' && data.length && prev?.type === 'CATEGORY' && ctxData(prev).length) {
      const from = find(ctxData(prev));
      if (!from.skus.includes(data[0])) from.skus.push(data[0]);
      if (data[0] === currentSku) reachedFrom = from.path;
    }
    prev = ctx;
  }
  const mark = current?.type === 'CATEGORY' ? ctxData(current) : reachedFrom;
  if (mark?.length && seen.size) find(mark).current = true;
  return { map: roots, reachedFrom, categories: seen.size };
}

function historyOf(groups: PageGroup[]): HistoryRow[] {
  const rows: HistoryRow[] = [];
  for (const group of groups) {
    if (!group.page) continue;
    const path = pathOf(group.page.url);
    const moments = ctxMoments(group);
    if (!moments.length) {
      const view = pageViews(group).find((x) => x.ctx);
      if (view) rows.push({ t: view.e.t, ctx: view.ctx!, path, note: "Page load, from DY's page view: the watcher wasn't running", status: 'unknown' });
      continue;
    }
    const ran = scriptRanAt(group, 'api_dynamic.js') ?? scriptRanAt(group, 'api_static.js');
    const loaded = loadedAt(group);
    moments.forEach((m, i) => {
      if (i === 0) {
        const late = ran !== null && m.at > ran;
        rows.push({
          t: m.t, ctx: m.ctx, path,
          note: m.source === 'dy' ? `Page load. DY set ${m.ctx.type ?? 'it'} itself at ${formatMs(m.at)}`
            : late ? `Page load. Set at ${formatMs(m.at)}, after the scripts ran`
              : `Page load. Set at ${formatMs(m.at)}${moments.length === 1 ? ', once' : ''}`,
          status: m.source === 'dy' || late ? 'differs' : 'ok',
        });
      } else if (ran !== null && m.at <= ran) {
        // Replaced before DY's script read it: DY saw only the last value.
        rows.push({ t: m.t, ctx: m.ctx, path, note: `Set again at ${formatMs(m.at)}, before DY's script read it`, status: 'ok' });
      } else {
        const during = loaded === null ? m.at < LOADING_MS : m.at <= loaded;
        rows.push({
          t: m.t, ctx: m.ctx, path,
          note: during ? `Switched at ${formatMs(m.at)}, while the page loaded` : `Changed at ${formatOffset(m.at)}, after the page loaded${m.by ? `, ${m.by}` : ''}`,
          status: during ? 'differs' : 'ok',
        });
      }
    });
  }
  return rows.sort((a, b) => b.t - a.t);
}

function timelineOf(group: PageGroup, moments: CtxMoment[]): TimelineStep[] {
  const { rel } = clockOf(group);
  const steps: TimelineStep[] = [{ at: 0, text: 'Page request starts', kind: 'muted' }];
  moments.forEach((m, i) => {
    const who = m.source === 'dy' ? 'DY set' : i === 0 ? 'Context set' : 'Context changed';
    steps.push({ at: m.at, text: `${who}: ${ctxText(m.ctx)}`, kind: 'ctx' });
  });
  for (const file of ['api_dynamic.js', 'api_static.js'] as const) {
    const ran = scriptRanAt(group, file);
    if (ran !== null) steps.push({ at: ran, text: `${file} ran`, kind: 'script' });
  }
  for (const v of pageViews(group)) steps.push({ at: v.at, text: `uia page view sent${v.ctx ? `: ${v.ctx.type ?? '?'}` : ''}`, kind: 'uia' });
  for (const e of group.entries.filter(isDpx)) {
    const ev = dpxEvent(e);
    if (ev.dyType === 'add-to-cart-v1' || ev.dyType === 'sync-cart-v1' || ev.dyType === 'purchase-v1') {
      steps.push({ at: rel(e.t), text: `${ev.name}${ev.props?.productId !== undefined ? `: productId ${String(ev.props.productId)}` : ''}`, kind: 'event' });
    }
  }
  const loaded = loadedAt(group);
  if (loaded !== null) steps.push({ at: loaded, text: 'Page loaded', kind: 'muted' });
  return steps.sort((a, b) => a.at - b.at).slice(0, 16);
}

/** The format of a context, with any other context on the load that DY saw and that breaks it. */
function formatOf(ctx: Ctx | null, moments: CtxMoment[], unseen: Set<CtxMoment>): Check[] {
  const format = ctx ? formatChecks(ctx) : [];
  for (const m of moments) {
    if (unseen.has(m) || sameCtx(m.ctx, ctx)) continue;
    for (const c of formatChecks(m.ctx)) {
      const i = format.findIndex((x) => x.id === c.id);
      if (c.status === 'differs' && (i < 0 || format[i].status !== 'differs')) {
        const row = { ...c, detail: `On the ${m.ctx.type ?? 'earlier'} context at ${formatOffset(m.at)}: ${c.detail}` };
        if (i < 0) format.push(row);
        else format[i] = row;
      }
    }
  }
  return format;
}

/** The context a load ended on: the latest the page set, else the latest DY used, else DY's page view's. */
function finalCtx(group: PageGroup, moments: CtxMoment[]): { ctx: Ctx | null; by: string | null } {
  const latest = moments.filter((m) => m.source !== 'dy').at(-1) ?? moments.at(-1) ?? null;
  // Without the watcher, DY's own page view still says what it was told.
  const fromDy = pageViews(group).filter((x) => x.ctx).at(-1)?.ctx ?? null;
  return { ctx: latest?.ctx ?? fromDy, by: latest?.by ?? null };
}

/** A page's status: what differs, else whether its timing and format are known. */
function statusOf(checks: Check[]): CheckStatus {
  if (checks.some((c) => c.status === 'differs')) return 'differs';
  const core = checks.filter((c) => TIMING_IDS.has(c.id) || FORMAT_IDS.has(c.id));
  if (core.some((c) => c.status === 'unknown') || !core.length) return 'unknown';
  return 'ok';
}

function lineOf(p: Omit<ContextPage, 'line'>): string {
  if (!p.ctx) return p.dyRan ? 'DY ran, the page set nothing' : 'No context';
  const bad = p.checks.find((c) => c.status === 'differs');
  if (bad) return shortOf(bad.detail);
  const unknown = p.checks.find((c) => c.status === 'unknown' && (TIMING_IDS.has(c.id) || FORMAT_IDS.has(c.id)));
  if (unknown) return shortOf(unknown.detail);
  const data = ctxData(p.ctx);
  const has = (id: string) => p.checks.some((c) => c.id === id && c.status === 'ok');
  if (p.ctx.type === 'CATEGORY' && data.length) return data.join(' › ');
  if (p.ctx.type === 'PRODUCT' && data.length) return has('context.sku') ? `SKU ${data[0]}, the same as the Add to Cart` : `SKU ${data[0]}`;
  if (p.ctx.type === 'CART') return !data.length ? 'An empty cart' : `${data.length} SKU${data.length === 1 ? '' : 's'}${has('context.cart') ? ", the same as DY's cart events" : ''}`;
  if (p.index > 0) return 'Changed with the URL';
  return `Set before the scripts${p.views === 1 ? ', one page view' : p.views > 1 ? `, ${p.views} page views` : ''}`;
}

/**
 * The pages of a load, each judged on its own: a check about one moment (a page view, an Add to
 * Cart, a URL change) goes to the page it happened on, the rest to the load's first page.
 */
function pagesOfLoad(group: PageGroup, moments: CtxMoment[], timing: Check[], signals: Check[]): ContextPage[] {
  if (!group.page) return [];
  const load = group.page.t;
  const pages = pagesOf(group);
  // A context set just before the URL changed belongs to the new page.
  const indexAt = (t: number) => pageIndexAt(pages, t + 50);
  const ran = readAt(group);
  const file = ran === null ? null : scriptRanAt(group, 'api_dynamic.js') !== null ? 'api_dynamic.js' : 'api_static.js';
  const unseen = unseenByDy(moments, ran);
  const dyRan = notesOf(group.entries, 'script-load').some((n) => scriptFileOf(String(dataOf(n.data).src ?? '')));
  const routes = routeMoves(group, moments);
  const whole = finalCtx(group, moments);
  const { rel } = clockOf(group);
  return pages.map((page, index) => {
    const mine = moments.filter((m) => indexAt(m.t) === index);
    const own = mine.filter((m) => m.source !== 'dy').at(-1) ?? mine.at(-1) ?? null;
    // A route the context didn't follow keeps the last page's context: that is what DY had.
    const kept = index > 0 && !own ? moments.filter((m) => m.t < page.t).at(-1) ?? null : null;
    const ctx = pages.length === 1 ? whole.ctx : own?.ctx ?? kept?.ctx ?? (index === 0 ? whole.ctx : null);
    const by = pages.length === 1 ? whole.by : (own ?? kept)?.by ?? null;
    const checks: Check[] = [];
    for (const c of timing) if (indexAt(evidenceAt.get(c) ?? load) === index) checks.push(c);
    if (index > 0) {
      const move = routes.find((m) => indexAt(m.t) === index);
      const SPA = 'Changes with the URL';
      if (move?.status === 'ok') checks.push(check('context.route', SPA, 'ok', `The context changed with the URL, to ${ctxText(ctx)}.`));
      else if (move?.status === 'late') checks.push(check('context.route', SPA, 'differs', `The URL changed to ${move.path} at ${formatOffset(rel(move.t))}, ${lateText(move, moments)}.`, FIX_SPA));
    }
    checks.push(...formatOf(ctx, pages.length === 1 ? moments : mine, unseen));
    for (const c of signals) if (c.id !== 'context.route' && indexAt(evidenceAt.get(c) ?? load) === index) checks.push(c);
    const pageSet = moments.find((m) => m.source !== 'dy');
    const views = pages.length === 1 ? pageViews(group).length : page.entries.filter(isUia).length;
    const before = index === 0 ? mine.filter((m) => ran === null || m.at <= ran) : mine;
    const p = {
      load,
      index,
      t: page.t,
      url: page.url,
      ctx,
      by,
      checks,
      status: statusOf(checks),
      ahead: index === 0 && ran !== null && pageSet && pageSet.at <= ran ? Math.max(0, Math.round(ran - pageSet.at)) : null,
      file,
      sets: before.length,
      changes: index === 0 ? mine.length - before.length : Math.max(0, mine.length - 1),
      views,
      dyRan,
    };
    return { ...p, line: lineOf(p) };
  });
}

/** The Context page's "Set before the scripts run" for one load: Setup shows the same verdict. */
export function contextBeforeCheck(group: PageGroup): Check {
  const timing = timingChecks(group, ctxMoments(group));
  return timing.find((c) => c.id === 'context.before') ?? check('context.before', 'Set before the scripts run', 'unknown', unwatchedText(group));
}

/** One load's own checks and its pages, without the tab-wide parts (map, history). */
function judgeLoad(log: LogEntry[], groups: PageGroup[], group: PageGroup) {
  const moments = ctxMoments(group);
  const timing = timingChecks(group, moments);
  const signals = signalChecks(log, groups, group, moments);
  return { moments, timing, signals, pages: pagesOfLoad(group, moments, timing, signals) };
}

/** Every page of every load the watcher saw (or a HAR holds), each judged on its own, oldest first. */
export function contextPages(log: LogEntry[], keep: (group: PageGroup) => boolean = () => true): ContextPage[] {
  const groups = groupByPage(log);
  return groups.filter((g) => g.page && isKnownLoad(g) && keep(g)).flatMap((g) => judgeLoad(log, groups, g).pages);
}

/**
 * The Context page's report for the page load shown, or for the load whose page request started
 * at `at` (the QA journey judges each load it passed through).
 */
export function contextReport(log: LogEntry[], at?: number): ContextReport {
  const groups = groupByPage(log);
  const group = at === undefined ? currentLoad(groups) : groups.find((g) => g.page?.t === at) ?? null;
  const judged = group ? judgeLoad(log, groups, group) : null;
  const moments = judged?.moments ?? [];
  const { ctx, by } = group ? finalCtx(group, moments) : { ctx: null, by: null };
  const facts = group ? pageFactsOf(group) : { lang: null, breadcrumb: null };
  const { map, reachedFrom, categories } = categoryMap(groups.filter((g) => g.page && (isFullLoad(g) || pageViews(g).length)), ctx);
  // Values the page replaced before DY's script read the context never reached DY: leave them out.
  const format = formatOf(ctx, moments, unseenByDy(moments, group ? readAt(group) : null));
  return {
    url: group?.page?.url ?? null,
    watched: moments.length > 0,
    ctx,
    by,
    moments,
    timeline: group ? timelineOf(group, moments) : [],
    timing: judged?.timing ?? [],
    format,
    signals: judged?.signals ?? [],
    reachedFrom,
    map,
    categories,
    reference: { breadcrumb: facts.breadcrumb, lang: facts.lang, lng: typeof ctx?.lng === 'string' ? ctx.lng : null },
    history: historyOf(groups),
    load: group?.page?.t ?? null,
    pages: judged?.pages ?? [],
    settleAt: settleAt(group),
  };
}
