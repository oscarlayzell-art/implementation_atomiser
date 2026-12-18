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

test('R8 ticket: an empty cart’s Sync Cart is worth 0, as chosen on the test catalogue', () => {
  const t = ticketOf(fixOf('event.value', 'Sync Cart: value', 'events', 'Sync Cart sent value 0.01: The cart is empty, so its value is 0.',
    "Send the whole cart's value: price times quantity of every item"));
  assert.equal(t.component, 'Events');
  assert.equal(t.title, 'Send Sync Cart with value 0 when the cart is empty');
  assert.deepEqual(t.fix, [{ text: 'When the cart is empty, send Sync Cart with `value: 0` and `cart: []`.' }]);
  assert.equal(t.docs?.url, 'https://dy.dev/docs/sync-cart');
  const full = ticketOf(fixOf('event.value', 'Sync Cart: value', 'events', 'Sync Cart sent value 10: The items add up to 12.', "Send the whole cart's value: price times quantity of every item"));
  assert.notEqual(full.title, t.title);
});
