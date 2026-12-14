// The top of the Context page: how the context is set across the site, and the latest known status
// of each page type. It reads only pages that have settled (see settleAt in context.ts), so it
// changes once per page load, never while one loads.

import { groupByPage, type LogEntry } from '../shared/log.ts';
import { formatGap } from '../shared/text.ts';
import { contextPages, settleAt, type ContextPage } from './context.ts';
import { currentLoad } from './setup.ts';
import type { CheckStatus } from './types.ts';

/** Always shown, as tiles; any other type gets a slim row once seen. */
export const MAIN_TYPES = ['HOMEPAGE', 'CATEGORY', 'PRODUCT', 'CART'] as const;

export interface TypeTile {
  /** A page type as the page sent it, or null for pages with no context. */
  type: string | null;
  /** The latest settled page of this type. */
  latest: ContextPage | null;
  /** Settled pages of this type, and how many of them differed. */
  count: number;
  differed: number;
  /** The page shown, while it still loads and no earlier page of its type has settled. */
  checking: ContextPage | null;
}

export interface SiteFact {
  label: string;
  status: CheckStatus;
  text: string;
}

export interface SiteIssue {
  status: CheckStatus;
  /** The page type it is about, shown in code style; null for one about several pages. */
  type: string | null;
  text: string;
}

export interface ContextSummary {
  /** differs when any type's latest page differs; none before any page settled. */
  status: CheckStatus | 'none';
  headline: string;
  issues: SiteIssue[];
  facts: SiteFact[];
  /** Settled pages read, and what to call them: page loads, or pages on a single-page site. */
  count: number;
  noun: string;
  tiles: TypeTile[];
  /** OTHER, POST and any other type, then pages with no context: only once seen. */
  more: TypeTile[];
  /** Every settled page, oldest first: a tile opens one of them. */
  pages: ContextPage[];
  /** The page shown: the last page of the current load. */
  current: ContextPage | null;
  /** Whether the current page has settled. */
  settled: boolean;
  /** When the current load settles, on the browser's clock. */
  settleAt: number;
}

const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** Who set the context, without the line: "gtm.js from sgtm.example.com". */
function setterOf(by: string | null): string | null {
  return by ? by.replace(/^by /, '').replace(/ \(line \d+\)$/, '') : null;
}

/**
 * The summary as of `now` (the browser's clock). Opened files pass Infinity: every page has settled.
 * A page with no context counts only where DY's scripts ran: elsewhere it isn't a DY page.
 */
