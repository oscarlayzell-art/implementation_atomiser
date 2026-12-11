import assert from 'node:assert/strict';
import { test } from 'node:test';
import { qaNote, qaReport, QA_STEPS } from '../src/checks/qa.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { DYID, T0 } from './fixtures.ts';
import { ADD, journey, LINE, MINUTE, shopLoad, SYNC } from './journey.ts';

const states = (log: LogEntry[], since = T0 - 1, skipped: Parameters<typeof qaReport>[2] = []) =>
  Object.fromEntries(qaReport(log, since, skipped).steps.map((s) => [s.id, s.status]));

test('the whole journey: every step but consent withdrawal seen pass', () => {
  const q = qaReport(journey(), T0 - 1);
  assert.deepEqual(q.steps.map((s) => s.title), QA_STEPS.map((s) => s.title));
  assert.deepEqual(Object.fromEntries(q.steps.map((s) => [s.id, s.status])), {
    home: 'ok', category: 'ok', product: 'ok', cart: 'ok', confirmation: 'ok', login: 'ok', identity: 'ok', consent: 'todo',
  });
  assert.deepEqual([q.done, q.total, q.loads], [7, 8, 6]);
  const step = (id: string) => q.steps.find((s) => s.id === id)!;
  assert.equal(step('home').text, 'HOMEPAGE set at +20 ms, 70 ms before api_dynamic.js ran, and one page view.');
  assert.equal(step('category').text, 'CATEGORY · Women › Dresses, added to the category map.');
  assert.equal(step('cart').text, '1 SKU, the same as Sync Cart.');
  assert.equal(step('identity').text, 'Set by the server on every page load, Secure, matching _dyid, with 365 days to run.');
  assert.equal(step('consent').text, 'Set before api_static.js. Now withdraw consent in the site’s banner and load another page.');
  assert.equal(step('product').page?.url, 'https://www.example.com/p/sku-1');
});

test('only what happens after the start counts', () => {
  // Started on the product page, before its Add to Cart: the add counts, the page load before it doesn't.
  assert.deepEqual(states(journey(), T0 + 2 * MINUTE + 1), {
    home: 'todo', category: 'todo', product: 'ok', cart: 'ok', confirmation: 'ok', login: 'ok', identity: 'ok', consent: 'todo',
  });
  const q = qaReport(journey(), T0 + 10 * MINUTE);
  assert.deepEqual([q.done, q.total, q.loads], [0, 8, 0]);
  assert.equal(q.steps.find((s) => s.id === 'identity')?.text, 'Clear this site’s cookies, then open the home page.');
});

test('a skipped step leaves the count, unless it already passed', () => {
  const q = qaReport(journey(), T0 - 1, ['consent', 'home']);
  assert.equal(q.steps.find((s) => s.id === 'consent')?.status, 'na');
  assert.equal(q.steps.find((s) => s.id === 'consent')?.skipped, true);
  assert.equal(q.steps.find((s) => s.id === 'home')?.status, 'ok');
  assert.deepEqual([q.done, q.total], [7, 7]);
});

test('an Add to Cart with another SKU differs, and names what', () => {
  const log = shopLoad(0, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [SYNC([]), [1500, 'Add to Cart', ADD('SKU-2', [LINE('SKU-2')])]]);
  const product = qaReport(log, T0 - 1).steps.find((s) => s.id === 'product')!;
  assert.equal(product.status, 'differs');
  assert.match(product.text, /^Add to Cart: productId/);
  assert.equal(product.checks[0].status, 'differs');
  // A product page seen with no add yet asks for one.
  const seen = qaReport(shopLoad(0, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [SYNC([])]), T0 - 1).steps.find((s) => s.id === 'product')!;
  assert.deepEqual([seen.status, seen.text], ['todo', 'PRODUCT · SKU-1 seen. Now add it to the cart.']);
});

test('identity: the server must set _dyid_server on every load, and a returning start is pointed out', () => {
  const noRenewal = [
    ...shopLoad(0, '/', { type: 'HOMEPAGE' }, [SYNC([])]),
    ...shopLoad(MINUTE, '/c/dresses', { type: 'CATEGORY', data: ['Women'] }, [SYNC([])]).filter((e) => e.k !== 'site-set-cookie' && !(e.k === 'cookie-change' && e.cookie.name === '_dyid_server')),
  ];
  const id = qaReport(noRenewal, T0 - 1).steps.find((s) => s.id === 'identity')!;
  assert.equal(id.status, 'differs');
  assert.match(id.text, /^Set on every load/);
  // The journey began on a page that sent DY's cookies: the first visit wasn't tested.
  const returning = qaReport(shopLoad(MINUTE, '/', { type: 'HOMEPAGE' }, [SYNC([])]), T0).steps.find((s) => s.id === 'identity')!;
  assert.match(returning.text, /The journey started with DY’s cookies already set: clear this site’s cookies before Home to test a first visit\.$/);
  assert.match(returning.text, /^Load another page: every page load should set it\./);
  assert.ok(!JSON.stringify(id).includes('undefined'));
  assert.ok(DYID.length > 0);
});

test('the checklist note: a line per step, what differs indented, with the next step', () => {
  const log = [
    ...journey(),
    ...shopLoad(6 * MINUTE, '/p/sku-3', { type: 'PRODUCT', data: ['SKU-3'] }, [SYNC([]), [1500, 'Add to Cart', ADD('SKU-4', [LINE('SKU-4')])]]),
  ];
  const q = qaReport(log, T0 - 1, ['consent']);
  const note = qaNote(q, 'www.example.com', () => '11 Dec 2026, 14:00:00');
  const lines = note.split('\n');
  assert.equal(lines[0], 'Go-live QA on www.example.com, started 11 Dec 2026, 14:00:00: 7 of 7 steps seen pass');
  assert.equal(lines[1], '✓ Home: HOMEPAGE set at +20 ms, 70 ms before api_dynamic.js ran, and one page view.');
  assert.ok(lines.includes('– Consent: Skipped: doesn’t apply to this site.'));
  // The latest good Add to Cart passes the step, even after a later one differs.
  assert.ok(lines.some((l) => l.startsWith('✓ Product: Add to Cart: productId SKU-1')));
});
