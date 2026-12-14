import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapshotRun } from '../src/checks/qa-runs.ts';
import { qaReport } from '../src/checks/qa.ts';
import { journeyOf, recordingOf, stepTitle } from '../src/checks/recording.ts';
import type { LogEntry } from '../src/shared/log.ts';
import {
  cleanUrl,
  neverReason,
  pageKey,
  pageKindOf,
  placesOrder,
  searchTerm,
  urlPattern,
} from '../src/shared/recheck.ts';
import { dpx, note, SITE, T0 } from './fixtures.ts';
import { ADD, LINE, MINUTE, shopLoad, SYNC } from './journey.ts';

// ---- Addresses ----------------------------------------------------------------------------------

test('recorded addresses lose sign-in, session and tracking parameters and the fragment', () => {
  assert.equal(cleanUrl(`${SITE}/p/1?colour=red&utm_source=mail&token=abc&sessionid=9#reviews`), `${SITE}/p/1?colour=red`);
  assert.equal(cleanUrl(`${SITE}/login?email=a%40b.c&password=x&next=/account`), `${SITE}/login?next=%2Faccount`);
});

test('search words make their own page; other parameters do not', () => {
  assert.equal(searchTerm(`${SITE}/search?q=Linen+Shirt`), 'Linen Shirt');
  assert.equal(pageKey(`${SITE}/search?q=Linen+Shirt`), `${SITE}/search?q=linen shirt`);
  assert.equal(pageKey(`${SITE}/p/1/?colour=red`), `${SITE}/p/1`);
  assert.equal(searchTerm(`${SITE}/c/dresses?sort=price`), null);
});

test('page kinds follow DY’s page type, with search and account pages from the address', () => {
  assert.equal(pageKindOf('HOMEPAGE', `${SITE}/`), 'home');
  assert.equal(pageKindOf('PRODUCT', `${SITE}/p/1`), 'product');
  assert.equal(pageKindOf('CATEGORY', `${SITE}/search?q=dress`), 'search');
  assert.equal(pageKindOf('OTHER', `${SITE}/search`), 'search');
  assert.equal(pageKindOf('OTHER', `${SITE}/my-account/orders`), 'account');
  assert.equal(pageKindOf(null, `${SITE}/`), 'home');
  assert.equal(pageKindOf('OTHER', `${SITE}/about-us`), 'other');
});

test('address patterns keep the section word and a locale, and star the rest', () => {
  assert.equal(urlPattern(`${SITE}/products/trail-jacket`), '/products/*');
  assert.equal(urlPattern(`${SITE}/en-gb/products/trail-jacket`), '/en-gb/products/*');
  assert.equal(urlPattern(`${SITE}/c/womens/dresses`), '/c/*/*');
  assert.equal(urlPattern(`${SITE}/trail-jacket-p12345.html`), '/*.html');
  assert.equal(urlPattern(`${SITE}/cart`), '/cart');
  assert.equal(urlPattern(`${SITE}/`), '/');
});

test('checkout and confirmation pages never run, and order buttons are never clicked', () => {
  assert.equal(neverReason(`${SITE}/checkout/payment`), 'checkout');
  assert.equal(neverReason(`${SITE}/de/kasse`), 'checkout');
  assert.equal(neverReason(`${SITE}/order-confirmation/123`), 'checkout');
  assert.equal(neverReason(`${SITE}/products/pay-as-you-go-sim`), null);
  for (const label of ['Place order', 'Pay now', 'Complete my purchase', 'Jetzt kaufen', 'Zahlungspflichtig bestellen', 'Passer la commande']) {
    assert.ok(placesOrder(label), label);
  }
  for (const label of ['Add to cart', 'Add to bag', 'Checkout', 'View basket']) assert.ok(!placesOrder(label), label);
});

// ---- A run's journey ------------------------------------------------------------------------------------

const click = (t: number, text: string, extra: Record<string, unknown> = {}, url = `${SITE}/`) =>
  note(t, 'user-click', { selector: `#${text.toLowerCase().replace(/\W+/g, '-')}`, tag: 'button', text, role: 'button', ...extra }, url);

