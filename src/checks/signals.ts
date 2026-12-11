// What DY itself received: the page context each uia page view carried, and the event each dpx
// request carried, decoded once for the Context and Events pages. Also the context as the page
// set it, from the watcher's notes. Checks compare DY's signals with each other, never with
// guesses from the page.

import { fromPageClock, samePath, sentFromUrl, type DyRequestEntry, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import { callerLabel, formatGap } from '../shared/text.ts';
import { clockOf, setByPage } from './setup.ts';
import { dataOf } from './types.ts';

/** DY's page types. POST is for media sections only. */
export const PAGE_TYPES = ['HOMEPAGE', 'CATEGORY', 'PRODUCT', 'CART', 'OTHER', 'POST'] as const;

export interface Ctx {
  type: string | null;
  data: unknown;
  lng: unknown;
  /** The object as sent. */
  raw: Record<string, unknown>;
}

/** A JSON string decoded, or the value as it is. */
export function parsed(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const text = v.trim();
  if (!/^[[{]/.test(text)) return v;
  try {
    return JSON.parse(text);
  } catch {
    return v;
  }
}

export function ctxOf(value: unknown): Ctx | null {
  const v = parsed(value);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  return { type: typeof o.type === 'string' ? o.type : null, data: o.data, lng: o.lng, raw: o };
}

/** The data as a list of strings, when it is one. */
export function ctxData(c: Ctx | null): string[] {
  return Array.isArray(c?.data) ? (c!.data as unknown[]).map((x) => String(x)) : [];
}

/** "PRODUCT · SKU-123", "CATEGORY · Men › Jackets", "HOMEPAGE". */
export function ctxText(c: Ctx | null): string {
  if (!c) return 'none';
  const data = ctxData(c);
  const joiner = c.type === 'CATEGORY' ? ' › ' : ', ';
  return `${c.type ?? '?'}${data.length ? ` · ${data.join(joiner)}` : ''}`;
}

/** A context in a few words: a cart as its count of SKUs. */
export function ctxShort(c: Ctx | null): string {
  if (c?.type !== 'CART') return ctxText(c);
  const n = ctxData(c).length;
  return `CART · ${n} SKU${n === 1 ? '' : 's'}`;
}

export function sameCtx(a: Ctx | null, b: Ctx | null): boolean {
  if (!a || !b) return a === b;
  return a.type === b.type && JSON.stringify(a.data ?? null) === JSON.stringify(b.data ?? null) && JSON.stringify(a.lng ?? null) === JSON.stringify(b.lng ?? null);
}

export const isUia = (e: LogEntry): e is DyRequestEntry => e.k === 'dy' && e.kind === 'pageview' && e.method !== 'OPTIONS';
export const isDpx = (e: LogEntry): e is DyRequestEntry => e.k === 'dy' && e.kind === 'event' && e.method !== 'OPTIONS';

/** The context a uia page view carried. */
export function uiaCtx(e: DyRequestEntry): Ctx | null {
  return ctxOf(dataOf(e.body?.value).ctx ?? dataOf(e.params).ctx);
}

export interface DyEvent {
  name: string;
  /** The standard event it claims to be, such as add-to-cart-v1; null for a custom event. */
  dyType: string | null;
  props: Record<string, unknown> | null;
  /** The page it was sent from, as DY's script wrote it in the body. */
  url: string | null;
}

/** The event a dpx request carried: DY's script sends props as a JSON string. */
export function dpxEvent(e: DyRequestEntry): DyEvent {
  const v = dataOf(e.body?.value);
  const params = dataOf(e.params);
  const p = parsed(v.props ?? v.properties ?? params.props);
  const props = p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
  const name = typeof v.name === 'string' ? v.name : typeof params.name === 'string' ? params.name : 'Event';
  return {
    name,
    dyType: typeof props?.dyType === 'string' ? props.dyType : null,
    props,
    url: typeof v.url === 'string' ? v.url : null,
  };
}

/** One value of DY.recommendationContext on a page load. */
export interface CtxMoment {
  t: number;
  /** Milliseconds from the load's start. */
  at: number;
  ctx: Ctx;
  /** page: the page's own code. dy: DY's script (such as an OTHER it chose). seen: found changed, who unseen. */
  source: 'page' | 'dy' | 'seen';
  by: string | null;
  /** For a change found by looking: the last look before it, in ms from the load's start. */
  since: number | null;
}

/** Each value the context took on a load, in order, each new value once. */
export function ctxMoments(group: PageGroup): CtxMoment[] {
  const { rel } = clockOf(group);
  const notes = group.entries
    .filter((e): e is NoteEntry => e.k === 'note' && (e.kind === 'context' || e.kind === 'context-changed'))
    .sort((a, b) => a.t - b.t);
  const out: CtxMoment[] = [];
  for (const n of notes) {
    const ctx = ctxOf(dataOf(n.data).value);
    if (!ctx) continue;
    if (out.length && sameCtx(out.at(-1)!.ctx, ctx)) continue;
    const callers = dataOf(n.data).by;
    const first = Array.isArray(callers) && callers.length ? String(callers[0]) : null;
    const source = n.kind === 'context-changed' && !first ? 'seen' : setByPage(n) ? 'page' : 'dy';
    const looked = fromPageClock(n, Number(dataOf(n.data).since));
    // Watchers before 0.1.1 didn't note the last look: the previous value is the bound then.
    const prev = out.at(-1);
    const since = source !== 'seen' ? null : Number.isFinite(looked) ? rel(Math.max(looked, prev?.t ?? looked)) : prev ? prev.at : null;
    out.push({ t: n.t, at: rel(n.t), ctx, source, by: first ? callerLabel(first, n.url) : null, since });
  }
  // A change found by looking happened before DY's first page view with the new context, if one
  // was sent between the last look and the find: date it from that page view.
  const views = group.entries.filter(isUia).sort((a, b) => a.t - b.t);
  for (const m of out) {
    if (m.source !== 'seen' || m.since === null) continue;
    const first = views.find((e) => rel(e.t) >= m.since! && e.t <= m.t && sameCtx(uiaCtx(e), m.ctx));
    if (first) {
      m.t = first.t;
      m.at = rel(first.t);
    }
  }
  return out;
}

/**
 * The product context in force when an event fired on a load: the latest PRODUCT context the page
 * set by then, else the latest one DY received. A switch to CART as the item is added doesn't hide it.
 */
export function productCtxAt(moments: CtxMoment[], views: PageView[], t: number): Ctx | null {
  const set = moments.filter((m) => m.t <= t && m.ctx.type === 'PRODUCT').at(-1)?.ctx;
  return set ?? views.filter((v) => v.e.t <= t && v.ctx?.type === 'PRODUCT').at(-1)?.ctx ?? null;
}

export type PageView = { e: DyRequestEntry; at: number; ctx: Ctx | null };

/** Every page view in the log, in the order DY got them, with the page load each belongs to. */
export type TabViews = Array<PageView & { group: number }>;

export function tabViews(groups: PageGroup[]): TabViews {
  return groups.flatMap((g, group) => pageViews(g).map((v) => ({ ...v, group }))).sort((a, b) => a.e.t - b.e.t);
}

export const ORDER = 'Reached DY before the next page context';
export const FIX_ORDER = 'Send the event on the page where it happened, before the page sets its next context';

export interface EventOrder {
  status: 'ok' | 'differs' | 'unknown';
  detail: string;
  /** For an event DY got in time: how long before the next page view. */
  spare: number | null;
}

/**
 * Which page context DY had last received when an event was sent. DY credits an event to the
 * campaigns of that context, so an event that reaches DY after the next one (the next page's, or a
 * switch in place such as to CART as an item is added) credits the wrong campaigns. Page views and
 * events are both timed by the browser as they leave, so the order is the order DY was sent them.
 */
/** How long before an event the visitor's click that sent it can come. */
const ACT_WINDOW_MS = 10_000;

/** The visitor's last click on this page before an event, when it came soon enough to have sent it. */
function clickBefore(group: PageGroup, t: number): NoteEntry | null {
  return group.entries.filter((n): n is NoteEntry => n.k === 'note' && n.kind === 'user-click' && n.t <= t && t - n.t <= ACT_WINDOW_MS).at(-1) ?? null;
}

export function eventOrder(views: TabViews, groups: PageGroup[], group: PageGroup, e: DyRequestEntry, what: string): EventOrder {
  const gi = groups.indexOf(group);
  const before = views.filter((v) => v.e.t <= e.t);
  const last = before.at(-1);
  const next = views.find((v) => v.e.t > e.t) ?? null;
  if (!last) return { status: 'unknown', detail: `No page view before this ${what} in the log, so which context DY credited it to is unknown.`, spare: null };
  const ago = formatGap(e.t - last.e.t);
  if (last.group > gi) {
    return { status: 'differs', detail: `DY got the next page's context, ${ctxShort(last.ctx)}, ${ago} before this ${what}, so DY credits it to that page's campaigns.`, spare: null };
  }
  const own = before.filter((v) => v.group === gi);
  if (!own.length) {
    return { status: 'differs', detail: `This page's own page view hadn't reached DY yet: the latest context DY had was ${ctxShort(last.ctx)}, from the page before, so DY credits it to that page's campaigns.`, spare: null };
  }
  // The context the visitor acted in: the latest page view before their click, when a click sent
  // the event (a variant picked before adding is that variant's context). Else the page the event
  // came from: its first page view, on a site that changes its URL in place too.
  const click = clickBefore(group, e.t);
  const atClick = click ? own.filter((v) => v.e.t <= click.t).at(-1) : undefined;
  const url = sentFromUrl(e);
  const home = atClick ?? (url ? own.find((v) => { const u = sentFromUrl(v.e); return !!u && samePath(u, url); }) : undefined) ?? own[0];
  if (!sameCtx(last.ctx, home.ctx)) {
    return { status: 'differs', detail: `DY got a new page context, ${ctxShort(last.ctx)}, ${ago} before this ${what}${atClick ? ' and after the click that sent it' : ''}, so DY credits it to that context's campaigns, not to ${ctxShort(home.ctx)}'s.`, spare: null };
  }
  const spare = next ? next.e.t - e.t : null;
  let detail = `DY got it while ${ctxShort(home.ctx)} was the latest page context${next ? `, ${formatGap(spare!)} before the next page view (${ctxShort(next.ctx)})` : ''}.`;
  // A near miss: the page itself had switched by then; only DY's page view for it came later.
  const switched = ctxMoments(group).filter((m) => m.t <= e.t).at(-1);
  if (switched && next && !sameCtx(switched.ctx, home.ctx) && sameCtx(switched.ctx, next.ctx)) {
    const ahead = e.t - switched.t;
    detail += ` The page itself switched to ${switched.ctx.type} ${ahead >= 10 ? `${formatGap(ahead)} before the event` : 'at about the same moment'}.`;
  }
  return { status: 'ok', detail, spare };
}

/**
 * Page views closer together than this, with no click of the visitor's between them, came from
 * one moment of the page, not from the visitor moving on: a burst. DY counts every one, so a page
 * that sets its context again (a placeholder such as OTHER, then the real one) counts several.
 */
export const BURST_MS = 2000;

export const FIX_BURST = 'Set the context once per page or route, with its final value: DY counts every change as a page view, a placeholder such as OTHER included';

/** Whether the visitor clicked on this load after one moment and up to another (browser times). */
export function clickedBetween(group: PageGroup, from: number, to: number): boolean {
  return group.entries.some((n) => n.k === 'note' && n.kind === 'user-click' && n.t > from && n.t <= to);
}

/** Runs of two or more items, each within BURST_MS of the one before with no click between. */
export function burstsOf<T>(group: PageGroup, items: T[], timeOf: (x: T) => number): T[][] {
  const out: T[][] = [];
  let run: T[] = [];
  for (const x of items) {
    const prev = run.at(-1);
    if (prev !== undefined && timeOf(x) - timeOf(prev) <= BURST_MS && !clickedBetween(group, timeOf(prev), timeOf(x))) run.push(x);
    else {
      if (run.length > 1) out.push(run);
      run = [x];
    }
  }
  if (run.length > 1) out.push(run);
  return out;
}

/** "HOMEPAGE, OTHER and HOMEPAGE". */
export function ctxList(list: Array<Ctx | null>): string {
  const names = list.map(ctxShort);
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** The uia page views of a load, with the context each carried. */
export function pageViews(group: PageGroup): PageView[] {
  const { rel } = clockOf(group);
  return group.entries.filter(isUia).sort((a, b) => a.t - b.t).map((e) => ({ e, at: rel(e.t), ctx: uiaCtx(e) }));
}

/** When the window's load event fired on this load, in ms from its start. */
export function loadedAt(group: PageGroup): number | null {
  const n = group.entries.find((e): e is NoteEntry => e.k === 'note' && e.kind === 'load');
  return n ? clockOf(group).rel(n.t) : null;
}

/** The page's own facts, for reference: <html lang> and the breadcrumb. */
export function pageFactsOf(group: PageGroup): { lang: string | null; breadcrumb: string[] | null } {
  const n = group.entries.find((e): e is NoteEntry => e.k === 'note' && e.kind === 'dom-ready');
  const page = dataOf(dataOf(n?.data).page);
  return {
    lang: typeof page.lang === 'string' && page.lang ? page.lang : null,
    breadcrumb: Array.isArray(page.breadcrumb) && page.breadcrumb.length ? page.breadcrumb.map(String) : null,
  };
}
