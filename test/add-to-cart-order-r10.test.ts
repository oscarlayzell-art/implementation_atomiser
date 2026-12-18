// R10 (0.7.55): an Add to Cart that reaches DY after the next page view is one finding. Its Events
// row judges it once (no second row for the tab), and Context's row shares the Events row's ticket,
// which carries the fix the account manager chose.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventsReport } from '../src/checks/events.ts';
import { closesOf, fixForCheck, fixList } from '../src/checks/fixes.ts';
import { newTestOf } from '../src/checks/new-tests.ts';
import { ticketOf } from '../src/checks/tickets.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { SITE, T0, dpx, load, uia } from './fixtures.ts';

const URL = `${SITE}/p/sku-1`;
const PRODUCT = { type: 'PRODUCT', data: ['SKU-1'] };
const CART = { type: 'CART', data: ['SKU-9', 'SKU-1'] };
const ADD = { dyType: 'add-to-cart-v1', value: 10, currency: 'GBP', productId: 'SKU-1', quantity: 1, cart: [{ productId: 'SKU-9', quantity: 1, itemPrice: 5 }, { productId: 'SKU-1', quantity: 1, itemPrice: 10 }] };

/** A product page whose click sends a CART page view 200 ms before the Add to Cart. */
function lateAdd(): LogEntry[] {
  return load({ contextValue: PRODUCT, url: URL })
    .filter((e) => !(e.k === 'dy' && e.kind === 'pageview' && !e.body))
    .concat(uia(T0 + 200, PRODUCT, URL), uia(T0 + 4800, CART, URL), dpx(T0 + 5000, 'Add to Cart', ADD, URL));
}

test('the Events page judges a late Add to Cart once: on its row, not again for the tab', () => {
  const r = eventsReport(lateAdd());
  const orders = r.groups.flatMap((g) => g.rows).flatMap((x) => x.checks).filter((c) => c.id === 'event.order');
  assert.equal(orders.length, 1);
  assert.equal(orders[0].status, 'differs');
  assert.equal(r.checks.find((c) => c.id === 'event.order'), undefined);
});

test('one ticket for it, closing Context’s row too, with the chosen wording', () => {
  const list = fixList(lateAdd(), { version: 'test' });
  const order = list.fixes.filter((f) => f.checks.includes('event.order') || f.checks.includes('context.order'));
  assert.equal(order.length, 1);
  const [f] = order;
  assert.deepEqual(f.checks, ['event.order', 'context.order']);
  assert.ok(closesOf(f).some((c) => c.id === 'context.order'));
  assert.deepEqual(f.paths, ['/p/sku-1']);
  // Context's "Copy as ticket" finds the same fix.
  assert.equal(fixForCheck(list, { id: 'context.order', label: 'Reached DY before the next page context' }), f);
  const t = ticketOf(f);
  assert.equal(t.title, 'Send Add to Cart before the next page view');
  assert.equal(t.component, 'Events');
  assert.match(t.saw[0], /^DY got a new page context, CART · 2 SKUs, 200 ms before this Add to Cart/);
  assert.match(t.fix?.[0].text ?? '', /^In the add-to-cart handler, send DY’s Add to Cart event first/);
  assert.equal(t.done, 'In Network, filter on dpx and uia: the Add to Cart request leaves before the next uia page view.');
});

test('both rows are marked as an unmerged test change, R10', () => {
  assert.equal(newTestOf('event.order'), null); // merged in 1.0.0: no badge
  assert.equal(newTestOf('context.order'), null); // merged in 1.0.0: no badge
});
