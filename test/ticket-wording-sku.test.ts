import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FixItem } from '../src/checks/fixes.ts';
import { ticketOf } from '../src/checks/tickets.ts';

/** A fix made from one check, shaped as fixList makes it. */
function fixOf(id: string, label: string, page: FixItem['page'], detail: string, next: string): FixItem {
  return {
    id, checks: [id], checkLabel: label, page, paths: ['/'], group: 'Other', outcome: null,
    business: { title: `DY expects: ${label}`, why: detail, seen: 'Seen once', who: '', done: '', effort: null },
    developer: { title: next.split(': ')[0].split('. ')[0], seen: 'Seen once', who: '', effort: null, why: '', saw: [detail, 'Pages: `/`.'], evidence: null, sawAfter: null, expects: `${label}.`, docs: null, fix: [{ text: `${next}.` }], watch: [], where: '', done: [`Atomiser: x › "${label}" is OK.`] },
  } as unknown as FixItem;
}

test('R3 ticket: a productId that isn’t the product page’s SKU, as chosen on the test catalogue', () => {
  const t = ticketOf(fixOf('event.productId', 'Add to Cart: productId', 'events', 'Add to Cart sent productId "1017170023": The context says "10171700".',
    'Check both SKUs in the feed. Picking another variant before adding explains a difference'));
  assert.equal(t.component, 'Events');
  assert.equal(t.title, 'Add to Cart sends a productId that isn’t the product page’s SKU');
  assert.match(t.rule, /the SKU the product page set/);
  assert.equal(t.fix, null);
  assert.equal(t.docs?.url, 'https://dy.dev/docs/add-to-cart');
  const empty = ticketOf(fixOf('event.productId', 'Add to Cart: productId', 'events', 'Add to Cart sent productId "": Empty.', 'Send the SKU as productId'));
  assert.notEqual(empty.title, t.title);
});
