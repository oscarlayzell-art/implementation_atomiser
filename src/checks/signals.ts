// What DY itself received: the page context each uia page view carried, and the event each dpx
// request carried, decoded once for the Context and Events pages. Also the context as the page
// set it, from the watcher's notes. Checks compare DY's signals with each other, never with
// guesses from the page.

import type { DyRequestEntry, LogEntry, NoteEntry, PageGroup } from '../shared/log.ts';
import { callerLabel } from '../shared/text.ts';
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
    const looked = Number(dataOf(n.data).since);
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

/** The uia page views of a load, with the context each carried. */
export function pageViews(group: PageGroup): Array<{ e: DyRequestEntry; at: number; ctx: Ctx | null }> {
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
