import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outcomeLine, qaCounts, qaNote, qaReport, QA_STEPS, QA_STEPS_ALWAYS, stepWord, whyNotTested } from '../src/checks/qa.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { choose, DYID, dpx, load, note, req, SECTION, SITE, T0, uia } from './fixtures.ts';
import { ADD, journey, LINE, MINUTE, shopLoad, SYNC } from './journey.ts';

const states = (log: LogEntry[], since = T0 - 1, skipped: Parameters<typeof qaReport>[2] = []) =>
  Object.fromEntries(qaReport(log, since, skipped).steps.map((s) => [s.id, s.status]));

test('the whole journey: every step but consent withdrawal seen pass', () => {
  const q = qaReport(journey(), T0 - 1);
  // The API calls and page-change steps join only on a journey that has them.
  assert.deepEqual(q.steps.map((s) => s.title), QA_STEPS_ALWAYS.map((s) => s.title));
  assert.equal(QA_STEPS.length, QA_STEPS_ALWAYS.length + 2);
  assert.deepEqual(Object.fromEntries(q.steps.map((s) => [s.id, s.status])), {
    setup: 'ok', home: 'ok', category: 'ok', product: 'ok', cart: 'ok', confirmation: 'ok', login: 'ok', identity: 'ok', engagement: 'todo', consent: 'todo', errors: 'ok',
  });
  // The API engagement step is optional: not tried, it stays out of the count.
  assert.deepEqual([q.done, q.total, q.loads], [9, 10, 6]);
  // The outcome in words, in place of "9 of 10", and the step to do next.
  assert.equal(outcomeLine(q.counts), '9 seen pass · 1 to go');
  assert.equal(q.next, 'consent');
  assert.equal(outcomeLine(qaCounts(q.steps, true)), '9 seen pass · 1 not tested');
  // Setup and Errors tick on their own from the pages loaded.
  assert.deepEqual(q.steps.filter((s) => s.auto).map((s) => [s.id, s.text]), [
    ['setup', 'DY’s scripts in the head, once, on 6 of 6 page loads.'],
    ['errors', 'No blocked or failed DY requests on 6 page loads.'],
  ]);
  assert.equal(q.steps.find((s) => s.id === 'engagement')?.optional, true);
  assert.match(q.steps.find((s) => s.id === 'engagement')!.text, /^No Choose call has picked content on this journey yet\. .* it’s optional\.$/);
  const step = (id: string) => q.steps.find((s) => s.id === id)!;
  assert.equal(step('home').text, 'HOMEPAGE set at +20 ms, 70 ms before api_dynamic.js ran, and one page view.');
  assert.equal(step('category').text, 'CATEGORY · Women › Dresses, added to the category map.');
  assert.equal(step('cart').text, '1 SKU, the same as Sync Cart.');
  assert.equal(step('identity').text, 'Set by the server on every page load, Secure, matching _dyid, with 365 days to run.');
  assert.equal(step('consent').text, 'Set before api_static.js. Now withdraw consent in the site’s banner and load another page.');
  assert.equal(step('product').page?.url, 'https://www.example.com/p/sku-1');
});

test('only what happens after the start counts', () => {
  // Started on the product page, before its Add to Cart: the add counts, the page load before it doesn't.
  assert.deepEqual(states(journey(), T0 + 2 * MINUTE + 1), {
    setup: 'ok', home: 'todo', category: 'todo', product: 'ok', cart: 'ok', confirmation: 'ok', login: 'ok', identity: 'ok', engagement: 'todo', consent: 'todo', errors: 'ok',
  });
  const q = qaReport(journey(), T0 + 10 * MINUTE);
  assert.deepEqual([q.done, q.total, q.loads], [0, 10, 0]);
  assert.equal(outcomeLine(q.counts), '10 to go');
  assert.equal(q.next, 'home');
  assert.equal(q.steps.find((s) => s.id === 'setup')?.text, 'Ticks on its own from the first page you load.');
  assert.equal(q.steps.find((s) => s.id === 'identity')?.text, 'Clear this site’s cookies, then open the home page.');
});

