import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identityReport } from '../src/checks/identity.ts';
import { newTestOf } from '../src/checks/new-tests.ts';
import { T0, load } from './fixtures.ts';

// R13 (0.7.54): consent.timing doesn't repeat what consent.value already says.
test('no true or false at all: consent.timing can\'t tell, and points to the value check', () => {
  const r = identityReport([...load({ t0: T0, consentValue: {} })]);
  const value = r.consent.checks.find((c) => c.id === 'consent.value')!;
  const timing = r.consent.checks.find((c) => c.id === 'consent.timing')!;
  assert.equal(value.status, 'differs');
  assert.equal(timing.status, 'unknown');
  assert.equal(timing.detail, 'No true or false value to time yet: see “Has a true or false value”.');
});

test('a value set late is still a timing finding', () => {
  const r = identityReport([...load({ t0: T0, consentValue: { accepted: true }, consentAt: 500 })]);
  const timing = r.consent.checks.find((c) => c.id === 'consent.timing');
  assert.equal(timing?.status, 'differs');
});

test('the panel marks consent.timing as changed by R13 until merged', () => {
  assert.equal(newTestOf('consent.timing'), null); // merged in 1.0.0: no badge
});

// A page that turns consent false and back by itself: identity.stable owns that finding.
test('consent.timing leaves a consent flip to identity.stable', async () => {
  const { DYID, YEAR_S, cookie, cookieChange, note, serverSets, snapshot } = await import('./fixtures.ts');
  type E = import('../src/shared/log.ts').LogEntry;
  const LOAD2 = T0 + 60_000;
  const flip = (ms: number, value: boolean) => (t0: number): E => note(t0 + ms, 'consent-changed', { value: { accepted: value }, how: 'in place', by: ['https://cdn.consent.example/banner.js:1:500'] });
  const gone = (t: number): E => ({ ...(cookieChange(t, '_dyid', DYID, YEAR_S) as Extract<E, { k: 'cookie-change' }>), removed: true, cause: 'expired_overwrite' });
  const log: E[] = [];
  [{}, { extra: [flip(300, false), flip(800, true)] }].forEach((o, i) => {
    const t0 = i ? LOAD2 : T0;
    log.push(...load({ sent: ['_dyid', '_dyid_server', '_dyjsession'], ...o, t0 } as Parameters<typeof load>[0]), ...serverSets(t0 + 40));
  });
  log.push(snapshot(T0 + 1, [cookie('_dyid', DYID), cookie('_dyjsession', 'abc', { session: true, expirationDate: undefined })]));
  log.push(cookieChange(T0 + 200, '_dyid', DYID, YEAR_S), gone(LOAD2 + 301), cookieChange(LOAD2 + 820, '_dyid', DYID, YEAR_S));
  const r = identityReport(log);
  assert.equal(r.checks.find((c) => c.id === 'identity.stable')?.status, 'differs');
  const timing = r.consent.checks.find((c) => c.id === 'consent.timing')!;
  assert.doesNotMatch(timing.detail, /then changed to false/);
});
