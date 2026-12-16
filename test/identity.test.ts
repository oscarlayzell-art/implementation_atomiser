import assert from 'node:assert/strict';
import { test } from 'node:test';
import { consentStory, cookieEvents, currentCookies, identityReport, noDyidText, visitorDyidAt, type IdentityReport } from '../src/checks/identity.ts';
import { groupByPage, type LogEntry } from '../src/shared/log.ts';
import { DYID, DYN, SITE, STAT, T0, YEAR_S, cookie, cookieChange, load, note, scriptWrites, serverSets, snapshot } from './fixtures.ts';

const S = 1000;
const LOAD2 = T0 + 60 * S;
const DAY = 86_400_000;

/** Two loads of a visitor who already has an ID: the server copies it on both. */
function journey(over: { sets?: (t0: number) => LogEntry[]; cookies?: ReturnType<typeof cookie>[]; extra?: LogEntry[]; loads?: Parameters<typeof load>[0][] } = {}): LogEntry[] {
  const sets = over.sets ?? ((t0: number) => serverSets(t0 + 40));
  const loads = over.loads ?? [{}, {}];
  const out: LogEntry[] = [];
  loads.forEach((o, i) => {
    const t0 = i ? LOAD2 + (i - 1) * 60 * S : T0;
    out.push(...load({ sent: ['_dyid', '_dyid_server', '_dyjsession'], ...o, t0 }), ...sets(t0));
  });
  // The cookies as the visit starts; every change after it is applied on top.
  out.push(snapshot(T0 + 1, over.cookies ?? [cookie('_dyid', DYID, { expirationDate: (T0 + 30 * DAY) / 1000 }), cookie('_dyjsession', 'abc', { session: true, expirationDate: undefined })]));
  out.push(...(over.extra ?? []));
  return out;
}

function status(r: IdentityReport, id: string): string | undefined {
  return [...r.checks, ...r.consent.checks].find((c) => c.id === id)?.status;
}

function detail(r: IdentityReport, id: string): string {
  return [...r.checks, ...r.consent.checks].find((c) => c.id === id)?.detail ?? '';
}

function fix(r: IdentityReport, id: string): string | undefined {
  return [...r.checks, ...r.consent.checks].find((c) => c.id === id)?.fix;
}

test('a server that copies _dyid on every load passes every _dyid_server check', () => {
  const r = identityReport(journey());
  assert.equal(r.site, 'example.com');
  assert.equal(r.loads, 2);
  assert.equal(r.match, true);
  assert.equal(r.dyidServerBy, "set by the site's server");
  assert.deepEqual(r.checks.map((c) => [c.id, c.status, c.detail]), [
    ['identity.match', 'ok', 'Match'],
    ['identity.server', 'ok', 'Set-Cookie at +40 ms'],
    ['identity.expiry', 'ok', '365 days'],
    ['identity.scope', 'ok', '.example.com, path /'],
    ['identity.secure', 'ok', 'Yes'],
    ['identity.same-site', 'ok', 'SameSite=Lax'],
    ['identity.every-load', 'ok', '2 of 2 loads'],
    ['identity.opt-out', 'unknown', 'Not tested yet'],
  ]);
});

test('a SameSite=Strict _dyid_server differs, naming a page request from another site that left it out', () => {
  const strict = cookie('_dyid_server', DYID, { sameSite: 'strict' });
  const log = journey({ sets: () => [], cookies: [cookie('_dyid', DYID), strict], loads: [{}, { sent: ['_dyid', '_dyjsession'] }] })
    .map((e) => (e.k === 'note' && e.kind === 'start' && e.t > LOAD2 ? { ...e, data: { ...(e.data as object), referrer: 'https://game.partner.example/play' } } : e));
  const r = identityReport(log);
  assert.equal(status(r, 'identity.same-site'), 'differs');
  assert.equal(detail(r, 'identity.same-site'), 'SameSite=Strict, so page requests started from another site (a link in an ad, an email or a search result) leave it out: the request for / came from game.partner.example without it. On those landings the server can’t read it for Choose. _dyid is SameSite=Lax.');
  assert.equal(fix(r, 'identity.same-site'), 'Set it with SameSite=Lax, as DY sets _dyid, so page requests from links on other sites carry it');

  // Strict with no such landing seen still differs, without an example.
  const quiet = identityReport(journey({ sets: () => [], cookies: [cookie('_dyid', DYID), strict] }));
  assert.equal(detail(quiet, 'identity.same-site'), 'SameSite=Strict, so page requests started from another site (a link in an ad, an email or a search result) leave it out. On those landings the server can’t read it for Choose. _dyid is SameSite=Lax.');

  const unset = identityReport(journey({ sets: () => [], cookies: [cookie('_dyid', DYID), cookie('_dyid_server', DYID, { sameSite: 'unspecified' })] }));
  assert.equal(status(unset, 'identity.same-site'), 'ok');
  assert.equal(detail(unset, 'identity.same-site'), 'SameSite not set, so Chrome treats it as Lax');
});

