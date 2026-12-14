import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dashboardReport, differingIn, type Answer } from '../src/checks/dashboard.ts';
import { reportsOf } from '../src/checks/findings.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { choose, cookie, DYID, load, note, req, SECTION, snapshot, STAT, T0 } from './fixtures.ts';
import { ADD, journey, LINE, MINUTE, shopLoad, SYNC } from './journey.ts';

const upTo = (ms: number) => journey().filter((e) => e.t < T0 + ms);
const dash = (log: LogEntry[]) => dashboardReport(reportsOf(log));
const byId = (answers: Answer[]) => Object.fromEntries(answers.map((a) => [a.id, a]));
const rows = (b: { rows: Array<{ label: string; value: string; check: { status: string; text: string } | null }> } | null) =>
  (b?.rows ?? []).map((r) => [r.label, r.value, r.check?.status ?? null]);

test('before any page load: every answer is not known yet', () => {
  const d = dash([]);
  assert.deepEqual(d.answers.map((a) => a.question), ['Is DY installed?', 'Does DY know this page?', 'Is it tracking?', 'Is it personalising?', 'Is anything broken?']);
  assert.deepEqual(d.answers.map((a) => a.status), ['unknown', 'unknown', 'unknown', 'unknown', 'unknown']);
  const a = byId(d.answers);
  assert.equal(a.broken.answer, 'Not known yet');
  assert.equal(a.broken.sub, 'No page load watched yet');
  assert.equal(a.personalising.sub, 'Waiting for DY’s script or a Choose call');
  assert.deepEqual([d.body, d.purchase, d.identity], [null, null, null]);
});

test('the home page: five answers, the home body and the identity card', () => {
  const d = dash(upTo(1 * MINUTE));
  assert.equal(d.type, 'HOMEPAGE');
  assert.equal(d.url, 'https://www.example.com/');
  assert.deepEqual(d.counts, { events: 2, api: 0, errors: 0 });
  assert.deepEqual(d.context, { at: 20, inHtml: false, status: 'ok', text: 'once, before the scripts' });
  const a = byId(d.answers);
  assert.deepEqual([a.installed.answer, a.installed.status], ['Both scripts loaded', 'ok']);
  assert.match(a.installed.sub, /^api_dynamic \d+ ms · api_static \d+ ms · /);
  assert.deepEqual([a.knows.answer, a.knows.sub, a.knows.status], ['HOMEPAGE', 'Set once, before the scripts', 'ok']);
  assert.deepEqual([a.tracking.answer, a.tracking.sub, a.tracking.status], ['Page view and 1 event', 'Sync Cart', 'ok']);
  assert.deepEqual([a.personalising.answer, a.personalising.sub, a.personalising.status, a.personalising.page], ['No campaigns served yet', 'Setup found: script only', 'unknown', 'experiences']);
  assert.deepEqual([a.broken.answer, a.broken.status], ['Nothing broken seen', 'ok']);
  assert.equal(d.body?.title, 'On this home page');
  assert.deepEqual(rows(d.body), [
    ['Context data', 'None', 'ok'],
    ['Page view', '1 uia page view', 'ok'],
    ['Campaigns', '0 campaigns served', null],
  ]);
  assert.equal(d.purchase, null);
  assert.deepEqual(d.identity, { status: 'ok', title: '_dyid matches _dyid_server', value: DYID, sub: '365 days left · set by the server on this load' });
});

test('a product page: the first Add to Cart is shown, and a later one with another SKU differs', () => {
  const log = [...upTo(2 * MINUTE), ...shopLoad(2 * MINUTE, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [
    SYNC([]),
    [1500, 'Add to Cart', ADD('SKU-1', [LINE('SKU-1')])],
    [2500, 'Add to Cart', ADD('SKU-2', [LINE('SKU-1'), LINE('SKU-2')])],
  ])];
  const d = dash(log);
  const a = byId(d.answers);
  assert.equal(a.knows.answer, 'PRODUCT · SKU-1');
  assert.equal(a.knows.status, 'differs');
  assert.match(a.knows.sub, /^Differs: Same SKU as the Add to Cart on this page\. 1 of 2 Add to Cart events sent productId SKU-2/);
  assert.deepEqual([a.tracking.answer, a.tracking.status], ['Page view and 3 events', 'differs']);
  assert.equal(a.tracking.sub, 'Differs: Add to Cart: productId "SKU-2". The context says SKU-1');
  assert.equal(d.body?.title, 'On this product page');
  assert.deepEqual(rows(d.body), [
    ['Add to Cart', 'productId SKU-1', 'ok'],
    ['Value', '25', 'ok'],
    ['Category', 'Women › Dresses', null],
  ]);
  assert.equal(d.body?.rows[0].note, '2 Add to Cart events on this page, the first shown; 1 more differs');
});

