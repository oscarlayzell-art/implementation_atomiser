import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dashboardReport } from '../src/checks/dashboard.ts';
import { reportsOf } from '../src/checks/findings.ts';
import { identityReport } from '../src/checks/identity.ts';
import { qaReport } from '../src/checks/qa.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { SECTION, SITE, T0, load, note, req } from './fixtures.ts';

const S = 1000;
const LOAD2 = T0 + 60 * S;
const BANNER = '#usercentrics-cmp-ui >>> #accept';

/** DY's script's first request: noConsent=true when it started without the visitor's consent. */
const st = (t: number, noConsent: boolean): LogEntry =>
  req(t, `https://st-eu.dynamicyield.com/st?sec=${SECTION}${noConsent ? '&noConsent=true' : ''}`, { params: noConsent ? { noConsent: 'true' } : {}, status: 200, tEnd: t + 50 });

const click = (t: number, text: string, selector = BANNER, url = `${SITE}/`): LogEntry =>
  note(t, 'user-click', { selector, tag: 'button', role: 'button', text, attrs: { id: 'accept', 'aria-label': text }, link: false }, url);

/** A load where the page's value has no accepted (as a site with a consent tool that never tells DY). */
function optedOutLoad(t0: number, value: unknown = {}, noConsent = true): LogEntry[] {
  return [
    // No consent, so DY sends no page view.
    ...load({ t0, consentValue: value }).filter((e) => !(e.k === 'dy' && e.url.includes('/uia'))),
    st(t0 + 140, noConsent),
  ];
}

const accept = (r: ReturnType<typeof identityReport>) => r.consent.checks.find((c) => c.id === 'consent.accept');

