import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dashboardReport, type Answer } from '../src/checks/dashboard.ts';
import { reportsOf } from '../src/checks/findings.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { cookie, DYID, note, snapshot, STAT, T0 } from './fixtures.ts';
import { ADD, journey, LINE, MINUTE, shopLoad, SYNC } from './journey.ts';

const upTo = (ms: number) => journey().filter((e) => e.t < T0 + ms);
const dash = (log: LogEntry[]) => dashboardReport(reportsOf(log));
const byId = (answers: Answer[]) => Object.fromEntries(answers.map((a) => [a.id, a]));
const rows = (b: { rows: Array<{ label: string; value: string; check: { status: string; text: string } | null }> } | null) =>
  (b?.rows ?? []).map((r) => [r.label, r.value, r.check?.status ?? null]);

test('before any page load: every answer is not known yet', () => {
  const d = dash([]);
  assert.deepEqual(d.answers.map((a) => a.question), ['Is DY installed?', 'Does DY know this page?', 'Is it tracking?', 'Is it personalising?', 'Is anything broken?']);
  assert.deepEqual(d.answers.map((a) => a.status), ['unknown', 'unknown', 'unknown', 'unknown', 'unknown']);
  const a = byId(d.answers);
  assert.equal(a.broken.answer, 'Not known yet');
  assert.equal(a.broken.sub, 'No page load watched yet');
  assert.equal(a.personalising.sub, 'Waiting for DY’s script or a Choose call');
  assert.deepEqual([d.body, d.purchase, d.identity], [null, null, null]);
});

test('the home page: five answers, the home body and the identity card', () => {
  const d = dash(upTo(1 * MINUTE));
  assert.equal(d.type, 'HOMEPAGE');
  assert.equal(d.url, 'https://www.example.com/');
  assert.deepEqual(d.counts, { events: 2, api: 0, errors: 0 });
  assert.deepEqual(d.context, { at: 20, inHtml: false, status: 'ok', text: 'once, before the scripts' });
  const a = byId(d.answers);
  assert.deepEqual([a.installed.answer, a.installed.status], ['Both scripts loaded', 'ok']);
  assert.match(a.installed.sub, /^api_dynamic \d+ ms · api_static \d+ ms · /);
  assert.deepEqual([a.knows.answer, a.knows.sub, a.knows.status], ['HOMEPAGE', 'Set once, before the scripts', 'ok']);
  assert.deepEqual([a.tracking.answer, a.tracking.sub, a.tracking.status], ['Page view and 1 event', 'Sync Cart', 'ok']);
  assert.deepEqual([a.personalising.answer, a.personalising.sub, a.personalising.status, a.personalising.page], ['No campaigns served yet', 'Setup found: script only', 'unknown', 'experiences']);
  assert.deepEqual([a.broken.answer, a.broken.status], ['Nothing broken seen', 'ok']);
  assert.equal(d.body?.title, 'On this home page');
  assert.deepEqual(rows(d.body), [
    ['Context data', 'None', 'ok'],
    ['Page view', '1 uia page view', 'ok'],
    ['Campaigns', '0 campaigns served', null],
  ]);
  assert.equal(d.purchase, null);
  assert.deepEqual(d.identity, { status: 'ok', title: '_dyid matches _dyid_server', value: DYID, sub: '365 days left · set by the server on this load' });
});

test('a product page: the first Add to Cart is shown, and a later one with another SKU differs', () => {
  const log = [...upTo(2 * MINUTE), ...shopLoad(2 * MINUTE, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [
    SYNC([]),
    [1500, 'Add to Cart', ADD('SKU-1', [LINE('SKU-1')])],
    [2500, 'Add to Cart', ADD('SKU-2', [LINE('SKU-1'), LINE('SKU-2')])],
  ])];
  const d = dash(log);
  const a = byId(d.answers);
  assert.equal(a.knows.answer, 'PRODUCT · SKU-1');
  assert.equal(a.knows.status, 'differs');
  assert.match(a.knows.sub, /^Differs: Same SKU as the Add to Cart on this page\. 1 of 2 Add to Cart events sent productId SKU-2/);
  assert.deepEqual([a.tracking.answer, a.tracking.status], ['Page view and 3 events', 'differs']);
  assert.equal(a.tracking.sub, 'Differs: Add to Cart: productId "SKU-2". The context says "SKU-1"');
  assert.equal(d.body?.title, 'On this product page');
  assert.deepEqual(rows(d.body), [
    ['Add to Cart', 'productId SKU-1', 'ok'],
    ['Value', '25', 'ok'],
    ['Category', 'Women › Dresses', null],
  ]);
  assert.equal(d.body?.rows[0].note, '2 Add to Cart events on this page, the first shown; 1 more differs');
});

