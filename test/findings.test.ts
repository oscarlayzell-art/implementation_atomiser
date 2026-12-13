import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findingsOf, leading, reportsOf, unseenByPage } from '../src/checks/findings.ts';
import type { Check } from '../src/checks/types.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { dpx, note, SITE, STAT, T0 } from './fixtures.ts';
import { ADD, journey, LINE, MINUTE, shopLoad, SYNC } from './journey.ts';

const upTo = (ms: number) => journey().filter((e) => e.t < T0 + ms);
const findings = (log: LogEntry[]) => findingsOf(reportsOf(log));
const NONE = { setup: 0, context: 0, events: 0, api: 0, identity: 0, errors: 0, recheck: 0 };

const wrongSku = (): LogEntry[] => [...upTo(2 * MINUTE), ...shopLoad(2 * MINUTE, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [
  SYNC([]),
  [1500, 'Add to Cart', ADD('SKU-1', [LINE('SKU-1')])],
  [2500, 'Add to Cart', ADD('SKU-2', [LINE('SKU-1'), LINE('SKU-2')])],
])];

const error = (t: number, message: string) => note(T0 + t, 'console', { level: 'error', message, frames: [`${STAT}:3:9`], by: 'stack' });

test('a journey where everything matches has no findings', () => {
  assert.deepEqual(findings(journey()), []);
  assert.deepEqual(unseenByPage(findings([]), new Set()), NONE);
});

test('an Add to Cart with another SKU is a finding on Context and on Events', () => {
  const f = findings(wrongSku());
  assert.deepEqual(f.map((x) => [x.page, x.check.label]), [
    ['context', 'Same SKU as the Add to Cart on this page'],
    ['events', 'Add to Cart: productId'],
  ]);
  assert.deepEqual(unseenByPage(f, new Set()), { ...NONE, context: 1, events: 1 });
});

test('a finding opened once stays opened while the problem stays the same', () => {
  const before = findings(wrongSku());
  const seen = new Set(before.map((x) => x.key));
  // A later Sync Cart on the same page changes nothing about the finding.
  const later = dpx(T0 + 2 * MINUTE + 4000, 'Sync Cart', { dyType: 'sync-cart-v1', value: 50, currency: 'GBP', cart: [LINE('SKU-1'), LINE('SKU-2')] }, `${SITE}/p/sku-1`);
  const rowsIn = (log: LogEntry[]) => reportsOf(log).events.groups.reduce((n, g) => n + g.rows.length, 0);
  assert.equal(rowsIn([...wrongSku(), later]), rowsIn(wrongSku()) + 1);
  const after = findings([...wrongSku(), later]);
  assert.deepEqual(after.map((x) => x.key), before.map((x) => x.key));
  assert.deepEqual(unseenByPage(after, seen), NONE);
});

test('a new error is a new finding, even after the first was opened', () => {
  const first = findings([...upTo(1 * MINUTE), error(700, 'TypeError: x is undefined')]);
  assert.deepEqual(first.map((x) => x.page), ['errors']);
  assert.equal(first[0].check.detail, '1 error on this page load. The first: “TypeError: x is undefined” in api_static.js.');
  const seen = new Set(first.map((x) => x.key));
  const second = findings([...upTo(1 * MINUTE), error(700, 'TypeError: x is undefined'), error(900, 'TypeError: y is undefined')]);
  assert.deepEqual(unseenByPage(second, seen), { ...NONE, errors: 1 });
});

test('the next page load clears the findings of the last one', () => {
  const f = findings([...wrongSku(), ...shopLoad(3 * MINUTE, '/basket', { type: 'CART', data: ['SKU-1', 'SKU-2'] }, [SYNC([LINE('SKU-1'), LINE('SKU-2')])])]);
  assert.deepEqual(f.filter((x) => x.page === 'context'), []);
});

test('leading puts High-confidence checks that differ first', () => {
  const c = (id: string, status: Check['status']): Check => ({ id, label: id, status, detail: '' });
  const out = leading([c('context.lng', 'differs'), c('setup.found', 'ok'), c('event.value', 'differs'), c('identity.match', 'differs')]);
  assert.deepEqual(out.map((x) => x.id), ['event.value', 'identity.match', 'context.lng']);
});

test("the Context page's findings wait until the page load settles", async () => {
  const { contextReport } = await import('../src/checks/context.ts');
  const { load } = await import('./fixtures.ts');
  const log = load({ contextValue: { type: 'PRODUCT', data: [1] }, url: 'https://www.example.com/p/1' });
  const r = reportsOf(log);
  const at = contextReport(log).settleAt;
  const ctx = (now: number) => findingsOf(r, now).filter((f) => f.page === 'context').map((f) => f.check.id);
  assert.deepEqual(ctx(at - 1), []);
  assert.ok(ctx(at).includes('context.data'));
  assert.ok(findingsOf(r).some((f) => f.page === 'context'), 'an opened file has settled');
});
