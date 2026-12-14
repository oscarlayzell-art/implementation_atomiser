import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixForCheck, fixList } from '../src/checks/fixes.ts';
import { qaReport } from '../src/checks/qa.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { cookie, DYID, note, scriptWrites, SITE, snapshot, T0 } from './fixtures.ts';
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

test('the snippet through a tag manager is one fix; the cart SKU sent as a number is its own', () => {
  const cart = [LINE('100245')];
  const l = fixList([
    ...viaGtm(0, '/', { type: 'HOMEPAGE', data: [''] }, [SYNC([])]),
    ...viaGtm(MINUTE, '/p/100245', { type: 'PRODUCT', data: ['100245'] }, [SYNC([]), [1500, 'Add to Cart', { ...ADD('100245', cart), value: null }]]),
    ...viaGtm(2 * MINUTE, '/basket', { type: 'CART', data: [100245] }, [SYNC(cart)]),
  ], O);
  assert.deepEqual(l.fixes.map((f) => f.id), ['snippet', 'skus-as-numbers', 'add-to-cart-value']);
  const [snippet, sku, value] = l.fixes;
  // Setup's lead check and the plain-tags check.
  assert.deepEqual(snippet.checks, ['setup.own-code', 'setup.plain']);
  assert.equal(snippet.developer.title, "Load DY's snippet in the page's `<head>`, not through Google Tag Manager");
  assert.match(snippet.developer.saw[0], /^On every load \(3 of 3\), Google Tag Manager container GTM-TEST1 \(gtm\.js served from www\.googletagmanager\.com, line 1\) inserted api_dynamic\.js and api_static\.js with async\.$/);
  // Log-dependent lines: the context moves with the scripts, since the same tag manager sets it.
  assert.ok(snippet.developer.watch.some((w) => w.startsWith('Move the context with the scripts.')));
  assert.ok(!snippet.developer.watch.some((w) => w.includes('100245')));
  // The cart's SKU as a number, on Context and on the page view that carried it: a fix with the context as set.
  assert.deepEqual(sku.checks, ['context.data', 'event.data']);
  assert.deepEqual(sku.paths, ['/basket']);
  assert.equal(sku.business.title, 'The basket page sends product codes to DY as numbers');
  assert.equal(sku.developer.title, 'CART context: send each SKU in data as a string');
  assert.equal(sku.developer.saw[0], 'On `/basket`, Google Tag Manager (GTM-TEST1) set the context:');
  assert.equal(sku.developer.evidence?.text, '{"type":"CART","data":[100245]}');
  assert.equal(sku.developer.fix[0].code?.text, '- DY.recommendationContext = { type: "CART", data: [100245] };\n+ DY.recommendationContext = { type: "CART", data: ["100245"] };');
  // The other fix is named by its title: a number would be wrong once priorities re-order the list.
  const named = "If the fix “Load DY's snippet in the page's `<head>`, not through Google Tag Manager” moves the context into the page template, send the SKUs as strings there.";
  assert.ok(sku.developer.watch.includes(named));
  assert.deepEqual(sku.refs, [{ fix: 'snippet', line: named, alone: ['In Google Tag Manager (GTM-TEST1), make the rule that sets the CART context send each SKU as a string.'] }]);
  assert.ok(!l.fixes.some((f) => [...f.developer.watch, ...f.developer.saw, f.developer.where].some((t) => /\bfix \d/i.test(t))));
  assert.equal(snippet.developer.effort, 'medium');
  assert.equal(value.developer.title, 'Add to Cart: send value (price × quantity) as a number');
  assert.deepEqual(value.checks, ['event.value']);
  assert.equal(l.summary, 'DY is installed on every page, and your home and product pages tell DY what they are. Three fixes will make personalisation show cleanly, tell DY what is in the basket and complete your basket data.');
  // A finding's Copy as ticket finds the merged fix from any check it closes.
  assert.equal(fixForCheck(l, { id: 'event.data', label: 'data' })?.id, 'skus-as-numbers');
  assert.equal(fixForCheck(l, { id: 'setup.plain', label: 'Plain script tags' })?.id, 'snippet');
});