test('a product page before its Add to Cart says what to do', () => {
  const d = dash(shopLoad(0, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [SYNC([])]));
  assert.deepEqual(rows(d.body)[0], ['Add to Cart', 'None on this page yet', null]);
  assert.deepEqual(rows(d.body)[1], ['Category', 'Not reached from a category page', null]);
});

test('the cart page judges its context against Sync Cart', () => {
  const d = dash(upTo(4 * MINUTE));
  const a = byId(d.answers);
  assert.deepEqual([a.knows.answer, a.knows.sub, a.knows.status], ['CART · 1 SKU', '1 SKU, the same as Sync Cart', 'ok']);
  assert.equal(d.body?.title, 'On this cart page');
  assert.deepEqual(rows(d.body), [
    ['Cart context', 'SKU-1', 'ok'],
    ['Sync Cart', '1 item', null],
    ['Added in this visit', '1 Add to Cart event', null],
  ]);
});

test('a Purchase leads, with its transaction ID marked for masking', () => {
  const d = dash(upTo(5 * MINUTE));
  assert.equal(d.type, 'OTHER');
  assert.equal(d.purchase?.title, 'Purchase on this page');
  assert.equal(d.purchase?.aside, 'checked DY against DY');
  assert.deepEqual(rows(d.purchase), [
    ['Value', '25', 'ok'],
    ['Currency', '"GBP"', 'ok'],
    ['Cart', '1 line', 'ok'],
    ['Transaction ID', '"ORDER-1001"', 'ok'],
  ]);
  assert.equal(d.purchase?.rows[2].check?.text, 'The SKU matches an Add to Cart or an earlier cart');
  assert.equal(d.purchase?.rows[3].secret, true);
  assert.equal(d.body?.title, 'On this page');
  assert.equal(byId(d.answers).tracking.sub, 'Sync Cart, Purchase');
});

test('an error from DY’s code is broken, named with its file', () => {
  const log = [...upTo(1 * MINUTE), note(T0 + 700, 'console', { level: 'error', message: 'TypeError: x is undefined', frames: [`${STAT}:3:9`], by: 'stack' })];
  const d = dash(log);
  const a = byId(d.answers);
  assert.deepEqual([a.broken.answer, a.broken.sub, a.broken.status], ['1 error from DY', 'TypeError: x is undefined (api_static.js)', 'differs']);
  assert.equal(d.counts.errors, 1);
});

test('a policy that blocks DY is broken even when no request shows it', () => {
  const log = upTo(1 * MINUTE).map((e) => (e.k === 'page' ? { ...e, csp: { enforce: ["connect-src 'self'"], report: [] } } : e));
  const a = byId(dash(log).answers);
  assert.equal(a.broken.answer, 'The page’s Content Security Policy blocks DY');
  assert.equal(a.broken.status, 'differs');
  assert.match(a.broken.sub, /^connect-src doesn’t allow async-px-eu\.dynamicyield\.com, /);
});

test('the identity card says when _dyid_server is missing', () => {
  const log = upTo(1 * MINUTE)
    .filter((e) => e.k !== 'site-set-cookie' && e.k !== 'cookies' && !(e.k === 'cookie-change' && e.cookie.name === '_dyid_server'))
    .concat(snapshot(T0 + 700, [cookie('_dyid', DYID)]));
  const d = dash(log);
  assert.equal(d.identity?.title, '_dyid_server isn’t set');
  assert.equal(d.identity?.status, 'differs');
  assert.equal(d.identity?.value, DYID);
});

// ---- Home from 0.7.25: the implementation in four answers, one verdict, this page a line each ----

const objects = (activeConsent: boolean | null, at = T0 + 600): LogEntry => note(at, 'objects', { hasDY: true, hasDYO: true, dyKeys: [], globals: [], activeConsent });
const tilesOf = (d: ReturnType<typeof dash>) => Object.fromEntries(d.tiles.map((t) => [t.id, t]));
const linesOf = (d: ReturnType<typeof dash>) => Object.fromEntries(d.lines.map((l) => [l.id, l]));
/** DY's script's first request: noConsent=true when it started without the visitor's consent. */
const stRequest = (t: number, noConsent: boolean): LogEntry =>
  req(t, `https://st-eu.dynamicyield.com/st?sec=${SECTION}${noConsent ? '&noConsent=true' : ''}`, { params: noConsent ? { noConsent: 'true' } : {}, status: 200, tEnd: t + 50 });