export function contextSummary(log: LogEntry[], now = Infinity): ContextSummary {
  const groups = groupByPage(log);
  const load = currentLoad(groups);
  const until = settleAt(load);
  const settled = now >= until;
  const all = contextPages(log).filter((p) => p.ctx || p.dyRan);
  const isCurrent = (p: ContextPage) => !!load?.page && p.load === load.page.t;
  const current = all.filter(isCurrent).at(-1) ?? null;
  // Pages of the current load before its last one are over: a single-page site moved on from them.
  const done = all.filter((p) => settled || p !== current);

  const typeOf = (p: ContextPage) => p.ctx?.type ?? null;
  const tileOf = (type: string | null): TypeTile => {
    const mine = done.filter((p) => typeOf(p) === type);
    const latest = mine.at(-1) ?? null;
    return {
      type,
      latest,
      count: mine.length,
      differed: mine.filter((p) => p.status === 'differs').length,
      checking: !latest && current && !settled && typeOf(current) === type ? current : null,
    };
  };
  const tiles = MAIN_TYPES.map(tileOf);
  const others = [...new Set(all.map(typeOf))].filter((t): t is string => t !== null && !(MAIN_TYPES as readonly string[]).includes(t));
  const more = [...others, ...(all.some((p) => !p.ctx) ? [null] : [])].map(tileOf).filter((t) => t.latest || t.checking);

  // The headline counts the main types; issues name every type whose latest page differs.
  const seen = tiles.filter((t) => t.latest);
  const good = seen.filter((t) => t.latest!.status === 'ok').length;
  const issues: SiteIssue[] = [];
  for (const t of [...tiles, ...more]) {
    if (!t.latest || t.type === null) continue;
    if (t.latest.status === 'differs') issues.push({ status: 'differs', type: t.type, text: t.latest.line });
    else if (t.latest.status === 'unknown') issues.push({ status: 'unknown', type: t.type, text: t.latest.line });
  }
  const bare = done.filter((p) => !p.ctx);
  if (bare.length) {
    const paths = [...new Set(bare.map((p) => pathOf(p.url)))];
    issues.push({ status: 'differs', type: null, text: `${plural(bare.length, 'page load')} had no context, where DY's scripts ran: ${list(paths.slice(0, 3))}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}` });
  }
  const headline = !done.length
    ? 'Waiting for the first page to settle'
    : !seen.length
      ? 'No main page type seen yet'
      : good === seen.length
        ? `Set well on ${seen.length === 1 ? 'the one page type' : `all ${seen.length} page types`}${seen.length < MAIN_TYPES.length ? ' so far' : ''}`
        : good
          ? `Set well on ${good} of ${seen.length} page types`
          : seen.length === 1
            ? `Not set well on ${seen[0].type}`
            : `Not set well on any of the ${seen.length} page types`;

  const firsts = done.filter((p) => p.index === 0 && p.ctx);
  const facts: SiteFact[] = [];
  // Who set it, on how many page loads.
  const setters = new Map<string, number>();
  for (const p of firsts) {
    const s = setterOf(p.by);
    if (s) setters.set(s, (setters.get(s) ?? 0) + 1);
  }
  const ranked = [...setters].sort((a, b) => b[1] - a[1]);
  if (ranked.length) {
    const [top, n] = ranked[0];
    facts.push({
      label: 'Set by',
      status: 'ok',
      text: n === firsts.length ? `${top}, on every page load` : `${top}, on ${n} of ${firsts.length} page loads${ranked[1] ? `; ${ranked[1][0]} on ${ranked[1][1]}` : ''}`,
    });
  }
  // When, against DY's script.
  const before = firsts.map((p) => p.checks.find((c) => c.id === 'context.before')).filter((c) => !!c);
  if (before.length) {
    const late = before.filter((c) => c.status === 'differs').length;
    const known = before.filter((c) => c.status !== 'unknown').length;
    const ahead = firsts.map((p) => p.ahead).filter((x): x is number => x !== null);
    const file = firsts.find((p) => p.file)?.file ?? "DY's script";
    const [lo, hi] = [Math.min(...ahead), Math.max(...ahead)];
    const range = !ahead.length ? '' : `, ${lo === hi ? formatGap(lo) : hi < 1000 ? `${lo} to ${hi} ms` : `${formatGap(lo)} to ${formatGap(hi)}`} ahead`;
    facts.push(
      late
        ? { label: 'Timing', status: 'differs', text: `Not before ${file} on ${late} of ${before.length} page loads` }
        : !known
          ? { label: 'Timing', status: 'unknown', text: `Not known on ${plural(before.length, 'page load')}` }
          : { label: 'Timing', status: 'ok', text: `Before ${file} ${known === before.length ? (known === 1 ? 'on the one page load' : 'every time') : `on ${known} of ${before.length} page loads`}${range}` },
    );
  }
  // Fallback: DY sets OTHER itself when a page gives it no context (or empties it).
  const own = done.flatMap((p) => p.checks.filter((c) => c.id === 'context.own'));
  if (own.length) {
    const used = own.filter((c) => c.status === 'differs').length;
    facts.push(used
      ? { label: 'Fallback', status: 'differs', text: `DY set OTHER itself on ${plural(used, 'page')} that gave it no context` }
      : own.every((c) => c.status === 'unknown')
        ? { label: 'Fallback', status: 'unknown', text: 'Not known whether DY set OTHER itself' }
        : { label: 'Fallback', status: 'ok', text: 'DY never set OTHER itself: every page gave it a context' });
  }
  // Steady: no switch while a page loads, no burst of changes.
  const steady = done.flatMap((p) => p.checks.filter((c) => c.id === 'context.steady'));
  if (steady.length) {
    const moved = steady.filter((c) => c.status === 'differs').length;
    facts.push(moved
      ? { label: 'Steady', status: 'differs', text: `Switched or changed in a burst on ${plural(moved, 'page load')}` }
      : steady.every((c) => c.status === 'unknown')
        ? { label: 'Steady', status: 'unknown', text: 'Not known' }
        : { label: 'Steady', status: 'ok', text: 'No switches or bursts while pages loaded' });
  }
  // Single-page sites: did the context follow the URL.
  const routes = done.flatMap((p) => p.checks.filter((c) => c.id === 'context.route'));
  if (routes.length) {
    const late = routes.filter((c) => c.status === 'differs').length;
    facts.push(late
      ? { label: 'URL changes', status: 'differs', text: `The context didn't follow ${late} of ${routes.length}` }
      : { label: 'URL changes', status: 'ok', text: `The context followed ${routes.length === 1 ? 'the one' : `all ${routes.length}`}` });
  }

  // Language: any lng works if it matches the product feed, so this is a note, never a verdict.
  // A change between pages is worth a look (a second feed, or a page sending the wrong one).
  const withCtx = done.filter((p) => p.ctx);
  const lngs = withCtx.map((p) => p.ctx?.lng).filter((x): x is string => typeof x === 'string' && !!x.trim());
  if (lngs.length) {
    const counts = new Map<string, number>();
    for (const l of lngs) counts.set(l, (counts.get(l) ?? 0) + 1);
    const ranked = [...counts].sort((a, b) => b[1] - a[1]);
    facts.push(ranked.length > 1
      ? { label: 'Language', status: 'unknown', text: `lng changed between pages: ${ranked.slice(0, 4).map(([l, n]) => `${l} on ${plural(n, 'page')}`).join(', ')}${ranked.length > 4 ? ` and ${ranked.length - 4} more` : ''}. Check each matches its product feed` }
      : { label: 'Language', status: 'na', text: `lng ${ranked[0][0]} on ${lngs.length === withCtx.length ? (lngs.length === 1 ? 'the one page' : 'every page') : `${lngs.length} of ${withCtx.length} pages`}` });
  }

  return {
    status: !done.length ? 'none' : issues.some((i) => i.status === 'differs') ? 'differs' : good === seen.length && seen.length ? 'ok' : 'unknown',
    headline,
    issues,
    facts,
    count: done.length,
    noun: done.some((p) => p.index > 0) ? (done.length === 1 ? 'page' : 'pages') : done.length === 1 ? 'page load' : 'page loads',
    tiles,
    more,
    pages: done,
    current,
    settled,
    settleAt: until,
  };
}
