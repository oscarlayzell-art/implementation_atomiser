import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LogEntry } from '../src/shared/log.ts';
import {
  endText,
  mergeVisitLog,
  overCap,
  putVisit,
  qaFor,
  segmentsOf,
  visitMeta,
  type SiteVisits,
  type VisitMeta,
} from '../src/shared/visits.ts';
import { cookie, note, page, req, SITE, T0 } from './fixtures.ts';

const OTHER = 'https://shop.other-site.co.uk';
const DYN = 'https://cdn-eu.dynamicyield.com/api/9876543/api_dynamic.js';

function meta(id: string, since: number, endedBy?: VisitMeta['endedBy'], site = 'example.com'): VisitMeta {
  return { id, site, tabId: 1, incognito: false, since, until: since + 1000, pages: 1, dyRequests: 0, entries: 1, version: '0.7.1', start: id, ...(endedBy ? { endedBy } : {}) };
}

test('a tab’s log splits into visits where it moves to another site, not on a prefetch', () => {
  const log: LogEntry[] = [
    { k: 'cookie-change', t: T0 - 5, cookie: cookie('_dyid', '1'), removed: false, cause: 'explicit' },
    page(T0, `${SITE}/`),
    req(T0 + 100, DYN),
    page(T0 + 1000, `${SITE}/p/1`),
    { ...page(T0 + 1500, `${OTHER}/`), speculative: 'prefetch' },
    page(T0 + 2000, `https://example.com/basket`),
    page(T0 + 3000, `${OTHER}/`),
    note(T0 + 3100, 'load', {}, `${OTHER}/`),
    page(T0 + 4000, `${SITE}/`),
  ];
  const segs = segmentsOf(log);
  assert.deepEqual(
    segs.map((s) => [s.site, s.entries.length, s.since]),
    [
      ['example.com', 6, T0],
      ['other-site.co.uk', 2, T0 + 3000],
      ['example.com', 1, T0 + 4000],
    ],
  );
  // What came before the first page load goes with it.
  assert.equal(segs[0].entries[0].k, 'cookie-change');
  assert.equal(segs[0].start, (log[1] as { id: string }).id);
});

test('no page load, no visit', () => {
  assert.deepEqual(segmentsOf([note(T0, 'start', {})]), []);
});

test('a long visit keeps its start once the tab’s own log has moved past it', () => {
  const all: LogEntry[] = [page(T0), ...Array.from({ length: 9 }, (_, i) => req(T0 + 10 + i, DYN))];
  const saved = all.slice(0, 6);
  // The tab now holds only its newest 5 entries, the last with a later status.
  const tab = all.slice(5).map((e, i, a) => (i === a.length - 1 ? { ...e, status: 200 } : e)) as LogEntry[];
  const merged = mergeVisitLog(saved, tab);
  assert.equal(merged.length, 10);
  assert.deepEqual(merged.slice(0, 5), all.slice(0, 5));
  assert.equal((merged[9] as { status?: number }).status, 200);
});

test('while the tab still holds the whole visit, its log replaces the saved copy', () => {
  const all: LogEntry[] = [page(T0), req(T0 + 10, DYN), req(T0 + 20, DYN)];
  assert.deepEqual(mergeVisitLog(all.slice(0, 2), all), all);
  assert.deepEqual(mergeVisitLog([], all), all);
});

test('a gap between saves keeps both parts, and the cap keeps the newest', () => {
  const a: LogEntry[] = [page(T0), req(T0 + 10, DYN)];
  const b: LogEntry[] = [req(T0 + 50, DYN), req(T0 + 60, DYN)];
  assert.equal(mergeVisitLog(a, b).length, 4);
  assert.deepEqual(mergeVisitLog(a, b, 3), [a[1], ...b]);
});

test('the index entry counts page loads and DY requests, and keeps the first time and the ID', () => {
  const log: LogEntry[] = [page(T0), req(T0 + 10, DYN), { ...page(T0 + 20), speculative: 'prefetch' }, page(T0 + 900, `${SITE}/p/2`)];
  const [seg] = segmentsOf(log);
  const m = visitMeta(seg, log, { tabId: 7, incognito: true, version: '0.7.1' });
  assert.equal(m.id, `7-${T0}`);
  assert.equal(m.pages, 2);
  assert.equal(m.dyRequests, 1);
  assert.equal(m.until, T0 + 900);
  assert.equal(m.incognito, true);
  assert.equal(m.endedBy, undefined);
  const again = visitMeta(seg, log, { id: 'kept', since: T0 - 60_000, tabId: 7, incognito: true, version: '0.7.1', endedBy: 'tab-closed', qa: { since: T0, skipped: [] } });
  assert.equal(again.id, 'kept');
  assert.equal(again.since, T0 - 60_000);
  assert.equal(again.endedBy, 'tab-closed');
  assert.deepEqual(again.qa, { since: T0, skipped: [] });
});

test('a QA run goes with the visit it ran in', () => {
  const segs = segmentsOf([page(T0), page(T0 + 5000, `${OTHER}/`)]);
  assert.deepEqual(qaFor({ since: T0 + 100, skipped: [] }, segs[1]), { since: T0 + 100, skipped: [] });
  assert.equal(qaFor({ since: T0 + 6000, skipped: [] }, segs[1]), undefined);
  assert.equal(qaFor(null, undefined), undefined);
});

test('ten visits per site: the oldest ended one goes, an open one never does', () => {
  let index: SiteVisits | null = null;
  // The oldest is still open in a tab.
  index = putVisit(index, meta('open', T0)).index;
  for (let i = 1; i <= 9; i++) index = putVisit(index, meta(`v${i}`, T0 + i * 1000, 'tab-closed')).index;
  assert.equal(index.visits.length, 10);
  const { index: next, dropped } = putVisit(index, meta('v10', T0 + 10_000, 'tab-closed'));
  assert.deepEqual(dropped, ['v1']);
  assert.equal(next.visits.length, 10);
  assert.equal(next.visits[0].id, 'v10');
  assert.ok(next.visits.some((v) => v.id === 'open'));
  // Writing a visit again replaces it.
  const same = putVisit(next, { ...meta('v10', T0 + 10_000, 'tab-closed'), pages: 4 });
  assert.equal(same.index.visits.length, 10);
  assert.equal(same.index.visits[0].pages, 4);
  assert.deepEqual(same.dropped, []);
});

test('past the overall cap, the visits that ended longest ago go first', () => {
  const a: SiteVisits = { site: 'a.com', visits: [meta('a1', T0, 'tab-closed', 'a.com'), meta('a2', T0 + 5000, undefined, 'a.com')] };
  const b: SiteVisits = { site: 'b.com', visits: [meta('b1', T0 + 1000, 'left-site', 'b.com')] };
  assert.deepEqual(overCap([a, b], 3), []);
  assert.deepEqual(
    overCap([a, b], 1).map((v) => v.id),
    ['a1', 'b1'],
  );
});

test('how a visit ended, in words', () => {
  assert.equal(endText(meta('x', T0, 'tab-closed'), false), 'Tab closed');
  assert.equal(endText(meta('x', T0, 'new-visitor'), false), 'Ended with New visitor');
  assert.equal(endText(meta('x', T0), false), 'Still open in another tab');
  assert.equal(endText(meta('x', T0), true), 'This tab, now');
});