test('no _dyid_server differs when _dyid is there', () => {
  const r = identityReport(journey({ sets: () => [] }));
  assert.deepEqual(r.checks.map((c) => [c.id, c.status]), [['identity.present', 'differs'], ['identity.opt-out', 'unknown']]);
  assert.equal(fix(r, 'identity.present'), 'Have the server copy _dyid into _dyid_server: 1-year expiry, Secure, whole domain, set again on every page load');
  const fresh = identityReport(journey({ sets: () => [], cookies: [] }));
  assert.equal(status(fresh, 'identity.present'), 'unknown');
});

test('a different value differs', () => {
  const r = identityReport(journey({ sets: (t0) => serverSets(t0 + 40, '999') }));
  assert.equal(r.match, false);
  assert.equal(status(r, 'identity.match'), 'differs');
  assert.equal(fix(r, 'identity.match'), 'Copy the value unchanged');
});

test('written by a script differs, naming the script', () => {
  const r = identityReport(journey({ sets: (t0) => scriptWrites(t0 + 744, `_dyid_server=${DYID}; max-age=${YEAR_S}; domain=.example.com; path=/; secure`, `${SITE}/:97:14`) }));
  assert.equal(status(r, 'identity.server'), 'differs');
  assert.equal(detail(r, 'identity.server'), 'Written by an inline script (line 97) at +744 ms, not by a Set-Cookie header');
  assert.equal(fix(r, 'identity.server'), "Set it in the server's Set-Cookie header");
  assert.equal(r.dyidServerBy, 'written by an inline script (line 97)');
});

test('set by the server and also written back by the page\u2019s API code (as Choose asks) passes, naming both', () => {
  const r = identityReport(journey({ sets: (t0) => [...serverSets(t0 + 40), ...scriptWrites(t0 + 744, `_dyid_server=${DYID}; max-age=${YEAR_S}; path=/`, `${SITE}/:97:14`)] }));
  assert.equal(status(r, 'identity.server'), 'ok');
  assert.equal(detail(r, 'identity.server'), 'Set-Cookie at +40 ms. Also written by an inline script (line 97) at +744 ms');
});

test("set before watching began, or by something the log can't see, is unknown", () => {
  const before = identityReport(journey({ sets: () => [], cookies: [cookie('_dyid', DYID), cookie('_dyid_server', DYID)] }));
  assert.equal(status(before, 'identity.server'), 'unknown');
  assert.match(detail(before, 'identity.server'), /Not set while watching/);
  assert.equal(status(before, 'identity.every-load'), 'differs');
  assert.equal(detail(before, 'identity.every-load'), '0 of 2 loads. Both page requests sent _dyid_server and no response set it again, so its year never restarts');

  const unseen: LogEntry = { k: 'cookie-change', t: T0 + 50, removed: false, cause: 'explicit', cookie: cookie('_dyid_server', DYID) };
  const r = identityReport(journey({ sets: (t0) => (t0 === T0 ? [unseen] : []), cookies: [cookie('_dyid', DYID)] }));
  assert.equal(r.dyidServerBy, "set by something the log didn't see");
  assert.equal(status(r, 'identity.server'), 'unknown');
  assert.match(detail(r, 'identity.server'), /no Set-Cookie header or script write was seen/);
});

test('a short life or a session cookie differs; a long life left is enough when the set was not seen', () => {
  const month = identityReport(journey({ sets: (t0) => serverSets(t0 + 40, DYID, 'Max-Age=2592000; Domain=.example.com; Path=/; Secure') }));
  assert.equal(status(month, 'identity.expiry'), 'differs');
  assert.equal(detail(month, 'identity.expiry'), '30 days, well under a year');
  assert.equal(fix(month, 'identity.expiry'), 'Use a max-age of about 1 year');

  const session = identityReport(journey({ sets: (t0) => serverSets(t0 + 40, DYID, 'Domain=.example.com; Path=/; Secure') }));
  assert.equal(status(session, 'identity.expiry'), 'differs');

  const unseenLong = identityReport(journey({ sets: () => [], cookies: [cookie('_dyid', DYID), cookie('_dyid_server', DYID)] }));
  assert.equal(status(unseenLong, 'identity.expiry'), 'ok');
  assert.match(detail(unseenLong, 'identity.expiry'), /days left$/);

  const unseenShort = identityReport(journey({ sets: () => [], cookies: [cookie('_dyid', DYID), cookie('_dyid_server', DYID, { expirationDate: (T0 + 100 * DAY) / 1000 })] }));
  assert.equal(status(unseenShort, 'identity.expiry'), 'unknown');
});