test('with the snippet in the page, the SKU sent as a number is a fix of its own', () => {
  const cart = [LINE('100245')];
  const l = fixList([...shopLoad(0, '/basket', { type: 'CART', data: [100245] }, [SYNC(cart)])], O);
  assert.ok(!l.fixes.some((f) => f.id === 'snippet'));
  const sku = l.fixes.find((f) => f.id === 'skus-as-numbers');
  assert.ok(sku);
  assert.equal(sku.developer.saw[0], 'On `/basket`, the page set the context:');
  assert.equal(sku.developer.watch.length, 1);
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

/** The journey with its _dyid_server set without Secure. */
const insecure = (): LogEntry[] => journey().map((e): LogEntry => {
  if (e.k === 'site-set-cookie') return { ...e, cookies: e.cookies.map((c) => ({ ...c, secure: false })) };
  if (e.k === 'cookie-change' && e.cookie.name === '_dyid_server') return { ...e, cookie: { ...e.cookie, secure: false } };
  if (e.k === 'cookies') return { ...e, cookies: e.cookies.map((c) => (c.name === '_dyid_server' ? { ...c, secure: false } : c)) };
  return e;
});

test('any finding about _dyid_server is the one cookie ticket: without Secure, it leads with Secure', () => {
  const l = fixList(insecure(), O);
  assert.deepEqual(l.fixes.map((f) => f.id), ['dyid-server']);
  const [fix] = l.fixes;
  assert.deepEqual(fix.checks, ['identity.secure']);
  assert.equal(fix.business.title, '_dyid_server isn’t marked Secure');
  assert.equal(fix.developer.title, 'Add Secure to _dyid_server');
  assert.deepEqual(fix.developer.saw, ['It has no Secure attribute.', 'Already right: it matches _dyid, runs for 365 days and was set on 6 of 6 loads.']);
  assert.equal(fix.developer.who, 'Back-end developers');
  assert.equal(fix.developer.effort, 'small');
  assert.equal(fix.developer.docs?.url, 'https://dy.dev/docs/third-party-cookies-expiration');
  // No script writes it, so nothing is said about one.
  assert.ok(!JSON.stringify(fix).includes('document.cookie'));
  assert.equal(fixForCheck(l, { id: 'identity.secure', label: 'Secure' }), fix);
});

test('_dyid_server not set on every page load: the ticket as drawn, with a Done when the developer can check alone', () => {
  // The server sets it on the first page load only.
  const log = journey().filter((e) => !((e.k === 'site-set-cookie' || (e.k === 'cookie-change' && e.cookie.name === '_dyid_server')) && e.t > T0 + MINUTE));
  const l = fixList(log, { ...O, qa: qaReport(log, 0) });
  assert.deepEqual(l.fixes.map((f) => f.id), ['dyid-server']);
  const [fix] = l.fixes;
  assert.equal(fix.business.title, '_dyid_server is not set on every page');
  assert.equal(fix.developer.title, 'Set _dyid_server on every page response');
  assert.equal(fix.developer.seen, 'Seen on 5 of 6 page loads');
  assert.equal(fix.developer.saw[0], 'It was set on 1 of 6 loads. On the other 5, the page request sent _dyid_server and no response set it again, so its year never restarts.');
  assert.equal(fix.developer.fix[0].code?.text, 'Set-Cookie: _dyid_server=<value of _dyid>; Max-Age=31556926; Domain=.example.com; Path=/; Secure');
  // DY's doc says to check this in Network, not in Application › Cookies; the last line is what only DY can confirm.
  assert.match(fix.developer.done[0], /^DevTools › Network, with Preserve log on: .*DY advises against checking this in Application › Cookies\.$/);
  assert.equal(fix.developer.done.at(-1), 'DY re-checks, and the Identity step passes.');
  assert.deepEqual(fix.steps, [{ id: 'identity', title: 'Identity' }]);
  assert.deepEqual(fix.show, { page: 'identity', load: null, key: 'identity.every-load|Set on every load' });
  // No output line names the tool or a check ID.
  assert.ok(!fix.developer.done.some((d) => /Atomiser|identity\./.test(d)));
});

test('the common findings have full wording: scripts twice, in the body, and no preconnects', () => {
  const log = [
    ...shopLoad(0, '/', { type: 'HOMEPAGE' }, [SYNC([])], { twice: true, twiceRan: true }),
    ...shopLoad(MINUTE, '/c/x', { type: 'CATEGORY', data: ['A'] }, [SYNC([])], { tag: { inHead: false }, preconnects: [] }),
  ];
  const l = fixList(log, { ...O, qa: qaReport(log, 0) });
  assert.deepEqual(l.fixes.map((f) => f.id), ['setup.once', 'setup.head', 'setup.preconnect']);
  const [once, head, pre] = l.fixes;
  assert.equal(once.business.title, 'DY’s code is on your pages twice');
  assert.equal(once.developer.title, 'Load DY’s scripts once per page: remove the second copy');
  assert.equal(once.developer.done[0], 'DevTools › Network, filter on `dynamicyield.com/api` on `/`: api_dynamic.js and api_static.js each load once per page load.');
  assert.equal(once.developer.saw.at(-1), 'First seen on `/` at 12:00:00.');
  assert.equal(once.ai.evidence.at(-1), 'First seen on `/` at 12:00:00 UTC.');
  assert.equal(head.developer.title, 'Move DY’s scripts into the `<head>`');
  assert.match(head.developer.expects, /Anywhere in the head works, and higher is better\.$/);
  assert.equal(pre.developer.title, 'Add DY’s preconnect links above its scripts');
  assert.equal(pre.developer.fix[0].code?.text.split('\n')[0], '<link rel="preconnect" href="https://cdn-eu.dynamicyield.com">');
  assert.deepEqual(pre.developer.watch, ['Section 9876543 is in DY’s EU data centre, so the hosts are the ones with -eu.']);
  // Each keeps its check's key, so a priority set before this build stays with it.
  assert.deepEqual([once.checkLabel, once.checks], ['Each script once, both with the same section ID', ['setup.once']]);
  for (const f of l.fixes) {
    assert.equal(f.developer.docs?.url, 'https://dy.dev/docs/implement-script');
    assert.ok(f.developer.why && f.developer.where && f.business.effort === 'small', f.id);
    assert.deepEqual(f.steps, [{ id: 'setup', title: 'Setup' }]);
    assert.equal(f.developer.done.at(-1), 'DY re-checks, and the Setup step passes.');
    assert.equal(f.show?.page, 'setup');
  }
});

test('consent set after DY’s script ran, and a cart context that disagrees with the cart events: full wording, and who set the value', () => {
  const late = [...shopLoad(0, '/', { type: 'HOMEPAGE' }, [SYNC([])], { consentAt: 300 }), ...shopLoad(MINUTE, '/c/x', { type: 'CATEGORY', data: ['A'] }, [SYNC([])], { consentAt: 300 })];
  const [timing] = fixList(late, O).fixes;
  assert.equal(timing.id, 'consent.timing');
  assert.equal(timing.business.title, 'DY starts before it knows the visitor’s cookie choice');
  assert.equal(timing.developer.title, 'Set DY.userActiveConsent above DY’s scripts on every page');
  assert.equal(timing.developer.seen, 'Seen on 2 of 2 page loads');
  assert.equal(timing.developer.saw.at(-1), '`DY.userActiveConsent` was set by an inline script (line 11).');
  assert.equal(timing.developer.docs?.url, 'https://dy.dev/docs/active-cookie-consent');
  // Shared without Go-live QA, the last line names no step.
  assert.equal(timing.developer.done.at(-1), 'DY re-checks it.');
  assert.equal(timing.steps, undefined);

  const log = [
    ...shopLoad(0, '/p/1', { type: 'PRODUCT', data: ['SKU-1'] }, [[900, 'Add to Cart', ADD('SKU-1', [LINE('SKU-1')])]]),
    ...shopLoad(MINUTE, '/basket', { type: 'CART', data: ['SKU-2'] }, [[400, 'Purchase', { dyType: 'purchase-v1', value: '25', currency: 'GBP', uniqueTransactionId: 'A1', cart: [LINE('SKU-1')] }]]),
  ];
  const l = fixList(log, { ...O, qa: qaReport(log, 0) });
  const cart = l.fixes.find((f) => f.id === 'context.cart')!;
  assert.equal(cart.developer.title, 'List the cart’s SKUs in the CART context, the same as the cart events');
  assert.ok(cart.developer.watch.includes('Sync Cart is optional. Where the site sends it, build it from the same cart data.'));
  assert.deepEqual(cart.developer.saw.slice(-2), ['First seen on `/basket` at 12:01:00.', 'The context was set by an inline script (line 12).']);
  assert.deepEqual(cart.steps, [{ id: 'cart', title: 'Cart' }]);
  // A check with no wording of its own still gets the floor: why, DY's doc for the event, where to look and a check to run.
  const value = l.fixes.find((f) => f.id === 'event.value')!;
  assert.equal(value.business.title, 'DY expects: Purchase: value');
  assert.deepEqual(value.developer.docs, { title: 'Purchase', url: 'https://dy.dev/docs/purchase' });
  assert.equal(value.developer.why, 'DY builds reports, audiences and recommendations from its events, so each Purchase must match DY’s schema for it.');
  assert.match(value.developer.where, /^The code that sends Purchase/);
  assert.deepEqual(value.developer.done, [
    'Trigger Purchase on `/basket`. DevTools › Network, filter on `dpx`: the request’s `props` show value as DY expects.',
    'DY re-checks, and the Confirmation step passes.',
  ]);
  assert.deepEqual(value.show, { page: 'events', load: T0 + MINUTE, key: value.show?.key });
  assert.match(value.show?.key ?? '', /^ev:/);
  assert.deepEqual(value.ai.acceptance, ['This holds after the change: Purchase: value.']);
});

test('shared from Go-live QA, the list says how each step stood, how the visit was made and which events it saw', () => {
  const log = [...journey(), ...shopLoad(6 * MINUTE, '/de/', { type: 'HOMEPAGE', lng: 'de_DE' }, [SYNC([]), [700, 'Wishlist opened', { list: 'main' }], [800, 'Add to Wishlist', { dyType: 'add-to-wishlist-v1', productId: 'SKU-1' }]])];
  const l = fixList(log, { ...O, qa: qaReport(log, 0, { notTested: { consent: 'live site only' } }), browser: 'Chrome' });
  assert.deepEqual(l.tested?.map((t) => `${t.title}: ${t.word}${t.why ? ` (${t.why})` : ''}`), [
    'Setup: Seen pass', 'Home: Seen pass', 'Category: Seen pass', 'Product: Seen pass', 'Cart: Seen pass', 'Confirmation: Seen pass', 'Login or signup: Seen pass', 'Identity: Seen pass',
    'API engagement: Not tested (optional, not tried in this run)', 'Consent: Not tested (live site only)', 'Errors: Seen pass',
  ]);
  assert.deepEqual(l.conditions, ['Chrome', 'new visitor', 'consent accepted']);
  // The lng seen, with no verdict; and the events this build only names.
  assert.deepEqual(l.languages, [{ lng: 'de_DE', pages: 1 }]);
  assert.deepEqual(l.events?.filter((e) => !e.validated).map((e) => [e.name, e.count]), [['Wishlist opened', 1], ['Add to Wishlist', 1]]);
  assert.equal(l.fixes.length, 0);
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

test('pages with an empty context: one fix that names them, and points to the snippet fix that moves the context', () => {
  // The tag manager sets the context on the account pages, with no value; one load before consent sends nothing.
  const account = (at: number, path: string) => viaGtm(at, path, {}).filter((e) => !(e.k === 'dy' && e.kind === 'pageview'));
  const before = shopLoad(-MINUTE, '/', { type: 'HOMEPAGE' }, [], { consentValue: { accepted: false } }).filter((e) => !(e.k === 'dy' && e.kind === 'pageview'));
  const l = fixList([...before, ...viaGtm(0, '/', { type: 'HOMEPAGE' }), ...account(MINUTE, '/account/login'), ...account(2 * MINUTE, '/account/')], O);
  assert.deepEqual(l.fixes.map((f) => f.id), ['snippet', 'page-views-none']);
  const fix = l.fixes[1];
  assert.equal(fix.group, 'Counting page views');
  assert.equal(fix.business.title, "Some pages don't count as page views in DY");
  assert.equal(fix.developer.title, 'Set a page context on /account/login and /account/, so DY counts a page view');
  assert.deepEqual(fix.developer.watch, [
    "If the fix “Load DY's snippet in the page's `<head>`, not through Google Tag Manager” moves the context into the page template, set OTHER on these pages there, and this fix comes with it.",
    "Loads before the visitor consents send nothing; that's expected and isn't flagged.",
  ]);
  // Pages that differ only by path share a line.
  assert.deepEqual(fix.developer.saw, ['`/account/login` and `/account/`: DY\'s scripts ran, Google Tag Manager (GTM-TEST1) set the context with no value, and no uia page view went out.']);
  assert.match(fix.developer.where, /^The template for `\/account\/login` and `\/account\/`; in Google Tag Manager \(GTM-TEST1\), the rule that sets the context \(empty here\)\.$/);
  assert.match(l.summary, /count every page view/);
  // The load before consent: nothing yet, which isn't a fault.
  assert.equal(l.pages[0].received, 'nothing yet (before consent)');
});

test('several page views at once: one fix with the count, the time and the contexts', () => {
  const ctxs = [{ type: 'HOMEPAGE' }, { type: 'OTHER', data: [] }, { type: 'HOMEPAGE' }];
  const log = shopLoad(0, '/', { type: 'HOMEPAGE' }).concat(
    ctxs.slice(1).map((ctx, i) => ({ ...shopLoad(0, '/', ctx).find((e) => e.k === 'dy' && e.kind === 'pageview')!, t: T0 + 400 + i * 200, id: `burst-${i}` }) as LogEntry),
    ctxs.slice(1).map((ctx, i) => note(T0 + 390 + i * 200, 'context', { value: ctx, by: [`${SITE}/:12:5`], script: { src: null, inHead: true } })),
  );
  const l = fixList(log, O);
  const fix = l.fixes.find((f) => f.id === 'page-views-burst');
  assert.ok(fix, l.fixes.map((f) => `${f.id}: ${f.developer.title}`).join(' | '));
  assert.match(fix.developer.title, /^Send one page view per page load: 3 went out within \d+ ms on \/$/);
  assert.equal(fix.business.title, 'Some pages count as several page views in DY');
  // One change closes the rows' "One page view at a time" and Context's "Doesn't switch while the page loads" too.
  assert.deepEqual(fix.checks, ['event.views', 'event.burst', 'context.steady']);
  assert.deepEqual(l.fixes.map((f) => f.id), ['page-views-burst']);
});

test('a security policy that misses DY: the directive, its value today and a diff', () => {
  const policy = "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.example.net; script-src 'self' https://*.dynamicyield.com 'unsafe-inline' 'unsafe-eval'; connect-src 'self' https://*.dynamicyield.com; img-src 'self' https://*.dynamicyield.com data:";
  const log = shopLoad(0, '/', { type: 'HOMEPAGE' }).map((e) => (e.k === 'page' ? { ...e, csp: { enforce: [policy], report: [] } } : e));
  const l = fixList(log, O);
  const fix = l.fixes.find((f) => f.id === 'csp');
  assert.ok(fix, l.fixes.map((f) => f.id).join(', '));
  assert.equal(fix.group, "Your site's security policy");
  assert.equal(fix.developer.title, 'Allow DY in the Content Security Policy: style-src needs https://*.dynamicyield.com');
  assert.equal(fix.business.why, "Your site tells browsers which outside files its pages may use. It doesn't allow DY's style sheets, so DY experiences that need them can show without their styling.");
  assert.equal(fix.developer.saw[0], "style-src in the page's Content-Security-Policy (header) doesn't allow cdn-eu.dynamicyield.com. Today: `style-src 'self' 'unsafe-inline' https://fonts.example.net`.");
  assert.equal(fix.developer.seen, 'Seen in the policy of `/`');
  // Only what DY uses the missing directive for.
  assert.match(fix.developer.why, /DY uses style-src to apply the CSS of its variations\.$/);
  assert.equal(fix.business.seen, "Seen in your pages' security policy");
  const code = fix.developer.fix.find((x) => x.code)?.code;
  assert.equal(code?.text, "- style-src 'self' 'unsafe-inline' https://fonts.example.net\n+ style-src 'self' 'unsafe-inline' https://fonts.example.net https://*.dynamicyield.com");
});

test('an event that never reached DY, and a failed request: full wording, DY received nothing, no check ID in the title', async () => {
  const { ticketWords, hasFullWording } = await import('../src/checks/fixes-check-tickets.ts');
  const facts = (page: 'events' | 'errors', check: { id: string; label: string; status: 'differs'; detail: string }) => ({
    page,
    same: [{ check, path: '/product/hat', t: T0 }],
    region: 'EU' as const,
    sectionId: '9876543',
    clock: () => '10:00:00',
    clockUtc: () => '10:00:00',
  });
  assert.ok(hasFullWording('event.sent') && hasFullWording('errors.failed'));
  const sent = ticketWords(facts('events', { id: 'event.sent', label: 'Leaving: Reached DY', status: 'differs', detail: 'Not delivered: net::ERR_BLOCKED_BY_CLIENT.' }));
  assert.equal(sent.nothing, true);
  assert.equal(sent.business?.title, 'The Leaving event doesn’t reach DY');
  assert.equal(sent.developer?.title, 'Get the Leaving event’s request through to DY');
  assert.match(sent.developer?.why ?? '', /failed \(`net::ERR_BLOCKED_BY_CLIENT`\), so DY received nothing/);
  assert.match(sent.developer?.done?.[0] ?? '', /^Trigger Leaving on `\/product\/hat` .* completes with a 2xx status\.$/);
  const failed = ticketWords(facts('errors', { id: 'errors.failed', label: 'Every DY request went through', status: 'differs', detail: 'Choose: 403, and 2 more, on 2 of 4 page loads.' }));
  assert.equal(failed.nothing, true);
  assert.equal(failed.business?.title, 'Some of your pages’ requests to DY fail');
  assert.match(failed.developer?.done?.[0] ?? '', /no request is red, blocked or failed\.$/);
});

test('an event whose request failed is not listed among the events DY received', () => {
  const load = shopLoad(6 * MINUTE, '/de/', { type: 'HOMEPAGE' }, [SYNC([]), [700, 'Wishlist opened', { list: 'main' }], [900, 'Leaving', { at: 'unload' }]]);
  // The Leaving beacon was refused: its dpx entry carries the browser's error.
  const failed = load.map((e) => (e.k === 'dy' && /Leaving/.test(JSON.stringify(e)) ? { ...e, error: 'net::ERR_CONNECTION_REFUSED' } : e));
  assert.ok(failed.some((e) => e.k === 'dy' && 'error' in e && e.error));
  const log = [...journey(), ...failed];
  const l = fixList(log, { ...O, qa: qaReport(log, 0), browser: 'Chrome' });
  assert.deepEqual(l.events?.filter((e) => !e.validated).map((e) => [e.name, e.count]), [['Wishlist opened', 1]]);
  // It is a fix instead, among those where DY received nothing.
  const fix = l.fixes.find((f) => f.business.title === 'The Leaving event doesn’t reach DY');
  assert.ok(fix, l.fixes.map((f) => f.business.title).join(' | '));
});

test('API calls without the consent the page has: a ticket that names the field', async () => {
  const { ticketWords } = await import('../src/checks/fixes-check-tickets.ts');
  const w = ticketWords({
    page: 'api',
    same: [{ check: { id: 'api.consent', label: 'Consent sent in API calls matches DY.userActiveConsent', status: 'differs', detail: '4 of 4 calls sent no user.active_consent_accepted while DY.userActiveConsent was accepted: true on the page.' }, path: '/cart' }],
    region: 'EU',
    sectionId: '9876543',
    clock: () => '10:00:00',
    clockUtc: () => '10:00:00',
  });
  assert.equal(w.developer?.title, 'Send user.active_consent_accepted in every Choose and Engagement call');
  assert.match(w.business?.why ?? '', /don’t say so/);
  assert.match(w.developer?.done?.[0] ?? '', /on `\/cart`.*`user\.active_consent_accepted: true`/);
  assert.equal(w.developer?.docs?.url, 'https://dy.dev/docs/cookie-consent-api');
});