test('accepting the banner while DY is never told differs, leads, and says DY kept the visitor opted out', () => {
  const log = [...optedOutLoad(T0), click(T0 + 3 * S, 'Alles Akzeptieren'), ...optedOutLoad(LOAD2)];
  const r = identityReport(log);
  const c = accept(r)!;
  assert.equal(c.status, 'differs');
  assert.equal(r.consent.checks[0].id, 'consent.accept');
  assert.match(c.detail, /“Alles Akzeptieren” in the Usercentrics consent banner at \+3,000 ms on \//);
  assert.match(c.detail, /DY was never told: DY.userActiveConsent stayed \{\}, with no accepted: true/);
  assert.match(c.detail, /DY’s own request still said noConsent=true, so DY kept the visitor opted out: no _dyid, no page views\./);
  assert.match(c.fix ?? '', /^In the Usercentrics accept callback, set DY.userActiveConsent = \{ accepted: true \}/);
  assert.match(r.checks.find((x) => x.id === 'identity.present')!.detail, /noConsent=true, so it stores no ID/);
  // No true or false at all: consent.value says so, and timing can't be judged (R13, 0.7.54).
  const timing = r.consent.checks.find((x) => x.id === 'consent.timing')!;
  assert.equal(timing.status, 'unknown');
  assert.match(timing.detail, /see “Has a true or false value”/);

  // Go-live QA: tried, DY saw nothing.
  const q = qaReport(log, T0 - 1);
  const step = q.steps.find((s) => s.id === 'consent')!;
  assert.equal(step.status, 'missed');
  assert.equal(step.text, c.detail);

  // Home: no page view is DY's own choice, not a missing tag; tracking says why.
  const reports = reportsOf(log);
  const views = reports.events.groups.at(-1)!.checks.find((x) => x.id === 'event.views')!;
  assert.equal(views.status, 'na');
  assert.match(views.detail, /noConsent=true/);
  const tracking = dashboardReport(reports).answers.find((a) => a.id === 'tracking')!;
  assert.equal(tracking.status, 'differs');
  assert.equal(tracking.page, 'identity');
});

test('DY told on the page where the visitor accepted passes', () => {
  const log = [
    ...optedOutLoad(T0, { accepted: false }),
    click(T0 + 3 * S, 'Accept all', '#onetrust-accept-btn-handler'),
    note(T0 + 3 * S + 4, 'consent-changed', { value: { accepted: true }, how: 'in place', by: [`${SITE}/consent.js:1:1`] }),
  ];
  const c = accept(identityReport(log))!;
  assert.equal(c.status, 'ok');
  assert.match(c.detail, /OneTrust consent banner.*DY.userActiveConsent turned accepted: true 4 ms later\./);
});

test('DY told only on the next load differs, but QA counts it as seen, not missed', () => {
  const log = [...optedOutLoad(T0, { accepted: false }), click(T0 + 3 * S, 'Accept all', '#cookie-banner .accept'), ...optedOutLoad(LOAD2, { accepted: true }, false)];
  const c = accept(identityReport(log))!;
  assert.equal(c.status, 'differs');
  assert.match(c.detail, /DY was told only on the next page load/);
  assert.notEqual(qaReport(log, T0 - 1).steps.find((s) => s.id === 'consent')!.status, 'missed');
});

test('no later load: waits 10 s on the page, then differs', () => {
  const base = [...optedOutLoad(T0), click(T0 + 3 * S, 'Alles akzeptieren')];
  assert.equal(accept(identityReport([...base, note(T0 + 5 * S, 'storage', {})]))!.status, 'unknown');
  const late = accept(identityReport([...base, note(T0 + 20 * S, 'storage', {})]))!;
  assert.equal(late.status, 'differs');
  assert.match(late.detail, /wasn’t told on that page.*Load another page/);
});

test('refusing, saving a selection or clicking outside a banner is not an accept', () => {
  for (const [text, selector] of [['Alle ablehnen', BANNER], ['Auswahl akzeptieren', BANNER], ['Accept', '#checkout .terms'], ['Nur notwendige akzeptieren', BANNER]]) {
    const log = [...optedOutLoad(T0), click(T0 + 3 * S, text, selector), ...optedOutLoad(LOAD2)];
    assert.equal(accept(identityReport(log)), undefined, text);
  }
});

test('an accept after consent was already true is not judged', () => {
  const log = [...load({ t0: T0, consentValue: { accepted: true } }), st(T0 + 140, false), click(T0 + 3 * S, 'Accept all', '#onetrust-accept-btn-handler')];
  assert.equal(accept(identityReport(log)), undefined);
});

test('QA leaves out pages Chrome rendered ahead of a click that never came', () => {
  const ahead = `${SITE}/c/sale`;
  const log: LogEntry[] = [
    ...load({ t0: T0 }),
    { ...load({ t0: T0 + 2 * S, url: ahead, contextValue: { type: 'CATEGORY', data: ['Sale'] } })[0], speculative: 'prerender' } as LogEntry,
    note(T0 + 2 * S + 5, 'start', { prerendering: true, readyState: 'loading', referrer: `${SITE}/` }, ahead),
    note(T0 + 2 * S + 6, 'context', { value: { type: 'CATEGORY', data: ['Sale'] }, by: [`${ahead}:4:3`], script: { src: null, inHead: true } }, ahead),
  ];
  assert.equal(qaReport(log, T0 - 1).steps.find((s) => s.id === 'category')!.status, 'todo');
  // Once shown, it was visited.
  const shown = [...log, note(T0 + 4 * S, 'shown', {}, ahead)];
  assert.notEqual(qaReport(shown, T0 - 1).steps.find((s) => s.id === 'category')!.status, 'todo');
});

test('the fix list has one consent fix for an accept DY never heard, with or without Go-live QA', async () => {
  const { fixList } = await import('../src/checks/fixes.ts');
  const log = [...optedOutLoad(T0), click(T0 + 3 * S, 'Alles Akzeptieren'), ...optedOutLoad(LOAD2)];
  for (const qa of [undefined, qaReport(log, T0 - 1)]) {
    const consent = fixList(log, { version: 'test', qa }).fixes.filter((f) => f.page === 'identity');
    assert.deepEqual(consent.map((f) => f.id), ['consent.accept']);
    assert.equal(consent[0].business.title, 'Accepting cookies in your banner doesn’t reach DY');
    assert.ok(consent[0].checks.includes('consent.value'));
  }
});
