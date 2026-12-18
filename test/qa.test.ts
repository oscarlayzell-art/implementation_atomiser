import assert from 'node:assert/strict';
import { test } from 'node:test';
import { qaNote, qaReport, QA_STEPS } from '../src/checks/qa.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { DYID, dpx, note, T0 } from './fixtures.ts';
import { ADD, journey, LINE, MINUTE, shopLoad, SYNC } from './journey.ts';

const states = (log: LogEntry[], since = T0 - 1, skipped: Parameters<typeof qaReport>[2] = []) =>
  Object.fromEntries(qaReport(log, since, skipped).steps.map((s) => [s.id, s.status]));

test('the whole journey: every step but consent withdrawal seen pass', () => {
  const q = qaReport(journey(), T0 - 1);
  assert.deepEqual(q.steps.map((s) => s.title), QA_STEPS.map((s) => s.title));
  assert.deepEqual(Object.fromEntries(q.steps.map((s) => [s.id, s.status])), {
    home: 'ok', category: 'ok', product: 'ok', cart: 'ok', confirmation: 'ok', login: 'ok', identity: 'ok', consent: 'todo', engagement: 'todo',
  });
  // The API engagement step is optional: not tried, it stays out of the count.
  assert.deepEqual([q.done, q.total, q.loads], [7, 8, 6]);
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
    home: 'todo', category: 'todo', product: 'ok', cart: 'ok', confirmation: 'ok', login: 'ok', identity: 'ok', consent: 'todo', engagement: 'todo',
  });
  const q = qaReport(journey(), T0 + 10 * MINUTE);
  assert.deepEqual([q.done, q.total, q.loads], [0, 8, 0]);
  assert.equal(q.steps.find((s) => s.id === 'identity')?.text, 'Clear this site’s cookies, then open the home page.');
});

test('a skipped step leaves the count, unless it already passed', () => {
  const q = qaReport(journey(), T0 - 1, ['consent', 'home']);
  assert.equal(q.steps.find((s) => s.id === 'consent')?.status, 'na');
  assert.equal(q.steps.find((s) => s.id === 'consent')?.skipped, true);
  assert.equal(q.steps.find((s) => s.id === 'home')?.status, 'ok');
  assert.deepEqual([q.done, q.total], [7, 7]);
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
  // One line for what differs; each test carries what it judged, and the load marks for the strip.
  assert.equal(id.text, '_dyid_server isn’t renewed on 1 of 2 page loads.');
  const every = id.checks.find((c) => c.id === 'identity.every-load')!;
  assert.equal(every.value, '1 of 2');
  assert.deepEqual(every.loads?.map((l) => l.ok), [true, false]);
  assert.equal(id.checks.find((c) => c.id === 'identity.server')?.value, 'Set-Cookie');
  assert.equal(id.note, undefined);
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
  assert.equal(lines[0], 'Go-live QA on www.example.com, started 11 Dec 2026, 14:00:00: 7 of 7 steps seen pass');
  assert.equal(lines[1], '✓ Home: HOMEPAGE set at +20 ms, 70 ms before api_dynamic.js ran, and one page view.');
  assert.ok(lines.includes('– Consent: Skipped: doesn’t apply to this site.'));
  // The latest good Add to Cart passes the step, even after a later one differs.
  assert.ok(lines.some((l) => l.startsWith('✓ Product: Add to Cart: productId SKU-1')));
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
  assert.equal(qaNote(q, null, () => 'now').split('\n')[1], '! Home: Home page opened, but the context was OTHER.');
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

test('glance (15 Dec): a returning start is a note beside the finding, not part of it; one call renewing it is named', () => {
  const noRenewal = [
    ...shopLoad(MINUTE, '/', { type: 'HOMEPAGE' }, [SYNC([])]),
    ...shopLoad(2 * MINUTE, '/c/dresses', { type: 'CATEGORY', data: ['Women'] }, [SYNC([])]).filter((e) => e.k !== 'site-set-cookie' && !(e.k === 'cookie-change' && e.cookie.name === '_dyid_server')),
  ];
  const id = qaReport(noRenewal, T0).steps.find((s) => s.id === 'identity')!;
  assert.equal(id.status, 'differs');
  assert.ok(!id.text.includes('cookies already set'));
  assert.match(id.note ?? '', /^The run started with DY’s cookies already set\. To test a first visit, clear this site’s cookies before Home\.$/);
});

test('glance (15 Dec): the Add to Cart finding quotes a string SKU from the context', () => {
  const prod = shopLoad(0, '/p/sku-1', { type: 'PRODUCT', data: ['SKU-1'] }, [SYNC([]), [1500, 'Add to Cart', ADD('SKU-2', [LINE('SKU-2')])]]);
  const step = qaReport(prod, T0 - 1).steps.find((s) => s.id === 'product')!;
  assert.equal(step.status, 'differs');
  assert.match(step.text, /^Add to Cart: productId sent "SKU-2"; the context says "SKU-1"/);
  assert.equal(step.checks[0].value, '"SKU-2"');
  assert.ok(step.checks.every((c) => c.status !== 'ok' || c.value !== undefined));
});