const noPageView = (log: LogEntry[]) => log.filter((e) => !(e.k === 'dy' && e.url.includes('/uia')));

test('Home before any page load: four answers with a dash, no verdict, five lines', () => {
  const d = dash([]);
  assert.deepEqual(d.tiles.map((t) => [t.id, t.label, t.value, t.raw, t.status]), [
    ['scripts', 'DY scripts', '–', null, 'unknown'],
    ['type', 'Type', '–', null, null],
    ['active-consent', 'Active Consent', '–', null, null],
    ['visitor', 'Visitor consent', '–', null, 'unknown'],
  ]);
  assert.equal(d.verdict, null);
  assert.deepEqual(d.lines.map((l) => l.topic), ['Context', 'Tracking', 'Campaigns', 'Identity', 'Errors']);
  assert.ok(d.lines.every((l) => l.note === null && l.status !== 'differs'));
});

test('Home on a script-only site: scripts loaded from the head, Active Consent on, the visitor accepted, DY tracking', () => {
  const d = dash([...upTo(1 * MINUTE), objects(true)]);
  const t = tilesOf(d);
  assert.deepEqual([t.scripts.value, t.scripts.note, t.scripts.status, t.scripts.page], ['Loaded', 'In the HTML head', 'ok', 'setup']);
  assert.deepEqual([t.type.value, t.type.note, t.type.status], ['Client-side', 'No API calls seen', null]);
  // Facts carry DY's own value and no mark.
  assert.deepEqual([t['active-consent'].value, t['active-consent'].raw, t['active-consent'].status], ['On', { key: 'enabled', value: 'true' }, null]);
  assert.deepEqual([t.visitor.value, t.visitor.raw, t.visitor.status], ['Accepted', { key: 'accepted', value: 'true' }, 'ok']);
  assert.deepEqual(d.verdict, { text: 'DY is tracking this visitor', sub: null, status: 'ok', page: 'events' });
  const l = linesOf(d);
  assert.deepEqual([l.context.value, l.context.note, l.context.status, l.context.page], ['HOMEPAGE', null, 'ok', 'context']);
  assert.deepEqual([l.tracking.value, l.tracking.note, l.tracking.status], ['Page view + 1 event', null, 'ok']);
  assert.deepEqual([l.campaigns.value, l.campaigns.status], ['None served', 'unknown']);
  assert.deepEqual([l.identity.value, l.identity.note, l.identity.status], ['IDs match', null, 'ok']);
  assert.deepEqual([l.errors.value, l.errors.note, l.errors.status], ['Nothing broken', null, 'ok']);
});

test('Home says who added the scripts when a tag manager did, in two words', () => {
  const gtm = 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST1:1:2000';
  const t = tilesOf(dash(load({ tag: { insertedBy: [gtm], async: true } })));
  assert.deepEqual([t.scripts.value, t.scripts.note, t.scripts.status], ['Loaded', 'Added by GTM', 'differs']);
});

test('Home with Active Consent off: every visitor is tracked, whatever the visitor chose', () => {
  const d = dash([...load({ consentValue: { accepted: false } }), objects(false)]);
  const t = tilesOf(d);
  assert.deepEqual([t['active-consent'].value, t['active-consent'].raw], ['Off', { key: 'enabled', value: 'false' }]);
  assert.deepEqual([t.visitor.value, t.visitor.raw], ['Declined', { key: 'accepted', value: 'false' }]);
  assert.deepEqual([d.verdict?.text, d.verdict?.sub, d.verdict?.status], ['DY is tracking this visitor', 'Active Consent is off: every visitor is tracked', 'ok']);
});

test('Home says so, without a verdict, when DY tracked a load whose consent now reads false', () => {
  const d = dash(load({ consentValue: { accepted: false } }));
  assert.equal(tilesOf(d)['active-consent'].value, 'Not known');
  assert.deepEqual([d.verdict?.text, d.verdict?.sub, d.verdict?.status, d.verdict?.page], ['DY is tracking this visitor', 'Visitor consent reads false', 'unknown', 'identity']);
});

