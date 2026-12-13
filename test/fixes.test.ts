import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixForCheck, fixList } from '../src/checks/fixes.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { cookie, DYID, scriptWrites, SITE, snapshot, T0 } from './fixtures.ts';
import { ADD, journey, LINE, MINUTE, shopLoad, SYNC } from './journey.ts';

const GTM = 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST1:1:2000';
const O = { version: '0.6.6', timeZone: 'Europe/London' };

/** A load whose DY scripts and context Google Tag Manager added. */
const viaGtm = (at: number, path: string, ctx: unknown, events: Parameters<typeof shopLoad>[3] = []) =>
  shopLoad(at, path, ctx, events, { tag: { async: true, insertedBy: [GTM] }, contextBy: GTM });

/** A load where a script, not the server, writes _dyid_server, with no Domain. */
const byScript = (at: number, path: string, ctx: unknown) => [
  ...shopLoad(at, path, ctx, [SYNC([])]).filter(
    (e) => e.k !== 'site-set-cookie' && !(e.k === 'cookie-change' && e.cookie.name === '_dyid_server') && e.k !== 'cookies',
  ),
  ...scriptWrites(T0 + at + 263, `_dyid_server=${DYID}; max-age=31556926; path=/; secure`, GTM, `${SITE}${path}`),
  snapshot(T0 + at + 600, [cookie('_dyid', DYID), cookie('_dyid_server', DYID, { domain: 'www.example.com' })]),
];

test('a clean journey: nothing to fix, and what works is said', () => {
  const l = fixList(journey(), O);
  assert.deepEqual([l.fixes.length, l.questions.length], [0, 0]);
  assert.equal(l.host, 'www.example.com');
  assert.equal(l.sectionId, '9876543');
  assert.equal(l.loads, 6);
  assert.match(l.summary, /Nothing in this check needs fixing\.$/);
  assert.equal(l.working[0], "DY's scripts loaded on all 6 page loads.");
  assert.equal(l.tool, 'Implementation Atomiser 0.6.6');
});

test('the snippet through a tag manager is one fix, and absorbs the cart SKU sent as a number', () => {
  const cart = [LINE('100245')];
  const l = fixList([
    ...viaGtm(0, '/', { type: 'HOMEPAGE', data: [''] }, [SYNC([])]),
    ...viaGtm(MINUTE, '/p/100245', { type: 'PRODUCT', data: ['100245'] }, [SYNC([]), [1500, 'Add to Cart', { ...ADD('100245', cart), value: null }]]),
    ...viaGtm(2 * MINUTE, '/basket', { type: 'CART', data: [100245] }, [SYNC(cart)]),
  ], O);
  assert.deepEqual(l.fixes.map((f) => f.id), ['snippet', 'add-to-cart-value']);
  const [snippet, value] = l.fixes;
  // Setup's lead check, the plain-tags check, and the cart's SKU as a number on Context and Events.
  assert.deepEqual(snippet.checks, ['setup.own-code', 'setup.plain', 'context.data', 'event.data']);
  assert.equal(snippet.developer.title, "Load DY's snippet in the page's `<head>`, not through Google Tag Manager");
  assert.match(snippet.developer.saw[0], /^On every load \(3 of 3\), Google Tag Manager container GTM-TEST1 \(gtm\.js served from www\.googletagmanager\.com, line 1\) inserted api_dynamic\.js and api_static\.js with async\.$/);
  // Log-dependent lines: the context moves with the scripts, since the same tag manager sets it; the SKU line names the number.
  assert.ok(snippet.developer.watch.some((w) => w.startsWith('Move the context with the scripts.')));
  assert.ok(snippet.developer.watch.includes('Send SKUs as strings: today the basket’s context sends `100245` as a number.') || snippet.developer.watch.some((w) => w.includes('`100245` as a number')));
  assert.equal(snippet.developer.effort, 'medium');
  assert.equal(value.developer.title, 'Add to Cart: send value (price × quantity) as a number');
  assert.deepEqual(value.checks, ['event.value']);
  assert.equal(l.summary, 'DY is installed on every page, and your home and product pages tell DY what they are. Two fixes will make personalisation show cleanly and complete your basket data.');
  // A finding's Copy as ticket finds the merged fix from any check it closes.
  assert.equal(fixForCheck(l, { id: 'event.data', label: 'data' })?.id, 'snippet');
  assert.equal(fixForCheck(l, { id: 'setup.plain', label: 'Plain script tags' })?.id, 'snippet');
});

