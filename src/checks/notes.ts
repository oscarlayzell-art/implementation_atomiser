// The note a finding's Copy button puts on the clipboard, for the customer's developers: what the
// tool saw, what DY expects, and the evidence (the request's time and URL, and the page load).
// URLs lose their query, which can hold the visitor's IDs. Pure, so it's tested in Node.

import type { CheckStatus } from './types.ts';

export interface Evidence {
  t: number;
  url: string;
  /** What the request or moment was, such as "Add to Cart (dpx)". */
  what?: string;
}

export interface NoteContext {
  sectionId: string | null;
  version: string;
  /** The page load the finding is about. */
  page: { url: string; t: number } | null;
  /** The request or moment that shows it, when one does. */
  evidence?: Evidence | null;
  /** The file it was read from, when it wasn't watched: "checkout.har, a HAR saved by Chrome". */
  source?: string | null;
}

export interface NoteFinding {
  label: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
}

export function noQuery(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url.split(/[?#]/)[0];
  }
}

const two = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 14:02:07, in the TAM's time zone. */
export function timeOf(t: number): string {
  const d = new Date(t);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** 11 Dec 2026, 14:02:07 */
export function stampOf(t: number): string {
  const d = new Date(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${timeOf(t)}`;
}

const sentence = (s: string): string => {
  const t = s.trim();
  return !t || /[.!?…”)]$/.test(t) ? t : `${t}.`;
};

/** The note for one finding. */
export function noteText(f: NoteFinding, ctx: NoteContext): string {
  const lines = [`Dynamic Yield check: ${f.label}`];
  lines.push(`What we saw${f.status === 'unknown' ? ' (not confirmed yet)' : ''}: ${sentence(f.detail)}`);
  lines.push(`What DY expects: ${sentence(f.fix ?? f.label)}`);
  const ev = ctx.evidence;
  if (ev) lines.push(`Evidence: ${ev.what ? `${ev.what}, ` : ''}${stampOf(ev.t)}, ${noQuery(ev.url)}`);
  if (ctx.page && (!ev || noQuery(ev.url) !== noQuery(ctx.page.url))) lines.push(`Page: ${noQuery(ctx.page.url)}, loaded ${stampOf(ctx.page.t)}`);
  if (ctx.source) lines.push(`Read from: ${ctx.source}`);
  lines.push(`${ctx.sectionId ? `DY section ${ctx.sectionId} · ` : ''}Implementation Atomiser ${ctx.version}`);
  return lines.join('\n');
}