test('a cookie for one host or one path differs; localhost is fine host-only', () => {
  const host = identityReport(journey({ sets: (t0) => serverSets(t0 + 40, DYID, `Max-Age=${YEAR_S}; Path=/; Secure`) }));
  assert.equal(status(host, 'identity.scope'), 'differs');
  assert.equal(detail(host, 'identity.scope'), "www.example.com only, path /, so other subdomains can't read it");
  assert.equal(fix(host, 'identity.scope'), 'Set Domain to the root domain, such as .example.com, and Path to /');

  const path = identityReport(journey({ sets: (t0) => serverSets(t0 + 40, DYID, `Max-Age=${YEAR_S}; Domain=.example.com; Path=/shop; Secure`) }));
  assert.equal(status(path, 'identity.scope'), 'differs');

  const local = 'http://localhost:8080/';
  const r = identityReport(journey({
    loads: [{ url: local }],
    sets: (t0) => serverSets(t0 + 40, DYID, `Max-Age=${YEAR_S}; Path=/`, local).map((e) => (e.k === 'cookie-change' ? { ...e, cookie: { ...e.cookie, domain: 'localhost' } } : e)),
  }));
  assert.equal(r.site, 'localhost');
  assert.equal(status(r, 'identity.scope'), 'ok');
  assert.equal(status(r, 'identity.secure'), 'differs');
  assert.equal(fix(r, 'identity.secure'), 'Add Secure to the Set-Cookie header');
});

test('set on some loads only differs; a first visit with no ID yet is not counted', () => {
  const some = identityReport(journey({ sets: (t0) => (t0 === T0 ? serverSets(t0 + 40) : []) }));
  assert.equal(status(some, 'identity.every-load'), 'differs');
  assert.equal(detail(some, 'identity.every-load'), '1 of 2 loads. On the other, the page request sent _dyid_server and no response set it again, so its year never restarts');

  const firstVisit = identityReport(journey({ loads: [{ sent: [] }, {}], sets: (t0) => (t0 === T0 ? [] : serverSets(t0 + 40)) }));
  assert.equal(status(firstVisit, 'identity.every-load'), 'ok');
  assert.equal(detail(firstVisit, 'identity.every-load'), '1 of 1 load');
});

test('a load Chrome replaced before the page arrived is not a load', () => {
  const replaced = load({ t0: LOAD2 - 70, watcher: false, files: [], sent: ['_dyid'] })[0];
  const r = identityReport([...journey(), replaced]);
  assert.equal(r.loads, 2);
  assert.equal(detail(r, 'identity.every-load'), '2 of 2 loads');
});