test('with the snippet in the page, the SKU sent as a number is a fix of its own', () => {
  const cart = [LINE('100245')];
  const l = fixList([...shopLoad(0, '/basket', { type: 'CART', data: [100245] }, [SYNC(cart)])], O);
  assert.ok(!l.fixes.some((f) => f.id === 'snippet'));
  assert.ok(l.fixes.some((f) => f.checks.includes('context.data') || f.checks.includes('event.data')));
});

test('_dyid_server written by a script: one fix, with the host-only cookie to expire', () => {
  const l = fixList([...byScript(0, '/', { type: 'HOMEPAGE' }), ...byScript(MINUTE, '/c/dresses', { type: 'CATEGORY', data: ['Women'] })], O);
  const fix = l.fixes.find((f) => f.id === 'dyid-server');
  assert.ok(fix, l.fixes.map((f) => f.id).join(', '));
  assert.equal(fix.checks[0], 'identity.server');
  assert.ok(fix.checks.includes('identity.scope'));
  assert.match(fix.developer.saw[0], /^gtm\.js \(from www\.googletagmanager\.com, line 1\) writes it with document\.cookie, 263 ms into the load, not with a Set-Cookie header\.$/);
  assert.ok(fix.developer.watch.some((w) => w.startsWith('Expire the old cookie that has no Domain')));
  // gtm.js is another host: the IP-range caveat prints.
  assert.ok(fix.developer.watch.some((w) => w.includes('same IP range')));
  assert.equal(fixForCheck(l, { id: 'identity.scope', label: 'Domain and path' })?.id, 'dyid-server');
});

test('_dyid_server from the server but without Secure: a fix of its own that names the cookie', () => {
  const insecure = journey().map((e): LogEntry => {
    if (e.k === 'site-set-cookie') return { ...e, cookies: e.cookies.map((c) => ({ ...c, secure: false })) };
    if (e.k === 'cookie-change' && e.cookie.name === '_dyid_server') return { ...e, cookie: { ...e.cookie, secure: false } };
    if (e.k === 'cookies') return { ...e, cookies: e.cookies.map((c) => (c.name === '_dyid_server' ? { ...c, secure: false } : c)) };
    return e;
  });
  const l = fixList(insecure, O);
  assert.deepEqual(l.fixes.map((f) => f.id), ['identity.secure']);
  const [fix] = l.fixes;
  assert.equal(fix.business.title, '_dyid_server: Secure');
  assert.equal(fix.business.why, 'Add Secure to the Set-Cookie header.');
  assert.equal(fix.developer.title, 'Add Secure to the Set-Cookie header (_dyid_server)');
  assert.deepEqual(fix.developer.saw, ['Secure: No (_dyid_server).']);
  assert.equal(fix.developer.who, 'Back-end developers');
  assert.equal(fixForCheck(l, { id: 'identity.secure', label: 'Secure' }), fix);
});

test('the same finding on several loads is one fix, and each path is listed once', () => {
  const l = fixList([
    ...viaGtm(0, '/', { type: 'HOMEPAGE' }),
    ...viaGtm(MINUTE, '/', { type: 'HOMEPAGE' }),
    ...viaGtm(2 * MINUTE, '/c/dresses', { type: 'CATEGORY', data: ['Women'] }),
  ], O);
  const snippet = l.fixes.find((f) => f.id === 'snippet')!;
  assert.equal(snippet.developer.saw.find((s) => s.startsWith('Pages:')), 'Pages: `/` (2 loads), `/c/dresses`.');
  assert.equal(l.fixes.filter((f) => f.id === 'snippet').length, 1);
});
