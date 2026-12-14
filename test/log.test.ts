import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignNotes, appendEntries, fromPageClock, groupByPage, logKey, patchEntry, sentFromUrl, sinceStart, type DyRequestEntry, type LogEntry, type NoteEntry } from '../src/shared/log.ts';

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

test("keeps a page view from a page the watcher never saw (a sign-in redirect) off the next page's load", () => {
  // After signing in, a redirect page (/account?signedIn=1) set OTHER · ACCOUNT and
  // sent its page view as the browser moved on to /cart, before the cart's own document started.
  const account = 'https://shop.example.com/account?signedIn=1';
  const groups = groupByPage([
    page(1000, 'p1'),
    note(1100, 'start'),
    page(5000, 'cart'),
    beacon(5005, 'redirect-view', { md: { rurl: account }, data: [] }),
    note(5900, 'start'),
    beacon(6100, 'cart-view', { md: { rurl: 'https://shop.example.com/cart' }, data: [] }),
    beacon(6200, 'other-path', { md: { rurl: account }, data: [] }),
  ]);
  assert.equal(groups.length, 3);
  assert.equal(groups[1].page, null, 'a load of its own, with no page');
  assert.deepEqual(groups[1].entries.map((e) => (e.k === 'dy' ? e.id : e.k)), ['redirect-view']);
  assert.equal(groups[2].page?.id, 'cart');
  assert.deepEqual(groups[2].entries.map((e) => (e.k === 'dy' ? e.id : e.k)), ['note', 'cart-view', 'other-path'], 'once the cart ran, its requests stay');
});

// A batch of notes as the background stores it from 0.2.1: page times, the page's clock as the
// batch left, and the browser's clock as it arrived.
function batch(doc: string, sentAt: number, arrived: number, notes: Array<[number, string]>): NoteEntry[] {
  const cs = sentAt - arrived;
  return notes.map(([pt, kind]) => ({ k: 'note', t: pt - cs, cs, doc, url: 'https://www.example.com/', kind, data: {} }));
}

const T = Date.parse('2026-12-10T12:00:00Z');
const AHEAD = 6700;

test('puts a page whose clock runs ahead back on the browser clock, with one lead for the page', () => {
  const log: LogEntry[] = [
    { k: 'page', t: T, id: 'p1', url: 'https://www.example.com/', sentDyCookies: [] },
    // Real times +300 and +301 ms, sent in two batches: the first took 2 ms to arrive, the second 40.
    ...batch('a', T + AHEAD + 300.5, T + 302.5, [[T + AHEAD + 300, 'start']]),
    ...batch('a', T + AHEAD + 410, T + 450, [[T + AHEAD + 301, 'context']]),
    { k: 'page', t: T + 5000, id: 'p2', url: 'https://www.example.com/next', sentDyCookies: [] },
  ];
  const aligned = alignNotes(log);
  const notes = aligned.filter((e): e is NoteEntry => e.k === 'note');
  assert.deepEqual(notes.map((n) => n.t - T), [302, 303]);
  assert.deepEqual(notes.map((n) => n.cs), [AHEAD - 2, AHEAD - 2]);
  const groups = groupByPage(aligned);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].entries.map((e) => (e as NoteEntry).kind), ['start', 'context']);
  // A time carried in a note's data moves with it.
  assert.equal(fromPageClock(notes[0], T + AHEAD), T + 2);
  // Unaligned, the same notes landed on the next page.
  assert.deepEqual(groupByPage(log.map((e) => (e.k === 'note' ? { ...e, t: e.t + e.cs! } : e)))[1].entries.length, 2);
});

test('starts a new lead when the page clock is set again, but not for one slow message', () => {
  const log: LogEntry[] = [
    // Page b: on time, then its clock jumps 6.7 s ahead.
    ...batch('b', T + 100, T + 102, [[T + 90, 'start']]),
    ...batch('b', T + 1000, T + 1001, [[T + 999, 'click']]),
    ...batch('b', T + AHEAD + 2000, T + 2003, [[T + AHEAD + 1990, 'click']]),
    // Page c: one message held up 2.7 s, the rest quick.
    ...batch('c', T + AHEAD + 100, T + 100, [[T + AHEAD + 90, 'start']]),
    ...batch('c', T + AHEAD + 200, T + 2900, [[T + AHEAD + 190, 'context']]),
    ...batch('c', T + AHEAD + 3000, T + 3001, [[T + AHEAD + 2990, 'load']]),
    // Page d: its clock set back for good.
    ...batch('d', T + AHEAD + 100, T + 101, [[T + AHEAD + 90, 'start']]),
    ...batch('d', T + 500, T + 510, [[T + 499, 'click']]),
    ...batch('d', T + 900, T + 905, [[T + 899, 'click']]),
  ];
  const at = (doc: string) => alignNotes(log).filter((e): e is NoteEntry => e.k === 'note' && e.doc === doc).map((n) => n.t - T);
  assert.deepEqual(at('b'), [91, 1000, 1993]);
  assert.deepEqual(at('c'), [90, 190, 2990]);
  assert.deepEqual(at('d'), [91, 504, 904]);
});

test('leaves notes from before 0.2.1 as they are, and aligning twice changes nothing', () => {
  const old: LogEntry[] = [{ k: 'note', t: T, url: 'https://www.example.com/', kind: 'start', data: {} }];
  assert.equal(alignNotes(old), old);
  const log = [...batch('e', T + 50, T + 52, [[T + 40, 'start']]), ...batch('e', T + 90, T + 120, [[T + 80, 'load']])];
  const once = alignNotes(log);
  assert.deepEqual(alignNotes(once), once);
});

const docNote = (t: number, kind: string, doc: string, path = 'cart', data: unknown = {}): LogEntry => ({ k: 'note', t, url: `https://shop.example.com/${path}`, kind, data, doc });

test('a page Chrome only fetched ahead of a click is no page load: the tab stayed where it was', () => {
  const ahead: LogEntry = { k: 'page', t: 30, id: 'checkout', url: 'https://shop.example.com/checkout', sentDyCookies: ['_dyid'], speculative: 'prefetch' };
  const groups = groupByPage([page(10, 'cart'), docNote(12, 'start', 'd1'), ahead, docNote(35, 'dy-ids', 'd1'), docNote(40, 'user-click', 'd1')]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].entries.map((e) => e.t), [12, 30, 35, 40]);
});

test('a page Chrome prerendered is a load once the watcher runs in it, and each page keeps its own notes', () => {
  const ahead: LogEntry = { k: 'page', t: 30, id: 'next', url: 'https://shop.example.com/next', sentDyCookies: [], speculative: 'prerender' };
  const groups = groupByPage([
    page(10, 'cart'),
    docNote(12, 'start', 'd1'),
    ahead,
    docNote(31, 'start', 'd2', 'next', { prerendering: true }),
    // The page still shown goes on reporting while the next one loads out of sight.
    docNote(33, 'user-click', 'd1'),
    docNote(50, 'shown', 'd2', 'next'),
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].entries.map((e) => e.t), [12, 33]);
  assert.deepEqual(groups[1].entries.map((e) => e.t), [31, 50]);
});