test('a product page before its Add to Cart says what to do', () => {
  const d = dash(shopLoad(0, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [SYNC([])]));
  assert.deepEqual(rows(d.body)[0], ['Add to Cart', 'None on this page yet', null]);
  assert.deepEqual(rows(d.body)[1], ['Category', 'Not reached from a category page', null]);
});

test('the cart page judges its context against Sync Cart', () => {
  const d = dash(upTo(4 * MINUTE));
  const a = byId(d.answers);
  assert.deepEqual([a.knows.answer, a.knows.sub, a.knows.status], ['CART · 1 SKU', '1 SKU, the same as Sync Cart', 'ok']);
  assert.equal(d.body?.title, 'On this cart page');
  assert.deepEqual(rows(d.body), [
    ['Cart context', 'SKU-1', 'ok'],
    ['Sync Cart', '1 item', null],
    ['Added in this visit', '1 Add to Cart event', null],
  ]);
});

test('a Purchase leads, with its transaction ID marked for masking', () => {
  const d = dash(upTo(5 * MINUTE));
  assert.equal(d.type, 'OTHER');
  assert.equal(d.purchase?.title, 'Purchase on this page');
  assert.equal(d.purchase?.aside, 'checked DY against DY');
  assert.deepEqual(rows(d.purchase), [
    ['Value', '25', 'ok'],
    ['Currency', '"GBP"', 'ok'],
    ['Cart', '1 line', 'ok'],
    ['Transaction ID', '"ORDER-1001"', 'ok'],
  ]);
  assert.equal(d.purchase?.rows[2].check?.text, 'The SKU matches an Add to Cart or an earlier cart');
  assert.equal(d.purchase?.rows[3].secret, true);
  assert.equal(d.body?.title, 'On this page');
  assert.equal(byId(d.answers).tracking.sub, 'Sync Cart, Purchase');
});

test('an error from DY’s code is broken, named with its file', () => {
  const log = [...upTo(1 * MINUTE), note(T0 + 700, 'console', { level: 'error', message: 'TypeError: x is undefined', frames: [`${STAT}:3:9`], by: 'stack' })];
  const d = dash(log);
  const a = byId(d.answers);
  assert.deepEqual([a.broken.answer, a.broken.sub, a.broken.status], ['1 error from DY', 'TypeError: x is undefined (api_static.js)', 'differs']);
  assert.equal(d.counts.errors, 1);
});

test('a policy that blocks DY is broken even when no request shows it', () => {
  const log = upTo(1 * MINUTE).map((e) => (e.k === 'page' ? { ...e, csp: { enforce: ["connect-src 'self'"], report: [] } } : e));
  const a = byId(dash(log).answers);
  assert.equal(a.broken.answer, 'The page’s Content Security Policy blocks DY');
  assert.equal(a.broken.status, 'differs');
  assert.match(a.broken.sub, /^connect-src doesn’t allow async-px-eu\.dynamicyield\.com, /);
});

test('the identity card says when _dyid_server is missing', () => {
  const log = upTo(1 * MINUTE)
    .filter((e) => e.k !== 'site-set-cookie' && e.k !== 'cookies' && !(e.k === 'cookie-change' && e.cookie.name === '_dyid_server'))
    .concat(snapshot(T0 + 700, [cookie('_dyid', DYID)]));
  const d = dash(log);
  assert.equal(d.identity?.title, '_dyid_server isn’t set');
  assert.equal(d.identity?.status, 'differs');
  assert.equal(d.identity?.value, DYID);
});
