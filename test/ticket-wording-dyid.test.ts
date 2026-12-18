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

test('N9 ticket: a consent flip is its own Consent ticket, a changed _dyid is problem only', () => {
  const flip = ticketOf({ ...fixOf('identity.stable', '_dyid stays the same all visit', 'identity',
    'The page set DY.userActiveConsent to accepted: false at +1,426 ms on /collections/home, and back to true 513 ms later, with no click, so DY deleted _dyid.',
    'Set DY.userActiveConsent once per page, from the consent tool’s stored choice: never false first and then true') });
  assert.equal(flip.component, 'Consent');
  assert.equal(flip.title, 'Keep _dyid the same, and only delete it when the visitor opts out');
  assert.match(flip.rule, /set to `accepted: false` when api_static\.js runs\.$/);
  assert.match(flip.fix?.[0].text ?? '', /before api_static\.js runs/);
  assert.equal(flip.docs?.url, 'https://dy.dev/docs/active-cookie-consent');
  assert.match(flip.saw[0], /^The page set DY\.userActiveConsent to accepted: false/);

  const changed = ticketOf(fixOf('identity.stable', '_dyid stays the same all visit', 'identity', '_dyid changed from …123 to …456 at +2,000 ms.', 'Find what deletes or rewrites _dyid. Only DY’s script writes it, and only an opt-out should remove it'));
  assert.equal(changed.component, 'ITP');
  assert.equal(changed.title, '_dyid changes or is deleted during the visit');
  assert.equal(changed.fix, null);
});