test('a skipped step leaves the count, unless it already passed', () => {
  const q = qaReport(journey(), T0 - 1, ['consent', 'home']);
  assert.equal(q.steps.find((s) => s.id === 'consent')?.status, 'na');
  assert.equal(q.steps.find((s) => s.id === 'consent')?.skipped, true);
  assert.equal(q.steps.find((s) => s.id === 'home')?.status, 'ok');
  assert.deepEqual([q.done, q.total], [9, 9]);
  assert.equal(q.counts.skipped, 1);
});

test('an Add to Cart with another SKU differs, and names what', () => {
  const log = shopLoad(0, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [SYNC([]), [1500, 'Add to Cart', ADD('SKU-2', [LINE('SKU-2')])]]);
  const product = qaReport(log, T0 - 1).steps.find((s) => s.id === 'product')!;
  assert.equal(product.status, 'differs');
  assert.match(product.text, /^Add to Cart: productId/);
  assert.equal(product.checks[0].status, 'differs');
  // A product page seen with no add yet asks for one.
  const seen = qaReport(shopLoad(0, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [SYNC([])]), T0 - 1).steps.find((s) => s.id === 'product')!;
  assert.deepEqual([seen.status, seen.text], ['todo', 'PRODUCT · SKU-1 seen. Now add it to the cart.']);
});

test('identity: the server must set _dyid_server on every load, and a returning start is pointed out', () => {
  const noRenewal = [
    ...shopLoad(0, '/', { type: 'HOMEPAGE' }, [SYNC([])]),
    ...shopLoad(MINUTE, '/c/dresses', { type: 'CATEGORY', data: ['Women'] }, [SYNC([])]).filter((e) => e.k !== 'site-set-cookie' && !(e.k === 'cookie-change' && e.cookie.name === '_dyid_server')),
  ];
  const id = qaReport(noRenewal, T0 - 1).steps.find((s) => s.id === 'identity')!;
  assert.equal(id.status, 'differs');
  assert.equal(id.text, '_dyid_server is there (matches _dyid, Secure and 365 days to run), but: set on every load: 1 of 2 loads. On the other, the page request sent _dyid_server and no response set it again, so its year never restarts.');
  // The journey began on a page that sent DY's cookies: the first visit wasn't tested.
  const returning = qaReport(shopLoad(MINUTE, '/', { type: 'HOMEPAGE' }, [SYNC([])]), T0).steps.find((s) => s.id === 'identity')!;
  assert.match(returning.text, /The journey started with DY’s cookies already set: clear this site’s cookies before Home to test a first visit\.$/);
  assert.match(returning.text, /^Load another page: every page load should set it\./);
  assert.ok(!JSON.stringify(id).includes('undefined'));
  assert.ok(DYID.length > 0);
});

test('the checklist note: a line per step, what differs indented, with the next step', () => {
  const log = [
    ...journey(),
    ...shopLoad(6 * MINUTE, '/p/sku-3', { type: 'PRODUCT', data: ['SKU-3'] }, [SYNC([]), [1500, 'Add to Cart', ADD('SKU-4', [LINE('SKU-4')])]]),
  ];
  const q = qaReport(log, T0 - 1, ['consent']);
  const note = qaNote(q, 'www.example.com', () => '11 Dec 2026, 14:00:00');
  const lines = note.split('\n');
  assert.equal(lines[0], 'Go-live QA on www.example.com, started 11 Dec 2026, 14:00:00: 8 seen pass · 1 differs');
  assert.equal(lines[1], '✓ Setup: DY’s scripts in the head, once, on 7 of 7 page loads.');
  assert.equal(lines[2], '✓ Home: HOMEPAGE set at +20 ms, 70 ms before api_dynamic.js ran, and one page view.');
  assert.ok(lines.includes('– Consent: Skipped: doesn’t apply to this site.'));
  // A step never reads "Seen pass" while its page shows a check that differs (14 Dec 2026): the
  // later Add to Cart that differs leads, and the one that passed is said after it.
  const product = lines.find((l) => l.startsWith('✕ Product: '))!;
  assert.match(product, /^✕ Product: Same SKU as the Add to Cart on this page: Add to Cart sent productId SKU-4, but the context said SKU-3\./);
  assert.match(product, / Otherwise: Add to Cart: productId SKU-1 · quantity 1 · value 25 · 1 item\.$/);
  const step = q.steps.find((s) => s.id === 'product')!;
  assert.deepEqual([step.status, step.show?.page, step.page?.url], ['differs', 'context', 'https://www.example.com/p/sku-3']);
});

