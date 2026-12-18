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

test('N10 ticket: a hashed email that is not SHA-256 gets the wording chosen on the test catalogue', () => {
  const next = 'Send hashedEmail as the SHA-256 of the lowercased, trimmed email: 64 lowercase hex characters';
  for (const [id, label] of [['event.hashedEmail', 'Login: hashedEmail'], ['event.cuid', 'Login: cuid']]) {
    const t = ticketOf(fixOf(id, label, 'events', `${label.split(': ')[0]} sent ${label.split(': ')[1]} "AB12": Upper-case hex: DY matches the lower-case SHA-256.`, next));
    assert.equal(t.component, 'Events');
    assert.equal(t.title, 'Send the hashed email identifier as a SHA-256 hash');
    assert.equal(t.docs?.url, 'https://dy.dev/docs/login');
    assert.match(t.rule, /64 lowercase hex characters\.$/);
    assert.deepEqual(t.fix?.[1], { code: { lang: 'js', text: 'DYO.dyhash.sha256(email.toLowerCase())' } });
  }
  // Another problem on the same property keeps its own ticket.
  const other = ticketOf(fixOf('event.cuid', 'Login: cuid', 'events', 'Login sent cuid "": Empty.', 'Send the customer ID as cuid'));
  assert.notEqual(other.title, 'Send the hashed email identifier as a SHA-256 hash');
});
