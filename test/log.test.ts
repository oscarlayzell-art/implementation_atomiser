import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendEntries, groupByPage, logKey, patchEntry, sentFromUrl, sinceStart, type DyRequestEntry, type LogEntry } from '../src/shared/log.ts';

const page = (t: number, id: string): LogEntry => ({ k: 'page', t, id, url: `https://shop.example.com/${id}`, sentDyCookies: [] });
const note = (t: number, kind: string): LogEntry => ({ k: 'note', t, url: 'https://shop.example.com/', kind, data: {} });

test('keeps the newest entries when the log is full', () => {
  const log = appendEntries([note(1, 'a'), note(2, 'b')], [note(3, 'c')], 2);
  assert.deepEqual(log.map((e) => e.t), [2, 3]);
  assert.equal(logKey(7), 'log:7');
});

test('merges later facts into the request they belong to', () => {
  const log: LogEntry[] = [
    page(1, 'p1'),
    { k: 'dy', t: 2, id: 'r1', url: 'https://async-px.dynamicyield.com/uia', method: 'GET', kind: 'pageview', host: 'async-px.dynamicyield.com', path: '/uia', region: 'US', type: 'xmlhttprequest', params: {}, body: null },
  ];
  assert.equal(patchEntry(log, 'r1', { status: 200, tEnd: 50 }), true);
  assert.equal(patchEntry(log, 'p1', { sentDyCookies: ['_dyid'] }), true);
  assert.equal(patchEntry(log, 'missing', { status: 500 }), false);
  const dy = log[1];
  assert.ok(dy.k === 'dy');
  assert.equal(dy.status, 200);
  const p = log[0];
  assert.ok(p.k === 'page');
  assert.deepEqual(p.sentDyCookies, ['_dyid']);
});

test('groups the log by page load, in time order', () => {
  const groups = groupByPage([note(15, 'late'), page(10, 'a'), note(5, 'early'), page(20, 'b'), note(25, 'x')]);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].page, null);
  assert.deepEqual(groups[0].entries.map((e) => e.t), [5]);
  assert.equal(groups[1].page?.t, 10);
  assert.deepEqual(groups[1].entries.map((e) => e.t), [15]);
  assert.equal(groups[2].page?.t, 20);
  assert.equal(sinceStart(note(25, 'x'), groups[2].page), '+5 ms');
  assert.equal(sinceStart(note(25, 'x'), null), '');
  assert.deepEqual(groupByPage([]), []);
});

test('keeps one page when the server redirects it, with the first URL', () => {
  const log: LogEntry[] = [page(1, 'p1')];
  patchEntry(log, 'p1', { url: 'https://shop.example.com/en/' });
  patchEntry(log, 'p1', { url: 'https://shop.example.com/en/home' });
  const p = log[0];
  assert.ok(p.k === 'page');
  assert.equal(p.url, 'https://shop.example.com/en/home');
  assert.equal(p.redirectedFrom, 'https://shop.example.com/p1');
  patchEntry(log, 'p1', { sentDyCookies: ['_dyid'] });
  assert.equal(p.redirectedFrom, 'https://shop.example.com/p1', 'other patches leave it alone');
});

function beacon(t: number, id: string, value: unknown): DyRequestEntry {
  return {
    k: 'dy', t, id, url: 'https://async-px-eu.dynamicyield.com/dpx', method: 'POST', kind: 'event', host: 'async-px-eu.dynamicyield.com',
    path: '/dpx', region: 'EU', type: 'ping', params: {}, body: { format: 'json', value, text: '', bytes: 0, truncated: false },
  };
}

test('puts beacons sent while leaving a page back on that page', () => {
  const plp = 'https://shop.example.com/p1';
  const pdp = 'https://shop.example.com/p2';
  assert.equal(sentFromUrl(beacon(1, 'x', { url: plp })), plp);
  assert.equal(sentFromUrl(beacon(1, 'x', { md: { rurl: pdp }, data: [] })), pdp);
  assert.equal(sentFromUrl(beacon(1, 'x', 'text')), null);
  const groups = groupByPage([
    page(1000, 'p1'),
    note(1100, 'start'),
    page(5000, 'p2'),
    beacon(5200, 'tile-click', { name: 'PLP tile click', url: `${plp}#grid` }),
    beacon(5900, 'pdp-view', { name: 'PDP View', url: pdp }),
    beacon(11000, 'late', { name: 'Late', url: plp }),
  ]);
  assert.deepEqual(groups[0].entries.map((e) => (e.k === 'dy' ? e.id : e.k)), ['note', 'tile-click']);
  assert.deepEqual(groups[1].entries.map((e) => (e.k === 'dy' ? e.id : e.k)), ['pdp-view', 'late'], 'own page and too late stay');
});

test('finds the page a beacon left past a replaced page request, and after a sort or filter changed its query', () => {
  const plp = 'https://shop.example.com/p1';
  const pdp = 'https://shop.example.com/p2';
  const groups = groupByPage([
    page(1000, 'p1'),
    note(1100, 'start'),
    // Chrome replaced the first request for the product page before it loaded: no watcher start.
    page(5000, 'p2'),
    page(5060, 'p2'),
    note(5100, 'start'),
    beacon(5065, 'tile-click', { name: 'PLP tile click', url: `${plp}?sort=price&page=2` }),
  ]);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups[0].entries.map((e) => (e.k === 'dy' ? e.id : e.k)), ['note', 'tile-click']);
  assert.equal(groups[1].entries.length, 0);
  assert.equal(groups[2].page?.url, pdp);
});