/** Home with a cookie banner, a category, a product with a size picked then Add to Cart, the cart, a search, a sign-in, an order. */
function browsing(): LogEntry[] {
  const product = `${SITE}/products/linen-shirt`;
  const login = `${SITE}/login`;
  return [
    ...shopLoad(0, '/', { type: 'HOMEPAGE' }, [SYNC([])]),
    click(T0 + 3000, 'Accept all'),
    note(T0 + 3100, 'consent-changed', { value: { accepted: true } }),
    ...shopLoad(1 * MINUTE, '/c/shirts', { type: 'CATEGORY', data: ['Men', 'Shirts'] }, [SYNC([])]),
    ...shopLoad(2 * MINUTE, '/products/linen-shirt', { type: 'PRODUCT', data: ['SKU-1'] }, [SYNC([]), [9000, 'Add to Cart', ADD('SKU-1', [LINE('SKU-1')])]]),
    click(T0 + 2 * MINUTE + 5000, 'M', { attrs: { 'data-size': 'M' } }, product),
    click(T0 + 2 * MINUTE + 8500, 'Add to bag', {}, product),
    ...shopLoad(3 * MINUTE, '/cart', { type: 'CART', data: ['SKU-1'] }, [SYNC([LINE('SKU-1')])]),
    ...shopLoad(4 * MINUTE, '/search?q=linen&utm_source=x', { type: 'OTHER' }, [SYNC([LINE('SKU-1')])]),
    ...shopLoad(5 * MINUTE, '/login', { type: 'OTHER' }, [SYNC([LINE('SKU-1')]), [4000, 'Login', { dyType: 'login-v1', cuid: 'c0ffee', cuidType: 'id' }]]),
    note(T0 + 5 * MINUTE + 3000, 'user-login', { user: { selector: '#email', tag: 'input', text: '' }, password: { selector: '#password', tag: 'input', text: '' }, submit: { selector: '#sign-in', tag: 'button', text: 'Sign in' }, passwords: 1, fields: 2 }, login),
    ...shopLoad(6 * MINUTE, '/my-account', { type: 'OTHER' }, [SYNC([LINE('SKU-1')])]),
    ...shopLoad(7 * MINUTE, '/checkout/thank-you', { type: 'OTHER' }, [[300, 'Purchase', { dyType: 'purchase-v1', value: 25, currency: 'GBP', uniqueTransactionId: 'ORDER-1', cart: [LINE('SKU-1')] }]]),
  ];
}

test('the recording keeps each page with what DY did there on its own', () => {
  const found = recordingOf(browsing(), 'example.com');
  const byPath = new Map(found.pages.map((p) => [new URL(p.url).pathname, p]));
  assert.deepEqual([...byPath.keys()], ['/', '/c/shirts', '/products/linen-shirt', '/cart', '/search', '/login', '/my-account', '/checkout/thank-you']);
  assert.equal(byPath.get('/')!.kind, 'home');
  assert.equal(byPath.get('/products/linen-shirt')!.category, 'Men › Shirts');
  assert.deepEqual(byPath.get('/products/linen-shirt')!.signals, ['ctx:PRODUCT', 'event:sync-cart-v1']);
  assert.equal(byPath.get('/search')!.url, `${SITE}/search?q=linen`);
  assert.equal(byPath.get('/search')!.kind, 'search');
  assert.equal(byPath.get('/my-account')!.kind, 'account');
  assert.equal(byPath.get('/checkout/thank-you')!.never, 'order');
});

test('a click DY answered within 2 seconds is an action, with the choice made before it', () => {
  const { actions } = recordingOf(browsing(), 'example.com');
  const kinds = actions.map((a) => a.kind).sort();
  assert.deepEqual(kinds, ['cart', 'consent', 'login']);
  const cart = actions.find((a) => a.kind === 'cart')!;
  assert.equal(cart.target.text, 'Add to bag');
  assert.deepEqual(cart.before.map((b) => b.text), ['M']);
  assert.equal(cart.signal, 'event:add-to-cart-v1');
  const login = actions.find((a) => a.kind === 'login')!;
  assert.equal(login.signal, 'event:login-v1');
  assert.deepEqual(Object.keys(login.login!), ['user', 'password', 'submit']);
  // Never a typed value: the fields only.
  assert.ok(!JSON.stringify(login).includes('c0ffee'));
});

test('an event answers the last click before it: a size picked just before Add to Cart is a choice, and Sync Cart after consent is no click', () => {
  const product = `${SITE}/products/linen-shirt`;
  const log: LogEntry[] = [
    ...shopLoad(0, '/', { type: 'HOMEPAGE' }),
    click(T0 + 3000, 'Accept all'),
    note(T0 + 3100, 'consent-changed', { value: { accepted: true } }),
    dpx(T0 + 3200, 'Sync Cart', { dyType: 'sync-cart-v1', value: 0, currency: 'GBP', cart: [] }),
    ...shopLoad(1 * MINUTE, '/products/linen-shirt', { type: 'PRODUCT', data: ['SKU-1'] }, [[8900, 'Add to Cart', ADD('SKU-1', [LINE('SKU-1')])]]),
    click(T0 + MINUTE + 8300, 'M', {}, product),
    click(T0 + MINUTE + 8500, 'Add to bag', {}, product),
  ];
  const { actions } = recordingOf(log, 'example.com');
  assert.deepEqual(actions.map((a) => [a.kind, a.target.text, a.before.map((b) => b.text)]), [
    ['consent', 'Accept all', []],
    ['cart', 'Add to bag', ['M']],
  ]);
});

// ---- The journey a replay repeats --------------------------------------------------------------------

