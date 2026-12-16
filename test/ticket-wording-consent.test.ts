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

test('N2 ticket: the wording chosen on the test catalogue, with the fix written', () => {
  const t = ticketOf(fixOf('api.consent', 'The API’s consent matches the page’s', 'api',
    'The Choose at +1,240 ms sent active_consent_accepted: false, but the page’s DY.userActiveConsent was accepted: true.',
    'Send user.active_consent_accepted as the same true or false as DY.userActiveConsent.accepted, on every call'));
  assert.equal(t.component, 'Choose API');
  assert.equal(t.title, 'Send Choose the same consent as the page');
  assert.match(t.rule, /a call without it counts as not opted in\.$/);
  assert.deepEqual(t.fix, [{ text: 'Send `user.active_consent_accepted` as the same true or false as `DY.userActiveConsent.accepted`, on every call.' }]);
  assert.match(t.done, /^In Network, filter on choose/);
  assert.match(t.saw[0], /^The Choose at \+1,240 ms sent active_consent_accepted: false/);
});
