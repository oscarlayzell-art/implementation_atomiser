// The Context page: what DY was told about each page, when the page set it, whether it is in DY's
// format, and whether it agrees with DY's other signals: the Add to Cart fired on a product page,
// Sync Cart beside a cart context, the URL on single-page sites, and the category map built while
// browsing. Rules: the check catalogue (plan doc, tab 2) and dy.dev's Page Context for Web; each
// fix is the catalogue's "Next step".

import { fromPageClock, groupByPage, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import { formatGap, formatMs, formatOffset } from '../shared/text.ts';
import { clockOf, currentLoad, HAR_NO_HTML, HAR_ONLY, htmlHeadOf, isFullLoad, isHarLoad, notesOf, scriptFileOf, scriptRanAt, setByPage, unwatchedText } from './setup.ts';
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
const FIX_LNG = 'Use a language and a country code, such as en_GB';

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
    const LNG = 'lng uses the form en_GB';
    out.push(typeof c.lng === 'string' && /^[a-z]{2}_[A-Z]{2}$/.test(c.lng)
      ? check('context.lng', LNG, 'ok', `${c.lng}.`)
      : check('context.lng', LNG, 'differs', `lng is ${JSON.stringify(c.lng)}.`, FIX_LNG));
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
      ? check('context.own', OWN, 'differs', `DY set OTHER itself at ${formatMs(dyOther.at)}${pageSet && pageSet.t < dyOther.t ? ", replacing the page's context" : ", as the page hadn't set one"}.`, FIX_SET)
      : cleared.length
        ? check('context.own', OWN, 'differs', `The page emptied the context at ${formatOffset(cleared[0].cleared)}, and the page view DY sent at ${formatOffset(cleared[0].view.at)} carried OTHER: DY uses OTHER when it finds no context.${cleared.length > 1 ? ` It happened ${cleared.length} times on this page load.` : ''}`, FIX_CLEARED)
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
      ? check('context.steady', STEADY, 'differs', `Switched from ${ctxText(moments[switched - 1].ctx)} to ${ctxText(moments[switched].ctx)} at ${formatMs(moments[switched].at)}, while the page loaded.`, FIX_SET)
      : burst
        ? check('context.steady', STEADY, 'differs', `${burst.map((m) => `${ctxText(m.ctx)} at ${formatOffset(m.at)}`).join(', then ')}: ${burst.length === 2 ? 'a change' : `${burst.length - 1} changes`} within ${formatGap(burst.at(-1)!.t - burst[0].t)}, with no click between. DY counts each change as a page view.`, FIX_BURST)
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

/** SKUs in a cart array, such as Sync Cart's or Add to Cart's. */
function cartSkus(cart: unknown): string[] {
  return Array.isArray(cart) ? cart.map((x) => dataOf(x).productId).filter((x) => x !== undefined && x !== null).map(String) : [];
}

/**
 * The first event after a moment that lists the whole cart (Add to Cart, Sync Cart and others
 * send it), with the SKUs added or removed from that moment up to it.
 */
function laterCart(log: LogEntry[], from: number): { t: number; name: string; skus: string[]; touched: Set<string> } | null {
  const touched = new Set<string>();
  for (const e of log.filter(isDpx).filter((x) => x.t > from).sort((a, b) => a.t - b.t)) {
    const ev = dpxEvent(e);
    const id = ev.props?.productId;
    if ((ev.dyType === 'add-to-cart-v1' || ev.dyType === 'remove-from-cart-v1') && id !== undefined && id !== null && id !== '') touched.add(String(id));
    if (Array.isArray(ev.props?.cart)) return { t: e.t, name: ev.name || 'event', skus: cartSkus(ev.props!.cart), touched };
  }
  return null;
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
      ? check('context.received', RECEIVED, 'differs', `The page view at ${formatOffset(rel(odd[0].e.t))} carried ${ctxText(odd[0].ctx)}, but the page set ${list([...new Set(set.map((m) => ctxText(m.ctx)))])}${odd.length > 1 ? ` (${odd.length} page views like this)` : ''}. Something else sent it, such as a second call or a context detection rule.`, FIX_SET)
      : check('context.received', RECEIVED, 'ok', `${views.length === 1 ? 'The page view' : `All ${views.length} page views`} carried the context the page set.`));
  }

  if (types.has('PRODUCT')) {
    const SKU = 'Same SKU as the Add to Cart on this page';
    // Against the product page's own context, even where the page switched to CART as it added.
    const adds = events
      .filter((x) => x.ev.dyType === 'add-to-cart-v1')
      .map((x) => ({ id: x.ev.props?.productId, ctx: productCtxAt(moments, views, x.e.t) }))
      .filter((x) => x.ctx !== null);
    const off = adds.filter((x) => String(x.id ?? '') !== ctxData(x.ctx)[0]);
    const skus = [...new Set(adds.map((x) => ctxData(x.ctx)[0]))];
    const sent = (id: unknown) => (id === undefined || id === null ? 'no productId' : id === '' ? 'an empty productId ("")' : `productId ${String(id)}`);
    const which = off.length === adds.length ? (adds.length === 1 ? 'Add to Cart' : `All ${adds.length} Add to Cart events`) : `${off.length} of ${adds.length} Add to Cart events`;
    out.push(
      !adds.length
        ? check('context.sku', SKU, 'unknown', 'No Add to Cart on this page yet.')
        : off.length
          ? check('context.sku', SKU, 'differs', `${which} sent ${list([...new Set(off.map((x) => sent(x.id)))])}, but the context said ${list([...new Set(off.map((x) => ctxData(x.ctx)[0] ?? '(none)'))])}.`, off.every((x) => x.id === undefined || x.id === null || x.id === '') ? FIX_SKU_EMPTY : FIX_SKU)
          : check('context.sku', SKU, 'ok', `Add to Cart sent productId ${list(skus)}, the same SKU as the context${adds.length > 1 ? `, ${adds.length} times` : ''}.`),
    );
  }

  // DY credits an Add to Cart to the campaigns of the page context it last received.
  const added = events.filter((x) => x.ev.dyType === 'add-to-cart-v1');
  if (added.length) {
    const all = tabViews(groups);
    const orders = added.map((x) => eventOrder(all, groups, group, x.e, 'Add to Cart'));
    const late = orders.filter((o) => o.status === 'differs');
    const closest = orders.filter((o) => o.spare !== null).sort((a, b) => a.spare! - b.spare!)[0];
    out.push(late.length
      ? check('context.order', ORDER, 'differs', `${added.length > 1 ? `${late.length} of ${added.length} Add to Cart events. ` : ''}${late[0].detail}`, FIX_ORDER)
      : orders.some((o) => o.status === 'unknown')
        ? check('context.order', ORDER, 'unknown', orders.find((o) => o.status === 'unknown')!.detail)
        : check('context.order', ORDER, 'ok', added.length === 1
          ? `Add to Cart: ${orders[0].detail}`
          : closest
            ? `All ${added.length} Add to Cart events. The closest: ${closest.detail}`
            : `All ${added.length} Add to Cart events. ${orders[0].detail.replace('DY got it', 'DY got each')}`));
  }

  const cartAt = [...moments.map((m) => ({ t: m.t, ctx: m.ctx })), ...views.map((x) => ({ t: x.e.t, ctx: x.ctx }))]
    .filter((x): x is { t: number; ctx: Ctx } => x.ctx?.type === 'CART')
    .sort((a, b) => a.t - b.t)
    .at(-1);
  if (cartAt) {
    const CART = "Cart context matches the cart in DY's cart events";
    const skus = ctxData(cartAt.ctx);
    // Events sent with the cart context, or just before it, count; later ones change the cart again.
    const upTo = cartAt.t + PAIR_MS;
    const syncs = events.filter((x) => x.ev.dyType === 'sync-cart-v1');
    const sync = syncs.filter((x) => x.e.t <= upTo).at(-1) ?? syncs[0];
    const synced = sync ? cartSkus(sync.ev.props?.cart) : null;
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
      if (Array.isArray(ev.props?.cart) && (ev.dyType === 'add-to-cart-v1' || ev.dyType === 'sync-cart-v1' || ev.dyType === 'remove-from-cart-v1')) {
        inCart.clear();
        listedBy.clear();
        listing = { name: ev.name || 'event', t: e.t };
        addsSince = 0;
        for (const sku of cartSkus(ev.props!.cart)) {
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
    const later = laterCart(log, upTo);
    const before = later ? later.skus.filter((s) => !later.touched.has(s) && !skus.includes(s)) : [];
    const was = (n: number) => (n === 1 ? 'was' : 'were');
    const missingText = [
      missingAdded.length ? `${list(missingAdded)} ${was(missingAdded.length)} added in this visit` : '',
      missingListed.length ? `the ${listedBy.get(missingListed[0])!.name} ${formatGap(cartAt.t - listedBy.get(missingListed[0])!.t)} before listed ${list(missingListed)} in the cart` : '',
    ].filter(Boolean).join(', and ');
    out.push(
      offSync.length
        ? check('context.cart', CART, 'differs', `The cart context lists ${skus.length ? list(skus) : 'nothing'}, but Sync Cart lists ${synced!.length ? list(synced!) : 'nothing'}.`, FIX_CART)
        : missing.length
          ? check('context.cart', CART, 'differs', `${missingText[0].toUpperCase()}${missingText.slice(1)}, but the cart context lists ${skus.length ? list(skus) : 'nothing'}, and no Remove from Cart was seen.`, FIX_CART)
          : before.length
            ? check('context.cart', CART, 'differs', `The cart context lists ${skus.length ? list(skus) : 'nothing'}, but the ${later!.name} ${formatGap(later!.t - cartAt.t)} later listed ${list(before)} in the cart, and no Add to Cart for ${before.length === 1 ? 'it' : 'them'} came in between, so ${before.length === 1 ? 'it was' : 'they were'} in the cart here already.`, FIX_CART)
          : !synced && !adds && !listing
            ? check('context.cart', CART, 'unknown', 'No Sync Cart or Add to Cart to compare with yet.')
            : check('context.cart', CART, 'ok', `${skus.length} SKU${skus.length === 1 ? '' : 's'}, the same as ${[
              synced ? 'Sync Cart' : '',
              // The cart an earlier event listed, unless that was the Sync Cart just named.
              listing && !(sync && listing.t === sync.e.t && !addsSince)
                ? `the cart listed by the ${listing.name} ${listing.t <= cartAt.t ? `${formatGap(cartAt.t - listing.t)} before` : `${formatGap(listing.t - cartAt.t)} after`}${addsSince ? `, with the ${addsSince === 1 ? 'add' : `${addsSince} adds`} since` : ''}`
                : !listing && adds ? 'the SKUs added in this visit' : '',
            ].filter(Boolean).join(' and ')}.`),
    );
  }

  // Single-page sites: a new route needs a new context, or DY keeps the last page's.
  const routes = notesOf(group.entries, 'url-change');
  let lastPath = group.page ? pathOf(group.page.url) : null;
  const moves: Array<{ t: number; path: string }> = [];
  for (const n of routes) {
    const path = pathOf(String(dataOf(n.data).url ?? n.url));
    if (path !== lastPath) moves.push({ t: n.t, path });
    lastPath = path;
  }
  if (moves.length) {
    const SPA = 'Changes with the URL';
    const { rel } = clockOf(group);
    const end = group.entries.reduce((m, e) => Math.max(m, e.t), -Infinity);
    let inTime = 0;
    const late: Array<{ t: number; path: string; lag: number | null; to: Ctx | null }> = [];
    for (const [i, m] of moves.entries()) {
      if (moments.some((x) => x.t >= m.t - 50 && x.t <= m.t + ROUTE_MS)) {
        inTime++;
        continue;
      }
      // The page moved on (another URL, a new page load) or the log ends before the context could change.
      const stop = Math.min(moves[i + 1]?.t ?? Infinity, end);
      if (stop < m.t + ROUTE_MS) continue;
      const later = moments.find((x) => x.t > m.t + ROUTE_MS && x.t <= stop + 50) ?? null;
      late.push({ t: m.t, path: m.path, lag: later ? later.t - m.t : null, to: later?.ctx ?? null });
    }
    if (late.length) {
      const [first] = late;
      const kept = ctxText(ctxAt(moments, first.t));
      const what = first.lag === null || !first.to
        ? `but the context stayed ${kept}`
        : `but the context changed only ${formatGap(first.lag)} later, to ${ctxText(first.to)}: until then DY kept ${kept}`;
      const longest = Math.max(...late.map((x) => x.lag ?? 0));
      const more = late.length > 1 ? ` (${late.length} times${late.every((x) => x.lag !== null) ? `, the longest ${formatGap(longest)}` : ''})` : '';
      out.push(check('context.route', SPA, 'differs', `The URL changed to ${first.path} at ${formatOffset(rel(first.t))}, ${what}${more}.`, FIX_SPA));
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

/**
 * The Context page's report for the page load shown, or for the load whose page request started
 * at `at` (the QA journey judges each load it passed through).
 */
export function contextReport(log: LogEntry[], at?: number): ContextReport {
  const groups = groupByPage(log);
  const group = at === undefined ? currentLoad(groups) : groups.find((g) => g.page?.t === at) ?? null;
  const moments = group ? ctxMoments(group) : [];
  const pageSet = moments.filter((m) => m.source !== 'dy');
  const latest = pageSet.at(-1) ?? moments.at(-1) ?? null;
  // Without the watcher, DY's own page view still says what it was told.
  const fromDy = group ? pageViews(group).filter((x) => x.ctx).at(-1)?.ctx ?? null : null;
  const ctx = latest?.ctx ?? fromDy;
  const facts = group ? pageFactsOf(group) : { lang: null, breadcrumb: null };
  const { map, reachedFrom, categories } = categoryMap(groups.filter((g) => g.page && (isFullLoad(g) || pageViews(g).length)), ctx);
  // The current context's format, and any other context on this load that breaks it.
  const format = ctx ? formatChecks(ctx) : [];
  // Values the page replaced before DY's script read the context never reached DY: leave them out.
  const unseen = unseenByDy(moments, group ? readAt(group) : null);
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
  return {
    url: group?.page?.url ?? null,
    watched: moments.length > 0,
    ctx,
    by: latest?.by ?? null,
    moments,
    timeline: group ? timelineOf(group, moments) : [],
    timing: group ? timingChecks(group, moments) : [],
    format,
    signals: group ? signalChecks(log, groups, group, moments) : [],
    reachedFrom,
    map,
    categories,
    reference: { breadcrumb: facts.breadcrumb, lang: facts.lang, lng: typeof ctx?.lng === 'string' ? ctx.lng : null },
    history: historyOf(groups),
  };
}