test('Home when the visitor declined: DY is not tracking, which is DY doing as told', () => {
  const d = dash([...noPageView(load({ consentValue: { accepted: false } })), stRequest(T0 + 140, true), objects(true)]);
  assert.deepEqual([d.verdict?.text, d.verdict?.sub, d.verdict?.status], ['DY is not tracking this visitor', 'The visitor declined', 'na']);
  const l = linesOf(d);
  assert.deepEqual([l.tracking.value, l.tracking.note], ['No page view', 'Not until the visitor consents']);
  assert.notEqual(l.tracking.status, 'differs');
});

test('Home when the banner was accepted and DY never told: Not told, with DY’s own value, and the verdict differs', () => {
  const click = note(T0 + 3000, 'user-click', { selector: '#usercentrics-cmp-ui >>> #accept', tag: 'button', role: 'button', text: 'Accept all', attrs: { id: 'accept', 'aria-label': 'Accept all' }, link: false });
  const opted = (t0: number) => [...noPageView(load({ t0, consentValue: {} })), stRequest(t0 + 140, true)];
  const d = dash([...opted(T0), click, ...opted(T0 + 60_000), objects(true, T0 + 60_600)]);
  const t = tilesOf(d);
  assert.deepEqual([t.visitor.value, t.visitor.raw, t.visitor.status, t.visitor.note], ['Not told', { key: 'value', value: '{}' }, 'differs', null]);
  assert.deepEqual(d.verdict, { text: 'DY is not tracking this visitor', sub: 'Banner accepted. DY was never told.', status: 'differs', page: 'identity' });
  assert.deepEqual([linesOf(d).tracking.note, linesOf(d).tracking.status], ['DY wasn’t told of the consent', 'differs']);
});

test('Home on a Pure API site: no script is expected, consent is read from Choose, and no section is seen', () => {
  const d = dash([...load({ files: [], contextAt: null, consentAt: null }), ...choose(T0 + 300)]);
  const t = tilesOf(d);
  assert.deepEqual([t.scripts.value, t.scripts.note, t.scripts.status], ['None', 'Expected for Pure API', 'na']);
  assert.deepEqual([t.type.value, t.type.note], ['Pure API', 'Calls from the browser']);
  assert.deepEqual([t['active-consent'].value, t['active-consent'].note, t['active-consent'].raw], ['Not known', 'Read from DY’s script', null]);
  assert.deepEqual([t.visitor.value, t.visitor.raw, t.visitor.status], ['Accepted', { key: 'accepted', value: 'true' }, 'ok']);
  assert.deepEqual([d.verdict?.text, d.verdict?.status, d.verdict?.page], ['Choose says this visitor consented', 'ok', 'api']);
  assert.equal(d.sectionId, null);
});

test('Home’s lines name the check that differs, and the values count what differs', () => {
  const log = [...upTo(2 * MINUTE), ...shopLoad(2 * MINUTE, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [
    SYNC([]),
    [1500, 'Add to Cart', ADD('SKU-1', [LINE('SKU-1')])],
    [2500, 'Add to Cart', ADD('SKU-2', [LINE('SKU-1'), LINE('SKU-2')])],
  ])];
  const d = dash(log);
  const l = linesOf(d);
  assert.deepEqual([l.context.value, l.context.note, l.context.status], ['PRODUCT · SKU-1', 'Differs: Same SKU as the Add to Cart on this page', 'differs']);
  assert.deepEqual([l.tracking.value, l.tracking.status], ['Page view + 3 events', 'differs']);
  assert.ok(l.tracking.note && l.tracking.note.length <= 64);
  // The first Add to Cart is shown and passes; the one more that differs is counted.
  assert.equal(differingIn([d.purchase, d.body]), 1);
  assert.equal(differingIn([null, null]), 0);
});

test('Home’s identity line: a missing _dyid_server leads, and a cookie attribute is named in a word', () => {
  const none = dash([...load(), snapshot(T0 + 600, [cookie('_dyid', DYID)])]);
  assert.deepEqual([linesOf(none).identity.value, linesOf(none).identity.note, linesOf(none).identity.status], ['No _dyid_server', 'Only _dyid, the script’s cookie, is on this site', 'differs']);
  const noCookies = dash([...noPageView(load({ consentValue: { accepted: false } })), stRequest(T0 + 140, true)]);
  assert.deepEqual([linesOf(noCookies).identity.value, linesOf(noCookies).identity.status], ['No DY cookies', 'na']);
});