test('opting out: removed passes, still there after a load differs, not yet tested is unknown', () => {
  const optOut = (t: number): LogEntry => note(t, 'consent-changed', { value: { accepted: false } });
  const third = [{}, {}, { consentValue: { accepted: false } }];

  const removed = identityReport(journey({
    loads: third,
    sets: (t0) => (t0 === T0 ? serverSets(t0 + 40) : t0 === LOAD2 ? [] : serverSets(t0 + 40, '', 'Max-Age=0; Domain=.example.com; Path=/; Secure')),
    extra: [optOut(LOAD2 + 5 * S)],
  }));
  assert.equal(status(removed, 'identity.opt-out'), 'ok');
  assert.equal(status(removed, 'identity.present'), 'na');
  // Gone after the opt-out: the cookie checks judge it as it was just before, and say when.
  assert.ok(removed.before && removed.before.dyidServer);
  assert.equal(status(removed, 'identity.server'), 'ok');
  assert.equal(status(removed, 'identity.match'), 'ok');
  assert.equal(removed.dyidServer, null);

  // Removed, then written again on a later load with _dyid gone: still one row per check, the
  // cookie as it was before the opt-out, and the opt-out's row last.
  const again = identityReport(journey({
    loads: [{}, {}, { consentValue: { accepted: false } }, { consentValue: { accepted: false } }],
    sets: (t0) => (t0 === T0 || t0 === LOAD2 + 120 * S ? serverSets(t0 + 40) : t0 === LOAD2 ? [] : serverSets(t0 + 40, '', 'Max-Age=0; Domain=.example.com; Path=/; Secure')),
    extra: [optOut(LOAD2 + 5 * S), { ...cookieChange(LOAD2 + 61 * S, '_dyid', DYID, 0), removed: true } as LogEntry],
  }));
  const ids = again.checks.map((c) => c.id);
  assert.ok(again.before, 'judged as before the opt-out');
  assert.deepEqual(ids, [...new Set(ids)]);
  assert.equal(ids.at(-1), 'identity.opt-out');
  assert.equal(status(again, 'identity.match'), 'ok');

  const stayed = identityReport(journey({ loads: third, extra: [optOut(LOAD2 + 5 * S)] }));
  assert.equal(status(stayed, 'identity.opt-out'), 'differs');
  assert.equal(detail(stayed, 'identity.opt-out'), 'Written again by Set-Cookie at +40 ms on the first load after opting out, while accepted was false, and still there 1 page load after opting out');
  assert.equal(fix(stayed, 'identity.opt-out'), 'Expire _dyid_server when consent is withdrawn, and write it only while consent is given');
  // Nothing set it again: only still there.
  const kept = identityReport(journey({ loads: third, sets: (t0) => (t0 === T0 ? serverSets(t0 + 40) : []), extra: [optOut(LOAD2 + 5 * S)] }));
  assert.equal(detail(kept, 'identity.opt-out'), 'Still there 1 page load after opting out');
  assert.equal(fix(kept, 'identity.opt-out'), "Expire _dyid_server when consent is withdrawn. The QA journey's consent step tests this");

  const waiting = identityReport(journey({ extra: [optOut(LOAD2 + 5 * S)] }));
  assert.equal(status(waiting, 'identity.opt-out'), 'unknown');
  assert.match(detail(waiting, 'identity.opt-out'), /load another page/);
});

test('consent set as DY says passes; not used means no consent checks', () => {
  const r = identityReport(journey());
  assert.equal(r.consent.used, true);
  assert.deepEqual(r.consent.value, { accepted: true });
  assert.equal(r.consent.by, 'by an inline script (line 11)');
  assert.deepEqual(r.consent.checks.map((c) => [c.id, c.status]), [['consent.value', 'ok'], ['consent.timing', 'ok'], ['consent.wait', 'ok']]);
  assert.equal(detail(r, 'consent.timing'), 'Set at +15 ms, before api_static.js ran at +130 ms, on all 2 loads.');

  const unused = identityReport(journey({ loads: [{ consentAt: null }, { consentAt: null }] }));
  assert.equal(unused.consent.used, false);
  assert.deepEqual(unused.consent.checks, []);
});

test('consent with no true or false, or set after api_static.js, differs', () => {
  const vague = identityReport(journey({ loads: [{ consentValue: { accepted: 'yes' } }, { consentValue: { accepted: 'yes' } }] }));
  assert.equal(status(vague, 'consent.value'), 'differs');
  assert.equal(fix(vague, 'consent.value'), 'Set it above the DY scripts, from the choice the consent tool has stored');

  const late = identityReport(journey({ loads: [{}, { consentAt: 200 }] }));
  assert.equal(status(late, 'consent.timing'), 'differs');
  assert.equal(detail(late, 'consent.timing'), 'Not set before api_static.js ran on 1 of 2 loads: set at +200 ms, after it ran at +130 ms.');
});

test('DY cookies written while accepted is false differ, by server or by script', () => {
  const no = { consentValue: { accepted: false } };
  const server = identityReport(journey({ loads: [no, no] }));
  assert.equal(status(server, 'consent.wait'), 'differs');
  assert.equal(detail(server, 'consent.wait'), 'The server set _dyid_server while accepted was false.');
  assert.equal(fix(server, 'consent.wait'), 'Write _dyid_server only after consent');

  const script = identityReport(journey({
    loads: [no, no],
    sets: (t0) => scriptWrites(t0 + 140, `_dyid=${DYID}; max-age=2592000; domain=.example.com; path=/; secure`, `${STAT}:1:2000`),
    cookies: [cookie('_dyid', DYID)],
  }));
  assert.equal(status(script, 'consent.wait'), 'differs');
  assert.equal(detail(script, 'consent.wait'), "DY's script wrote _dyid while accepted was false.");
  assert.equal(fix(script, 'consent.wait'), "Check Active Cookie Consent is on for this section in DY's admin: DY ignores this value until it is");
  assert.equal(script.dyidBy, "set by DY's script");
});

