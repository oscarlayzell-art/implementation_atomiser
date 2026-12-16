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

test('N4 ticket: the wording chosen on the test catalogue, with the fix written', () => {
  const t = ticketOf(fixOf('api.context', 'Choose sends the page’s own context', 'api',
    'The Choose at +820 ms sent context.page type HOMEPAGE, but the page’s context was PRODUCT (data 12345).',
    'Send DY.recommendationContext’s type and data as Choose’s context.page, read when the call goes out (on a single-page site, after the route changes)'));
  assert.equal(t.component, 'Choose API');
  assert.equal(t.title, 'Send Choose the page’s own context');
  assert.equal(t.rule, 'Choose’s `context.page` carries the type and data the page set in `DY.recommendationContext`.');
  assert.match(t.fix?.[0].text ?? '', /^Send `DY\.recommendationContext`’s type and data as Choose’s `context\.page`/);
  assert.match(t.done, /^In Network, filter on choose/);
});