test('a run’s journey keeps the order the TAM went in, the sign-in opening its own page, and hands the test order back', () => {
  const steps = journeyOf(browsing(), 'example.com');
  assert.deepEqual(
    steps.map((s) => [s.kind, s.kind === 'page' ? new URL(s.url).pathname : s.label]),
    [
      ['page', '/'],
      ['consent', 'Accept the cookie banner'],
      ['page', '/c/shirts'],
      ['page', '/products/linen-shirt'],
      ['cart', 'Choose “M”, then Add to Cart'],
      ['page', '/cart'],
      ['page', '/search'],
      ['login', 'Sign in with the test login'],
      ['page', '/my-account'],
      ['order', 'Place the test order yourself'],
    ],
  );
  // The order is handed over from the last page before checkout, never from the checkout page itself.
  const order = steps.at(-1)!;
  assert.equal(neverReason(order.url), null);
  assert.equal(new URL(order.url).pathname, '/my-account');
  assert.ok(steps.every((s) => !neverReason(s.url)));
  assert.deepEqual(steps.map(stepTitle).slice(0, 5), ['Home', 'Cookie banner', 'Category', 'Product', 'Add to Cart']);
  // Never a typed value.
  assert.ok(!JSON.stringify(steps).includes('c0ffee'));
});

test('with no cookie banner clicked, the replay accepts whatever banner shows after the first page', () => {
  const log: LogEntry[] = [...shopLoad(0, '/', { type: 'HOMEPAGE' }), ...shopLoad(MINUTE, '/c/shirts', { type: 'CATEGORY', data: ['Shirts'] })];
  const steps = journeyOf(log, 'example.com');
  assert.deepEqual(steps.map((s) => s.kind), ['page', 'consent', 'page']);
  assert.equal(steps[1].action, undefined);
});

test('withdrawing consent is a step, with the clicks on the way; done on the thank-you page, it runs on the first page', () => {
  const thanks = `${SITE}/checkout/thank-you`;
  const log: LogEntry[] = [
    ...shopLoad(0, '/', { type: 'HOMEPAGE' }),
    click(T0 + 3000, 'Accept all'),
    note(T0 + 3100, 'consent-changed', { value: { accepted: true } }),
    ...shopLoad(MINUTE, '/cart', { type: 'CART', data: [] }),
    ...shopLoad(2 * MINUTE, '/checkout/thank-you', { type: 'OTHER' }, [[300, 'Purchase', { dyType: 'purchase-v1', value: 25, currency: 'GBP', uniqueTransactionId: 'ORDER-1', cart: [] }]]),
    click(T0 + 2 * MINUTE + 5000, 'Cookie settings', {}, thanks),
    click(T0 + 2 * MINUTE + 8000, 'Reject all', {}, thanks),
    note(T0 + 2 * MINUTE + 8100, 'consent-changed', { value: { accepted: false } }, thanks),
  ];
  const steps = journeyOf(log, 'example.com');
  assert.deepEqual(steps.map((s) => s.kind), ['page', 'consent', 'page', 'order', 'optout']);
  const out = steps.at(-1)!;
  assert.equal(new URL(out.url).pathname, '/');
  assert.deepEqual(out.action!.before.map((b) => b.text), ['Cookie settings']);
  assert.equal(out.action!.target.text, 'Reject all');
  assert.equal(out.label, '“Cookie settings”, then “Reject all”');
  assert.equal(new URL(steps[3].url).pathname, '/cart');
});

test('an order button is never a replay step, even when DY answered it', () => {
  const log: LogEntry[] = [
    ...shopLoad(0, '/', { type: 'HOMEPAGE' }),
    ...shopLoad(MINUTE, '/cart', { type: 'CART', data: [] }),
    click(T0 + MINUTE + 4000, 'Place order', {}, `${SITE}/cart`),
    dpx(T0 + MINUTE + 4200, 'Purchase', { dyType: 'purchase-v1', value: 25, currency: 'GBP', uniqueTransactionId: 'ORDER-1', cart: [] }, `${SITE}/cart`),
  ];
  const steps = journeyOf(log, 'example.com');
  assert.ok(!steps.some((s) => s.action && /place order/i.test(s.action.target.text)));
  assert.equal(steps.at(-1)!.kind, 'order');
});

test('a saved run keeps its journey and, for a replay, how the replay went', () => {
  const log = browsing();
  const report = qaReport(log, T0 - 1000, []);
  const journey = journeyOf(log, 'example.com');
  const base = { site: 'example.com', report, until: T0 + 8 * MINUTE, skipped: [], version: '0.7.8', fixes: { fixes: [], questions: [], working: [] } as never, coverage: {}, before: null };
  const byHand = snapshotRun({ ...base, endedBy: 'button', journey });
  assert.equal(byHand.journey!.length, journey.length);
  assert.equal(byHand.replay, undefined);
  const replay = snapshotRun({ ...base, endedBy: 'replay', journey, replay: { of: T0 - 60 * MINUTE, steps: 10, done: 10, newVisitor: true, pauses: ['Handed you the test order, and you placed it.'], problems: [] } });
  assert.equal(replay.endedBy, 'replay');
  assert.equal(replay.replay!.of, T0 - 60 * MINUTE);
  // An empty journey isn't kept.
  assert.equal(snapshotRun({ ...base, endedBy: 'button', journey: [] }).journey, undefined);
});