test('other DY storage lists cookies and storage keys, not the two IDs', () => {
  const r = identityReport(journey());
  assert.deepEqual(r.storage.map((s) => [s.name, s.where, s.expires]), [
    ['_dyjsession', 'cookie', 'session'],
    ['_dy_device', 'local storage', 'none'],
    ['_dyaud_sess', 'session storage', 'tab close'],
  ]);
});

test('the cookies now are the last snapshot plus every change after it', () => {
  const log: LogEntry[] = [
    snapshot(T0, [cookie('_dyid', 'a'), cookie('_dy_soct', 'x')]),
    { k: 'cookie-change', t: T0 + 1, removed: true, cause: 'explicit', cookie: cookie('_dy_soct', 'x') },
    { k: 'cookie-change', t: T0 + 2, removed: false, cause: 'explicit', cookie: cookie('_dyid', 'b') },
  ];
  assert.deepEqual(currentCookies(log).map((c) => [c.name, c.value]), [['_dyid', 'b']]);
});

test("a change that matches a Set-Cookie isn't counted twice", () => {
  const events = cookieEvents(groupByPage([...load(), ...serverSets(T0 + 40)])).filter((x) => x.name === '_dyid_server');
  assert.deepEqual(events.map((x) => x.how), ['server']);
  assert.equal(events[0].maxAge, YEAR_S);
  assert.equal(events[0].load, 0);
  assert.equal(events[0].at, 40);
  assert.ok(DYN);
});

// ---- Consent that changes on the page, and DY's copies of the IDs in local storage ----------

/** A consent tool changing accepted in place, at ms from the load's start. */
const flip = (ms: number, value = true, by = 'https://cdn.consent.example/banner.js:1:500') => (t0: number): LogEntry =>
  note(t0 + ms, 'consent-changed', { value: { accepted: value }, how: 'in place', by: [by] });

test('consent a consent tool changes after DY starts shows the latest value and when it changed', () => {
  const later = { consentValue: { accepted: false }, extra: [flip(160)] };
  const r = identityReport(journey({ loads: [later, later] }));
  assert.deepEqual(r.consent.value, { accepted: true });
  assert.equal(r.consent.by, 'by banner.js from cdn.consent.example (line 1)');
  assert.deepEqual(r.consent.steps.map((s) => [s.accepted, s.at, s.how, s.afterStatic]), [[false, 15, 'set', false], [true, 160, 'in place', true]]);
  assert.equal(consentStory(r.consent.steps),
    'On the last load: false at +15 ms by an inline script (line 11); then true at +160 ms by banner.js from cdn.consent.example (line 1), after api_static.js ran.');
  assert.equal(detail(r, 'consent.value'), 'accepted is true');
  assert.equal(status(r, 'consent.timing'), 'ok');
  assert.equal(detail(r, 'consent.timing'),
    'Set at +15 ms, before api_static.js ran at +130 ms, on all 2 loads. On every load it then changed to true after api_static.js ran (at +160 ms on the last).');
  // Starting each load on false until the stored choice is read is not opting out.
  assert.equal(detail(r, 'identity.opt-out'), 'Not tested yet');

  const before = identityReport(journey({ loads: [{}, { consentValue: { accepted: false }, extra: [flip(60)] }] }));
  assert.equal(consentStory(before.consent.steps), 'On the last load: false at +15 ms by an inline script (line 11); then true at +60 ms by banner.js from cdn.consent.example (line 1).');
  assert.equal(detail(before, 'consent.timing'), 'Set at +15 ms, before api_static.js ran at +130 ms, on all 2 loads.');

  const once = identityReport(journey());
  assert.equal(consentStory(once.consent.steps), null);
});

test('DY cookie writes are judged by the consent at that moment, and not while a change may have happened unseen', () => {
  const later = { consentValue: { accepted: false }, extra: [flip(160)] };
  const writes = (ms: number) => (t0: number) => scriptWrites(t0 + ms, `_dyid=${DYID}; max-age=2592000; domain=.example.com; path=/; secure`, `${STAT}:1:2000`);
  const opts = { cookies: [cookie('_dyid', DYID)] };
  const after = identityReport(journey({ ...opts, loads: [later, later], sets: writes(170) }));
  assert.equal(status(after, 'consent.wait'), 'ok');
  const early = identityReport(journey({ ...opts, loads: [later, later], sets: writes(140) }));
  assert.equal(detail(early, 'consent.wait'), "DY's script wrote _dyid while accepted was false.");

  // Found by the watcher's look at +200 ms, last look at +100 ms: a write at +140 ms can't be judged.
  const seen = (t0: number): LogEntry => note(t0 + 200, 'consent-changed', { value: { accepted: true }, how: 'seen', since: t0 + 100 });
  const unseen = { consentValue: { accepted: false }, extra: [seen] };
  const r = identityReport(journey({ ...opts, loads: [unseen, unseen], sets: writes(140) }));
  assert.equal(status(r, 'consent.wait'), 'unknown');
  assert.equal(consentStory(r.consent.steps), 'On the last load: false at +15 ms by an inline script (line 11); then true, seen at +200 ms.');
});

