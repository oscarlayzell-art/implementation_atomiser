import assert from 'node:assert/strict';
import { test } from 'node:test';

// Notes carry local times: fix the zone so the test reads the same anywhere.
process.env.TZ = 'Europe/London';

const { noQuery, noteText, stampOf, timeOf } = await import('../src/checks/notes.ts');

const T = Date.parse('2026-12-11T14:02:07Z');

test('times and stamps in the TAM’s time zone', () => {
  assert.equal(timeOf(T), '14:02:07');
  assert.equal(stampOf(T), '11 Dec 2026, 14:02:07');
  assert.equal(stampOf(Date.parse('2026-07-01T08:30:00Z')), '1 Jul 2026, 09:30:00');
});

test('URLs lose their query and fragment, which can hold the visitor’s IDs', () => {
  assert.equal(noQuery('https://async-px.dynamicyield.com/uia?dyid=123&sec=8765432#x'), 'https://async-px.dynamicyield.com/uia');
  assert.equal(noQuery('not a url?dyid=1'), 'not a url');
});

test('a finding’s note: what we saw, what DY expects, the evidence and the page', () => {
  const text = noteText(
    { label: 'Every DY request went through', status: 'differs', detail: 'Choose: blocked by the page’s Content Security Policy: connect-src doesn’t allow direct.dy-api.com', fix: 'Check the request’s status and the Content Security Policy' },
    {
      sectionId: '8765432',
      version: '0.4.0',
      page: { url: 'https://www.example.com/product/socks?utm=1', t: T - 3000 },
      evidence: { t: T, url: 'https://direct.dy-api.com/v2/serve/user/choose?x=1', what: 'Choose' },
    },
  );
  assert.equal(
    text,
    [
      'Dynamic Yield check: Every DY request went through',
      'What we saw: Choose: blocked by the page’s Content Security Policy: connect-src doesn’t allow direct.dy-api.com.',
      'What DY expects: Check the request’s status and the Content Security Policy.',
      'Evidence: Choose, 11 Dec 2026, 14:02:07, https://direct.dy-api.com/v2/serve/user/choose',
      'Page: https://www.example.com/product/socks, loaded 11 Dec 2026, 14:02:04',
      'DY section 8765432 · Implementation Atomiser 0.4.0',
    ].join('\n'),
  );
});

test('a check not confirmed yet says so; without a fix, DY expects what the check names; the page line is left out when it is the evidence', () => {
  const text = noteText(
    { label: 'Set on every load', status: 'unknown', detail: '2 of 3 page loads set it (the last one didn’t)' },
    { sectionId: null, version: '0.4.0', page: { url: 'https://www.example.com/', t: T }, evidence: { t: T, url: 'https://www.example.com/' } },
  );
  assert.equal(
    text,
    [
      'Dynamic Yield check: Set on every load',
      'What we saw (not confirmed yet): 2 of 3 page loads set it (the last one didn’t)',
      'What DY expects: Set on every load.',
      'Evidence: 11 Dec 2026, 14:02:07, https://www.example.com/',
      'Implementation Atomiser 0.4.0',
    ].join('\n'),
  );
});