// ---- Tried, DY saw nothing (0.6.2) -----------------------------------------------------------

const click = (t: number, text: string, attrs: Record<string, string> = {}, url = 'https://www.example.com/') =>
  note(t, 'user-click', { selector: 'button', tag: 'button', text, role: 'button', attrs, link: false }, url);

test('a login form sent with no Login event is tried, and says why', () => {
  const sent = note(T0 + 5 * MINUTE + 3000, 'user-login', { fields: 2, passwords: 1, password: { selector: '#password' }, user: { selector: '#email' }, submit: { selector: 'button' } }, 'https://www.example.com/account/login');
  const quiet = [
    ...shopLoad(0, '/', { type: 'HOMEPAGE' }, [SYNC([])]),
    ...shopLoad(5 * MINUTE, '/account/login', null).filter((e) => !(e.k === 'dy' && /uia/.test(e.url))),
    sent,
    ...shopLoad(5 * MINUTE + 4000, '/account/', { type: 'OTHER' }),
  ];
  const login = qaReport(quiet, T0 - 1).steps.find((s) => s.id === 'login')!;
  assert.equal(login.status, 'missed');
  assert.match(login.text, /^Login form sent, but no Login event reached DY, though its scripts ran on \/account\/login and \/account\//);
  assert.equal(login.page?.url, 'https://www.example.com/account/login');
  // DY's scripts absent from both pages: said so.
  const noDy = quiet.filter((e) => !(e.k === 'note' && e.kind === 'script-load' && e.t > T0 + 4 * MINUTE) && !(e.k === 'dy' && e.t > T0 + 4 * MINUTE));
  assert.match(qaReport(noDy, T0 - 1).steps.find((s) => s.id === 'login')!.text, /DY’s scripts didn’t run on \/account\/login and \/account\/, so no Login event could reach DY\./);
  // Only the login page opened: still to do, with the page.
  const opened = qaReport(quiet.filter((e) => e !== sent && !(e.k === 'page' && e.url.endsWith('/account/'))), T0 - 1).steps.find((s) => s.id === 'login')!;
  assert.equal(opened.status, 'todo');
  assert.match(opened.text, /^Login page opened\./);
  // A Login event that came wins.
  assert.equal(qaReport([...quiet, dpx(T0 + 5 * MINUTE + 4900, 'Login', { dyType: 'login-v1', cuid: 'c0ffee-4711', cuidType: 'id' }, 'https://www.example.com/account/')], T0 - 1).steps.find((s) => s.id === 'login')!.status, 'ok');
});

test('an Add to cart click with no Add to Cart is tried, once DY had time to answer', () => {
  const add = click(T0 + 2 * MINUTE + 1500, 'Add to basket', { id: 'add-to-basket' }, 'https://www.example.com/p/sku-1');
  const log = [...shopLoad(2 * MINUTE, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [SYNC([])]), add];
  // Straight after the click: still waiting.
  assert.equal(qaReport(log, T0 - 1).steps.find((s) => s.id === 'product')!.status, 'todo');
  const later = [...log, ...shopLoad(3 * MINUTE, '/basket', { type: 'CART', data: [] }, [SYNC([])])];
  const product = qaReport(later, T0 - 1).steps.find((s) => s.id === 'product')!;
  assert.equal(product.status, 'missed');
  assert.equal(product.text, '“Add to basket” clicked on PRODUCT · SKU-1, but no Add to Cart reached DY, though its scripts ran on /p/sku-1.');
  // Other clicks don't count.
  assert.equal(qaReport([...later.filter((e) => e !== add), click(add.t, 'Size guide')], T0 - 1).steps.find((s) => s.id === 'product')!.status, 'todo');
});

test('a home, cart or confirmation page DY was told nothing of is tried', () => {
  const log = [
    ...shopLoad(0, '/', { type: 'OTHER' }, [SYNC([])]),
    ...shopLoad(MINUTE, '/basket', { type: 'OTHER' }, [SYNC([])]),
    ...shopLoad(2 * MINUTE, '/checkout/order-confirmation', { type: 'OTHER' }, [SYNC([])]),
    ...shopLoad(3 * MINUTE, '/c/dresses', { type: 'CATEGORY', data: ['Women'] }, [SYNC([])]),
  ];
  const q = qaReport(log, T0 - 1);
  const s = (id: string) => q.steps.find((x) => x.id === id)!;
  assert.deepEqual([s('home').status, s('home').text], ['missed', 'Home page opened, but the context was OTHER.']);
  assert.deepEqual([s('cart').status, s('cart').text], ['missed', 'Cart page opened, but the context was OTHER.']);
  assert.equal(s('confirmation').status, 'missed');
  assert.match(s('confirmation').text, /^Order confirmation page opened, but no Purchase reached DY/);
  const lines = qaNote(q, null, () => 'now').split('\n');
  assert.equal(lines[0], 'Go-live QA, started now: 4 seen pass · 3 tried, DY saw nothing · 3 to go');
  assert.equal(lines[2], '! Home: Home page opened, but the context was OTHER.');
  // After End, a step still to do was not tested, and says why.
  assert.equal(qaNote(q, null, () => 'now', true).split('\n')[0], 'Go-live QA, started now: 4 seen pass · 3 tried, DY saw nothing · 3 not tested');
  assert.deepEqual([stepWord(s('product')), stepWord(s('product'), true), whyNotTested(s('product'))], ['Not seen yet', 'Not tested', 'not reached in this run']);
  assert.equal(q.next, 'product');
});

test('consent turned down in the banner while DY kept hearing true is tried', () => {
  const banner = [
    click(T0 + MINUTE + 2000, 'Manage Cookie Preferences', { id: 'onetrust-footer' }),
    note(T0 + MINUTE + 3000, 'user-choice', { target: { selector: 'input[name="ot-group-id-C0004"]', tag: 'input', text: '', attrs: { name: 'ot-group-id-C0004' }, checked: false } }),
    click(T0 + MINUTE + 4000, 'Set Preferences', {}),
  ];
  const log = [...shopLoad(0, '/', { type: 'HOMEPAGE' }, [SYNC([])]), ...shopLoad(MINUTE, '/', { type: 'HOMEPAGE' }, [SYNC([])]), ...banner, ...shopLoad(2 * MINUTE, '/', { type: 'HOMEPAGE' }, [SYNC([])])];
  const consent = qaReport(log, T0 - 1).steps.find((s) => s.id === 'consent')!;
  assert.equal(consent.status, 'missed');
  assert.match(consent.text, /stayed true on the page loads after/);
  // Opening the banner and accepting again changes nothing.
  const again = [...log.filter((e) => !(banner as LogEntry[]).includes(e)), click(T0 + MINUTE + 2000, 'Manage Cookie Preferences', { id: 'onetrust-footer' }), click(T0 + MINUTE + 4000, 'Accept all', { id: 'onetrust-accept-btn-handler' })];
  assert.equal(qaReport(again, T0 - 1).steps.find((s) => s.id === 'consent')!.status, 'todo');
});

// ---- Every page has a step, and a step never passes while its page differs (0.7.24) --------------

const step = (q: ReturnType<typeof qaReport>, id: string) => q.steps.find((s) => s.id === id)!;
const HOME = () => shopLoad(0, '/', { type: 'HOMEPAGE' }, [SYNC([])]);

test('Setup and Errors tick on their own, and differ with what their pages show', () => {
  const twice = qaReport([...HOME(), ...shopLoad(MINUTE, '/c/dresses', { type: 'CATEGORY', data: ['Women'] }, [SYNC([])], { twice: true, twiceRan: true })], T0 - 1);
  const setup = step(twice, 'setup');
  assert.deepEqual([setup.status, setup.auto, setup.show?.page, setup.show?.load], ['differs', true, 'setup', T0 + MINUTE]);
  assert.match(setup.text, /^Each script once, both with the same section ID: api_dynamic\.js is on the page 2 times/);
  assert.match(setup.text, / Otherwise: DY’s scripts in the head, on 2 of 2 page loads\.$/);
  assert.equal(setup.show?.key, 'setup.once|Each script once, both with the same section ID');
  // An automatic step is never the one to do next.
  assert.equal(twice.next, 'product');

  const blocked = qaReport([...HOME(), ...load({ t0: T0 + MINUTE, url: `${SITE}/c/dresses`, blocked: 'net::ERR_BLOCKED_BY_CLIENT', sent: ['_dyid', '_dyid_server'] })], T0 - 1);
  assert.equal(step(blocked, 'errors').status, 'differs');
  assert.match(step(blocked, 'errors').text, /^Every DY request went through: api_dynamic\.js: blocked .* on 1 of 2 page loads\./);
  assert.equal(step(blocked, 'setup').status, 'differs');
  assert.equal(step(blocked, 'setup').still, undefined);
});

test('a step differs when its page shows a differing check it didn’t use to read', () => {
  // The category's path is right, but its context was set after DY's scripts ran.
  const q = qaReport([...HOME(), ...shopLoad(MINUTE, '/c/dresses', { type: 'CATEGORY', data: ['Women'] }, [SYNC([])], { contextAt: 150 })], T0 - 1);
  const category = step(q, 'category');
  assert.equal(category.status, 'differs');
  assert.equal(category.text, 'Set before the scripts run: Set at +150 ms, after api_dynamic.js ran at +90 ms. Otherwise: CATEGORY · Women, added to the category map.');
  assert.deepEqual([category.show?.page, category.show?.load, category.show?.key], ['context', T0 + MINUTE, 'context.before|Set before the scripts run']);
  assert.equal(step(q, 'home').status, 'ok');
  // Seen on two page loads: said once, with how often.
  const both = qaReport([...HOME(), ...shopLoad(MINUTE, '/c/dresses', { type: 'CATEGORY', data: ['Women'] }, [SYNC([])], { contextAt: 150 }), ...shopLoad(2 * MINUTE, '/c/shoes', { type: 'CATEGORY', data: ['Women', 'Shoes'] }, [SYNC([])], { contextAt: 150 })], T0 - 1);
  assert.match(step(both, 'category').text, /after api_dynamic\.js ran at \+90 ms\. Seen 2 times on this journey\. Otherwise: CATEGORY · Women › Shoes/);
});

test('a Remove from Cart joins the Cart step, and is held to its productId, quantity and value', () => {
  const sync = (cart: unknown[]): [number, string, Record<string, unknown>] => [600, 'Sync Cart', { dyType: 'sync-cart-v1', value: 0, currency: 'GBP', cart }];
  const good = qaReport([...journey(), ...shopLoad(6 * MINUTE, '/basket', { type: 'CART', data: [] }, [[300, 'Remove from Cart', { dyType: 'remove-from-cart-v1', value: 25, currency: 'GBP', productId: 'SKU-1', quantity: 1, cart: [] }], sync([])])], T0 - 1);
  assert.deepEqual([step(good, 'cart').status, step(good, 'cart').text], ['ok', '0 SKUs, the same as Sync Cart. Remove from Cart: productId SKU-1 · quantity 1 · value 25 · 0 items.']);
  const bad = qaReport([...journey(), ...shopLoad(6 * MINUTE, '/basket', { type: 'CART', data: [] }, [[300, 'Remove from Cart', { dyType: 'remove-from-cart-v1', currency: 'GBP', productId: 'SKU-9', cart: [] }], sync([])])], T0 - 1);
  const cart = step(bad, 'cart');
  assert.equal(cart.status, 'differs');
  assert.deepEqual(cart.checks.filter((c) => c.status === 'differs').map((c) => c.label), ['Remove from Cart: value', 'Remove from Cart: quantity', 'Remove from Cart: The SKU removed was in the cart']);
  assert.match(cart.text, / Otherwise: 0 SKUs, the same as Sync Cart\.$/);
  assert.equal(cart.show?.page, 'events');
});

test('page changes without a reload: a step of their own, with one page view for each', () => {
  const url = `${SITE}/c/men`;
  const spa = (ctx: boolean, views: number) => shopLoad(MINUTE, '/c/men', { type: 'CATEGORY', data: ['Men'] }, [SYNC([])], {
    extra: [
      (t0) => note(t0 + 6000, 'url-change', { how: 'pushState', url: `${SITE}/p/sku-1` }, url),
      ...(ctx ? [(t0: number) => note(t0 + 6100, 'context', { value: { type: 'PRODUCT', data: ['SKU-1'] }, by: [`${SITE}/app.js:1:200`] }, `${SITE}/p/sku-1`)] : []),
      ...Array.from({ length: views }, (_x, i) => (t0: number) => uia(t0 + 6200 + i * 100, { type: 'PRODUCT', data: ['SKU-1'] }, `${SITE}/p/sku-1`)),
      (t0) => note(t0 + 20_000, 'user-click', { selector: '#x', tag: 'a', text: 'x' }, `${SITE}/p/sku-1`),
    ],
  });
  // No page changed without a reload: the step isn't listed.
  assert.equal(step(qaReport(journey(), T0 - 1), 'route'), undefined);
  const ok = qaReport([...HOME(), ...spa(true, 1)], T0 - 1);
  assert.deepEqual([step(ok, 'route').status, step(ok, 'route').text], ['ok', 'The context changed with the page change, and DY got one page view for it.']);
  assert.equal(ok.steps.findIndex((s) => s.id === 'route'), ok.steps.findIndex((s) => s.id === 'cart') + 1);
  // It counts once the site does it.
  assert.equal(ok.total, 11);
  // The context stayed: the page-change step's finding, not the category's.
  const stale = qaReport([...HOME(), ...spa(false, 0)], T0 - 1);
  assert.deepEqual([step(stale, 'route').status, step(stale, 'route').text], ['differs', 'Changes with the URL: The URL changed to /p/sku-1 at +6.00 s, but the context stayed CATEGORY · Men.']);
  assert.deepEqual([step(stale, 'category').status, step(stale, 'category').show?.index], ['ok', 0]);
  // The context followed, and DY got no page view for it, or two.
  const none = step(qaReport([...HOME(), ...spa(true, 0)], T0 - 1), 'route');
  assert.deepEqual([none.status, none.text], ['differs', 'One page view for each page change: No page view after the page changed to /p/sku-1 (PRODUCT · SKU-1), so DY didn’t count it.']);
  const two = qaReport([...HOME(), ...spa(true, 2)], T0 - 1);
  assert.match(step(two, 'route').text, /^One page view for each page change: 2 page views after the page changed to \/p\/sku-1 \(PRODUCT · SKU-1\): DY counts each one\./);
  // The load's page views are the page-change step's to count: the category it landed on still passes.
  assert.equal(step(two, 'category').status, 'ok');
});

test('API calls from the browser: a step once there are some, held to the IDs and the consent the page has', () => {
  assert.equal(step(qaReport(journey(), T0 - 1), 'api'), undefined);
  const q = qaReport([...journey(), ...choose(T0 + 5 * MINUTE + 2000, { url: `${SITE}/account` })], T0 - 1);
  const api = step(q, 'api');
  assert.deepEqual([api.status, api.optional, api.show?.page], ['ok', true, 'api']);
  assert.equal(api.text, '1 Choose call from the browser. The call that sent IDs named one device: one dyid and dyid_server, and one session. The consent each call sent matched the page.');
  assert.deepEqual(q.steps.map((s) => s.id).slice(-4), ['api', 'engagement', 'consent', 'errors']);
  // Another visitor than the cookies name.
  const other = step(qaReport([...journey(), ...choose(T0 + 5 * MINUTE + 2000, { url: `${SITE}/account`, ids: { dyid: '999', dyid_server: '999', session: 's' } })], T0 - 1), 'api');
  assert.equal(other.status, 'differs');
  assert.match(other.text, /^IDs sent match the DY cookies on the page: 1 of 1 call sent user\.dyid/);
});

test('a step that can’t be tested says why, and a developer’s file can fill it', () => {
  const noOrder = journey().filter((e) => !(e.k === 'dy' && JSON.stringify(e.body ?? '').includes('purchase-v1')));
  const q = qaReport(noOrder, T0 - 1, { notTested: { confirmation: 'no test card' }, skipped: ['consent'] });
  const c = step(q, 'confirmation');
  assert.deepEqual([c.status, c.reason, c.text, stepWord(c), whyNotTested(c)], ['todo', 'no test card', 'Not tested: no test card.', 'Not tested', 'no test card']);
  assert.equal(outcomeLine(q.counts), '8 seen pass · 1 not tested');
  // Nothing is left to do: the reason stands in for the step.
  assert.equal(q.next, null);
  // A reason never hides a result.
  assert.equal(step(qaReport(journey(), T0 - 1, { notTested: { confirmation: 'no test card' } }), 'confirmation').status, 'ok');
  // The developer's HAR of a test order, judged like any log, fills the step.
  const har = qaReport(journey(), T0 - 1);
  const filled = qaReport(noOrder, T0 - 1, { notTested: { confirmation: 'no test card' }, attached: [{ id: 'confirmation', file: 'order.har', step: step(har, 'confirmation'), fixes: [] }] });
  assert.deepEqual([step(filled, 'confirmation').status, step(filled, 'confirmation').from, step(filled, 'confirmation').reason], ['ok', 'order.har', undefined]);
});

test('one cause, many steps: DY never told of the consent blocks the steps that wait on it', () => {
  const st = (t: number): LogEntry => req(t, `https://st-eu.dynamicyield.com/st?sec=${SECTION}&noConsent=true`, { params: { noConsent: 'true' }, status: 200, tEnd: t + 50 });
  const quiet = (t0: number, path = '/') => [...load({ t0, url: `${SITE}${path}`, consentValue: {} }).filter((e) => !(e.k === 'dy' && e.url.includes('/uia'))), st(t0 + 140)];
  const accept = note(T0 + 3000, 'user-click', { selector: '#usercentrics-cmp-ui >>> #accept', tag: 'button', role: 'button', text: 'Alles Akzeptieren', attrs: { id: 'accept', 'aria-label': 'Alles Akzeptieren' }, link: false });
  const q = qaReport([...quiet(T0), accept, ...quiet(T0 + MINUTE, '/c/dresses')], T0 - 1);
  assert.equal(step(q, 'consent').status, 'missed');
  const home = step(q, 'home');
  assert.deepEqual([home.status, home.blockedBy, stepWord(home)], ['todo', 'consent', 'Blocked by Consent']);
  assert.equal(home.text, 'DY wasn’t told the visitor consented, so nothing for this step could reach it. Fix Consent, then test this step again.');
  assert.deepEqual(q.steps.filter((s) => s.blockedBy).map((s) => s.id), ['home', 'category', 'product', 'cart', 'confirmation', 'login', 'identity']);
  assert.equal(outcomeLine(q.counts), '2 seen pass · 1 tried, DY saw nothing · 7 blocked by Consent');
  // Nothing to do next until Consent is fixed.
  assert.equal(q.next, null);
});