test("DY's cookie writes a moment before accepted turns true came with the consent; start-up writes don't", () => {
  const dyo = (ms: number) => (t0: number): LogEntry => note(t0 + ms, 'consent-changed', { value: { accepted: true }, how: 'DYO.ActiveConsent.updateConsentAcceptedStatus', by: [`${SITE}/:40:9`] });
  const writes = (ms: number) => (t0: number) => scriptWrites(t0 + ms, `_dyid=${DYID}; max-age=2592000; domain=.example.com; path=/; secure`, `${STAT}:1:2000`);
  const opts = { cookies: [cookie('_dyid', DYID)] };
  // False from +15 ms. The visitor accepts later: DY writes _dyid at +1,300 ms, 2 ms before the page's value turns true.
  const accepted = identityReport(journey({ ...opts, loads: [{ consentValue: { accepted: false }, extra: [dyo(1302)] }], sets: writes(1300) }));
  assert.equal(status(accepted, 'consent.wait'), 'ok');
  assert.equal(detail(accepted, 'consent.wait'),
    "DY's script wrote _dyid 2 ms before accepted turned true, so with the visitor's consent (a consent tool can tell DY's script before it updates the page's value). None were written while it was false before that.");

  // As DY's script starts (api_static.js ran at +130 ms), a write waits for nothing, however soon the value turns true.
  const startup = identityReport(journey({ ...opts, loads: [{ consentValue: { accepted: false }, extra: [dyo(142)] }], sets: writes(140) }));
  assert.equal(status(startup, 'consent.wait'), 'differs');
  // Too long before the value turns true.
  const long = identityReport(journey({ ...opts, loads: [{ consentValue: { accepted: false }, extra: [dyo(1500)] }], sets: writes(1300) }));
  assert.equal(status(long, 'consent.wait'), 'differs');
});

test("DY's own consent call is a change too; a visit that ends opted out after accepting is an opt-out", () => {
  const dyo = (t0: number): LogEntry => note(t0 + 160, 'consent-changed', { value: { accepted: true }, how: 'DYO.ActiveConsent.updateConsentAcceptedStatus', by: [`${SITE}/:40:9`] });
  const r = identityReport(journey({ loads: [{ consentValue: { accepted: false }, extra: [dyo] }] }));
  assert.equal(consentStory(r.consent.steps),
    'On the last load: false at +15 ms by an inline script (line 11); then true at +160 ms through DYO.ActiveConsent.updateConsentAcceptedStatus by an inline script (line 40), after api_static.js ran.');

  const out = identityReport(journey({ loads: [{}, { consentValue: { accepted: false } }, { consentValue: { accepted: false } }] }));
  assert.equal(status(out, 'identity.opt-out'), 'differs');
  // Accepting again later still leaves the withdrawal in between to judge: here the server set it
  // again while accepted was false.
  const back = identityReport(journey({ loads: [{}, { consentValue: { accepted: false } }, {}] }));
  assert.equal(status(back, 'identity.opt-out'), 'differs');
  assert.equal(detail(back, 'identity.opt-out'),
    'Written again by Set-Cookie at +40 ms on the first load after opting out, while accepted was false, and still there 1 page load after opting out. Consent was given again 60 s later');
  // A false that lasts a moment before the page reads the stored choice is no withdrawal.
  const flicker = identityReport(journey({ loads: [{}, { consentValue: { accepted: false }, extra: [(t0: number) => note(t0 + 900, 'consent-changed', { value: { accepted: true }, how: 'in place', by: [`${SITE}/consent.js:1:1`] })] }] }));
  assert.equal(detail(flicker, 'identity.opt-out'), 'Not tested yet');
});

