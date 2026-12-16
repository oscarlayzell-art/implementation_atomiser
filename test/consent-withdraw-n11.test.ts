// N11 (0.7.55): opting out in the consent banner reaches DY on that same page. The banner row
// (consent.accept) judges both the Accept and the opt-out, so one banner finding stays one row.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixList } from '../src/checks/fixes.ts';
import { identityReport } from '../src/checks/identity.ts';
import { newTestOf } from '../src/checks/new-tests.ts';
import { qaReport } from '../src/checks/qa.ts';
import { ticketOf } from '../src/checks/tickets.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { SITE, T0, load, note } from './fixtures.ts';

const S = 1000;
const LOAD2 = T0 + 60 * S;

const click = (t: number, text: string, selector: string): LogEntry =>
  note(t, 'user-click', { selector, tag: 'button', role: 'button', text, attrs: {}, link: false });
const toggle = (t: number, group: string, checked: boolean): LogEntry =>
  note(t, 'user-choice', { target: { selector: `input[name="ot-group-id-${group}"]`, tag: 'input', text: '', attrs: { name: `ot-group-id-${group}`, role: 'switch', type: 'checkbox' }, checked } });
const told = (t: number, accepted: boolean, how = 'in place'): LogEntry =>
  note(t, 'consent-changed', { value: { accepted }, how, by: [`${SITE}/consent.js:1:1`] });

/** A consented visit: the visitor opens the OneTrust settings and switches the given groups. */
function optOut(switches: Array<[string, boolean]>, save = 'Set Preferences'): LogEntry[] {
  return [
    ...load({ t0: T0, consentValue: { accepted: true } }),
    click(T0 + 10 * S, 'Manage Cookie Preferences', '#onetrust-footer'),
    ...switches.map(([g, on], i) => toggle(T0 + 11 * S + i * 400, g, on)),
    click(T0 + 14 * S, save, '#onetrust-pc-sdk > div > button'),
  ];
}
const ALL_OFF: Array<[string, boolean]> = [['C0002', false], ['C0003', false], ['C0004', false]];
const banner = (log: LogEntry[]) => identityReport(log).consent.checks.find((c) => c.id === 'consent.accept');

test('told accepted: false on the same page passes, naming the button and the switches', () => {
  const c = banner([...optOut(ALL_OFF), told(T0 + 14 * S + 45, false)])!;
  assert.equal(c.status, 'ok');
  assert.equal(c.label, 'Banner choices reach DY on the same page');
  assert.match(c.detail, /^You pressed “Set Preferences” in the OneTrust consent banner at .* on \/, with all 3 groups you changed switched off; DY.userActiveConsent turned accepted: false 45 ms later\.$/);
});

test('told only on the next page load differs, with the ticket wording chosen for N11', () => {
  const log = [...optOut(ALL_OFF), ...load({ t0: LOAD2, consentValue: { accepted: false } })];
  const r = identityReport(log);
  const c = r.consent.checks.find((x) => x.id === 'consent.accept')!;
  assert.equal(c.status, 'differs');
  assert.equal(r.consent.checks[0], c);
  assert.match(c.detail, /but DY wasn’t told on that page: DY.userActiveConsent stayed accepted: true\. DY heard false only on the next page load, 46 s later\.$/);
  assert.match(c.fix ?? '', /^In the OneTrust save callback \(the OneTrustGroupsUpdated event\), set DY.userActiveConsent = \{ accepted: false \}/);
  // Not a missed Accept: Home and QA read the Accept part on its own, which there isn't.
  assert.equal(r.consent.accept, null);
  const step = qaReport(log, T0 - 1).steps.find((s) => s.id === 'consent')!;
  assert.equal(step.status, 'differs');
  const fix = fixList(log, { version: 'test' }).fixes.find((f) => f.id === 'consent.accept')!;
  const t = ticketOf(fix);
  assert.equal(t.title, 'Tell DY straight away when the visitor opts out in the consent banner');
  assert.equal(t.component, 'Consent');
  assert.match(t.fix?.[0].text ?? '', /OneTrustGroupsUpdated/);
  assert.equal(t.docs?.url, 'https://dy.dev/docs/active-cookie-consent');
});

test('a refusal button with no later page waits 10 s, then differs', () => {
  const log = [...load({ t0: T0, consentValue: { accepted: true } }), click(T0 + 14 * S, 'Reject all', '#onetrust-reject-all-handler')];
  assert.equal(banner(log)!.status, 'unknown');
  assert.match(banner(log)!.detail, /Waiting up to 10 s/);
  const later = [...log, note(T0 + 30 * S, 'dom-ready', {})];
  assert.equal(banner(later)!.status, 'differs');
  assert.match(banner(later)!.detail, /DY keeps its cookies and keeps counting the visitor/);
});

test('only some groups switched off, and DY still true: can’t tell', () => {
  const log = [...optOut([['C0002', false], ['C0003', true]]), ...load({ t0: LOAD2, consentValue: { accepted: true } })];
  const c = banner(log)!;
  assert.equal(c.status, 'unknown');
  assert.match(c.detail, /1 of 2 groups switched off\. .*can’t tell whether DY’s group was one of those switched off/);
});

test('saving with every switch back on, or no banner opt-out at all, adds no verdict', () => {
  assert.equal(banner([...optOut([['C0002', true]]), ...load({ t0: LOAD2, consentValue: { accepted: true } })]), undefined);
  assert.equal(banner(load({ t0: T0, consentValue: { accepted: true } })), undefined);
});

test('an Accept that passes and an opt-out that differs: one row, the opt-out leads', () => {
  const log = [
    ...load({ t0: T0, consentValue: { accepted: false } }),
    click(T0 + 3 * S, 'Accept all', '#onetrust-accept-btn-handler'),
    told(T0 + 3 * S + 40, true, 'dyo'),
    ...optOut(ALL_OFF).filter((e) => e.t > T0 + 9 * S),
    ...load({ t0: LOAD2, consentValue: { accepted: false } }),
  ];
  const r = identityReport(log);
  const rows = r.consent.checks.filter((c) => c.id === 'consent.accept');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'differs');
  assert.match(rows[0].detail, /^You pressed “Set Preferences”.*\. You clicked “Accept all”/);
  assert.equal(r.consent.accept?.status, 'ok');
});

test('the banner row is marked as an unmerged test change, N11', () => {
  assert.equal(newTestOf('consent.accept')?.ref, 'N11');
  assert.equal(newTestOf('consent.accept')?.version, '0.7.55');
});