test("DY's copy of _dyid in local storage shows with the cookie, not in other storage", () => {
  const kept = (ids?: Record<string, string>) => identityReport(journey({ loads: [{}, { storage: { local: ['_dyid', '_dy_device'], session: [], ids } }] }));
  const same = kept({ _dyid: DYID });
  assert.deepEqual(same.local, { _dyid: { value: DYID, same: true } });
  assert.deepEqual(same.storage.filter((s) => s.where === 'local storage').map((s) => s.name), ['_dy_device']);
  assert.deepEqual(kept({ _dyid: '{"v":"999999999999","ttl":1}' }).local._dyid, { value: '999999999999', same: false });
  assert.deepEqual(kept().local._dyid, { value: null, same: null });
  assert.deepEqual(identityReport(journey()).local, {});
  // DY stored it after the load event: the second look, two seconds later, has it.
  const later = identityReport(journey({ extra: [note(LOAD2 + 2600, 'storage', { storage: { local: ['_dyid'], session: [], ids: { _dyid: DYID } } })] }));
  assert.deepEqual(later.local._dyid, { value: DYID, same: true });
});

test('a server set a moment before the page turns consent true answered a visitor who had consented', () => {
  // The page sets false at +15 ms until its consent tool reads the stored choice and turns it true
  // at +30 ms; a request the page sent meanwhile (a look-ahead fetch) got _dyid_server back at +29 ms.
  const tool = (t0: number): LogEntry => note(t0 + 30, 'consent-changed', { value: { accepted: true }, how: 'in place', by: [`${SITE}/consent.js:1:1`] });
  const loads = [{}, { consentValue: { accepted: false }, extra: [tool] }];
  const r = identityReport(journey({ loads, sets: (t0) => (t0 === T0 ? serverSets(t0 + 40) : serverSets(t0 + 29)) }));
  assert.equal(status(r, 'consent.wait'), 'ok');
  assert.equal(detail(r, 'consent.wait'), "The server set _dyid_server 1 ms before accepted turned true, while the page's consent tool was still reading the visitor's choice, so with their consent. None were written while it was false before that.");
  // Set while the value stayed false, it differs as before.
  const late = identityReport(journey({ loads: [{}, { consentValue: { accepted: false }, extra: [(t0: number) => note(t0 + 900, 'consent-changed', { value: { accepted: true }, how: 'in place', by: [`${SITE}/consent.js:1:1`] })] }], sets: (t0) => (t0 === T0 ? serverSets(t0 + 40) : serverSets(t0 + 29)) }));
  assert.equal(status(late, 'consent.wait'), 'differs');
});

test('a cookie read that came back empty while the site had DY cookies is left out', () => {
  // Chrome reported both set, and the page requests sent them, but every read came back empty
  // (another cookie store, such as an incognito window's).
  const log = [
    ...load({ t0: T0, sent: [] }),
    ...serverSets(T0 + 40),
    { k: 'cookie-change', t: T0 + 41, cookie: cookie('_dyid', DYID), removed: false, cause: 'explicit' } as LogEntry,
    snapshot(T0 + 600, []),
    ...load({ t0: LOAD2, sent: ['_dyid', '_dyid_server'] }),
    ...serverSets(LOAD2 + 40),
    snapshot(LOAD2 + 600, []),
  ];
  const r = identityReport(log);
  assert.equal(r.cookiesUnread, true);
  assert.equal(r.dyidServer?.value, DYID);
  assert.equal(status(r, 'identity.match'), 'ok');
  // An empty read with nothing to contradict it still counts: no cookies.
  const none = identityReport([...load({ t0: T0, sent: [] }), snapshot(T0 + 600, [])]);
  assert.equal(none.cookiesUnread, false);
  assert.equal(none.dyidServer, null);
  // A read that sees them again ends it.
  assert.equal(identityReport([...log, snapshot(LOAD2 + 4600, [cookie('_dyid', DYID), cookie('_dyid_server', DYID)])]).cookiesUnread, false);
});

// ---- The visitor's _dyid for DY's API logs (Oscar, 2026-12-14) --------------------------------

test('the dyid to filter DY’s logs by is the _dyid cookie, even when no API call sent one', () => {
  const v = visitorDyidAt(journey(), LOAD2 + 5 * S);
  assert.equal(v.dyid, DYID);
  assert.equal(v.unread, false);
});

test('a _dyid set after the click is still the one to filter by', () => {
  const log: LogEntry[] = [...load({ consentValue: { accepted: false } }), snapshot(T0 + 1, []), cookieChange(T0 + 9 * S, '_dyid', 'later', YEAR_S)];
  assert.equal(visitorDyidAt(log, T0 + 2 * S).dyid, 'later');
});

test('a read from another cookie store doesn’t give an old visit’s _dyid', () => {
  const log: LogEntry[] = [...load(), cookieChange(T0 + 50, '_dyid', 'new', YEAR_S), snapshot(T0 + 2 * S, [cookie('_dyid', 'old')])];
  assert.equal(visitorDyidAt(log, T0 + 3 * S).dyid, 'new');
});

test('no _dyid is expected only with Active Cookie Consent on and no consent', () => {
  const noCookies = (consent: boolean | null, acc: boolean | null): LogEntry[] => [
    ...load({ consentValue: consent === null ? undefined : { accepted: consent }, consentAt: consent === null ? null : undefined }),
    snapshot(T0 + 1, [cookie('_dy_soct', 'x')]),
    ...(acc === null ? [] : [note(T0 + 600, 'objects', { hasDY: true, hasDYO: true, dyKeys: [], globals: [], activeConsent: acc })]),
  ];
  const at = (consent: boolean | null, acc: boolean | null) => noDyidText(visitorDyidAt(noCookies(consent, acc), T0 + S)).status;
  assert.equal(at(false, true), 'na');
  assert.equal(at(null, true), 'na');
  assert.equal(at(true, true), 'differs');
  assert.equal(at(false, false), 'differs');
  assert.equal(at(null, null), 'differs');
  assert.equal(at(false, null), 'unknown');
  assert.match(noDyidText(visitorDyidAt(noCookies(true, true), T0 + S)).text, /though the visitor consented/);
});

test('no cookie read at all says so rather than flagging the site', () => {
  const v = visitorDyidAt(load(), T0 + S);
  assert.equal(v.dyid, null);
  assert.equal(noDyidText(v).status, 'unknown');
});

// ---- _dyid through the visit (0.7.41) ----------------------------------------------------------

const gone = (t: number): LogEntry => ({ ...(cookieChange(t, '_dyid', DYID, YEAR_S) as Extract<LogEntry, { k: 'cookie-change' }>), removed: true, cause: 'expired_overwrite' });

test('_dyid stays the same all visit: one value, deleted only on an opt-out, never by a consent flip', () => {
  const steady = identityReport(journey({ extra: [cookieChange(T0 + 200, '_dyid', DYID, YEAR_S), cookieChange(LOAD2 + 200, '_dyid', DYID, YEAR_S)] }));
  assert.deepEqual([status(steady, 'identity.stable'), detail(steady, 'identity.stable')], ['ok', `One value all visit (…${DYID.slice(-6)}), written 2 times, never deleted.`]);

  // Another value with no opt-out before it: one visitor, two IDs.
  const changed = identityReport(journey({ extra: [cookieChange(T0 + 200, '_dyid', DYID, YEAR_S), cookieChange(LOAD2 + 200, '_dyid', '9999999999999999999', YEAR_S)] }));
  assert.equal(status(changed, 'identity.stable'), 'differs');
  assert.match(detail(changed, 'identity.stable'), /^_dyid changed from …\w{6} to …999999 at \+200 ms on \/, and the visitor hadn’t opted out: one visitor, two IDs\.$/);

  // The page turns consent off and back on by itself: DY deletes _dyid, then writes it back.
  const flipped = identityReport(journey({ loads: [{}, { extra: [flip(300, false), flip(800, true)] }], extra: [cookieChange(T0 + 200, '_dyid', DYID, YEAR_S), gone(LOAD2 + 301), cookieChange(LOAD2 + 820, '_dyid', DYID, YEAR_S)] }));
  assert.equal(status(flipped, 'identity.stable'), 'differs');
  assert.equal(detail(flipped, 'identity.stable'), 'The page set DY.userActiveConsent to accepted: false at +300 ms on / (by banner.js from cdn.consent.example (line 1)), and back to true 500 ms later, with no click, so DY deleted _dyid. DY wrote it back 519 ms later with the same value.');
  assert.match(fix(flipped, 'identity.stable') ?? '', /^Set DY\.userActiveConsent once per page/);

  // The visitor opts out (a click, then false): as expected.
  const optOut = identityReport(journey({ loads: [{}, { extra: [(t0) => note(t0 + 250, 'user-click', { selector: '#reject', tag: 'button', text: 'Reject all' }), flip(300, false)] }], extra: [cookieChange(T0 + 200, '_dyid', DYID, YEAR_S), gone(LOAD2 + 301)] }));
  assert.equal(status(optOut, 'identity.stable'), 'ok');
  assert.match(detail(optOut, 'identity.stable'), /deleted only when the visitor opted out\.$/);

  // Deleted with consent still true.
  const lost = identityReport(journey({ extra: [cookieChange(T0 + 200, '_dyid', DYID, YEAR_S), gone(LOAD2 + 400)] }));
  assert.equal(status(lost, 'identity.stable'), 'differs');
  assert.match(detail(lost, 'identity.stable'), /^_dyid was deleted at \+400 ms on \/, and the visitor hadn’t opted out\.$/);
});
