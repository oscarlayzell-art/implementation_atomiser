import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eventsReport, isCustom, shows, type EventRow, type EventsReport } from '../src/checks/events.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { SITE, T0, dpx, load, note, page, uia, type LoadOptions } from './fixtures.ts';

const PRODUCT = { type: 'PRODUCT', data: ['SKU-1'] };
const ADD = { dyType: 'add-to-cart-v1', value: 20, currency: 'GBP', productId: 'SKU-1', quantity: 2, cart: [{ productId: 'SKU-9', quantity: 1, itemPrice: 5 }, { productId: 'SKU-1', quantity: 2, itemPrice: 10 }] };

/** A product page load whose uia carries its context, with events at ms from the start. */
function productLoad(events: Array<[number, string, Record<string, unknown> | null]>, o: LoadOptions & { ctx?: unknown; views?: unknown[] } = {}): LogEntry[] {
  const url = o.url ?? `${SITE}/p/sku-1`;
  const ctx = o.ctx ?? PRODUCT;
  const t0 = o.t0 ?? T0;
  return load({ contextValue: ctx, url, ...o })
    .filter((e) => !(e.k === 'dy' && e.kind === 'pageview' && !e.body))
    .concat((o.views ?? [ctx]).map((v, i) => uia(t0 + 200 + i * 300, v, url)))
    .concat(events.map(([ms, name, props]) => dpx(t0 + ms, name, props, url)));
}

function rows(r: EventsReport): EventRow[] {
  return r.groups.flatMap((g) => g.rows);
}

function row(r: EventsReport, name: string): EventRow {
  const found = rows(r).find((x) => x.name === name || x.label === name);
  assert.ok(found, `no row ${name}`);
  return found;
}

function prop(x: EventRow, key: string) {
  return x.props.find((p) => p.key === key);
}

test('an Add to Cart as DY defines it passes, and its value is price times quantity of the items added', () => {
  const r = eventsReport(productLoad([[5000, 'Add to Cart', ADD]]));
  const add = row(r, 'Add to Cart');
  assert.equal(add.status, 'ok');
  assert.equal(add.label, 'Add to Cart');
  assert.equal(add.summary, 'productId SKU-1 · quantity 2 · value 20 · 2 items');
  assert.equal(prop(add, 'value')?.check, 'Price × quantity: 10 × 2');
  assert.equal(prop(add, 'productId')?.check, "The product page's SKU");
  assert.equal(add.differs, 0);
  assert.ok(add.checked >= 6);
  assert.deepEqual(r.counts, { all: 2, dpx: 1, uia: 1, differs: 0 });
  assert.equal(row(r, 'Page view').status, 'ok');
  assert.equal(prop(row(r, 'Page view'), 'type')?.check, 'PRODUCT');
});

test('Add to Cart: the whole cart as value, numbers as text, a missing quantity and another SKU each differ', () => {
  const whole = row(eventsReport(productLoad([[5000, 'Add to Cart', { ...ADD, value: 25 }]])), 'Add to Cart');
  assert.equal(whole.status, 'differs');
  assert.equal(prop(whole, 'value')?.check, 'The whole cart (25), not the items added (20)');
  assert.equal(whole.fix, 'Send price times quantity of the items added');

  const text = row(eventsReport(productLoad([[5000, 'Add to Cart', { ...ADD, value: '20.00' }]])), 'Add to Cart');
  assert.equal(prop(text, 'value')?.status, 'differs');
  assert.equal(prop(text, 'value')?.check, 'Text, not a number');
  assert.equal(prop(text, 'value')?.sent, '"20.00"');
  assert.equal(text.fix, 'Send numbers without quotes');

  const { quantity: _q, ...noQty } = ADD;
  const missing = row(eventsReport(productLoad([[5000, 'Add to Cart', noQty]])), 'Add to Cart');
  assert.equal(prop(missing, 'quantity')?.check, 'Missing');
  assert.equal(missing.status, 'differs');

  const variant = row(eventsReport(productLoad([[5000, 'Add to Cart', { ...ADD, productId: 'SKU-1-RED', cart: [{ productId: 'SKU-1-RED', quantity: 2, itemPrice: 10 }] }]])), 'Add to Cart');
  assert.equal(prop(variant, 'productId')?.check, 'The context says "SKU-1"');
  assert.equal(prop(variant, 'productId')?.fix, 'Check both SKUs in the feed. Picking another variant before adding explains a difference');

  const numberId = row(eventsReport(productLoad([[5000, 'Add to Cart', { ...ADD, productId: 1 }]])), 'Add to Cart');
  assert.equal(prop(numberId, 'productId')?.check, 'A number, not a string');

  const items = row(eventsReport(productLoad([[5000, 'Add to Cart', { ...ADD, cart: [{ productId: 'SKU-1', quantity: '2' }] }]])), 'Add to Cart');
  assert.equal(prop(items, 'cart')?.check, 'item 1 incomplete');
  assert.equal(prop(items, 'item 1')?.check, 'quantity is text, no itemPrice');
});

test('Purchase: an order number, sent once, with SKUs this visit added', () => {
  const cart = [{ productId: 'SKU-1', quantity: 2, itemPrice: 10 }];
  const buy = { dyType: 'purchase-v1', value: 20, currency: 'GBP', uniqueTransactionId: 'ORDER-1', cart };
  const log = [
    ...productLoad([[5000, 'Add to Cart', { ...ADD, cart }]]),
    ...productLoad([[400, 'Purchase', buy]], { t0: T0 + 60_000, ctx: { type: 'OTHER', data: ['confirmation'] }, url: `${SITE}/thanks` }),
  ];
  const ok = row(eventsReport(log), 'Purchase');
  assert.equal(ok.status, 'ok');
  assert.equal(prop(ok, 'value')?.check, 'The items add up to it (20)');
  assert.equal(ok.checks.find((c) => c.id === 'event.skus')?.status, 'ok');

  const twice = eventsReport([
    ...productLoad([[5000, 'Add to Cart', { ...ADD, cart }]]),
    ...productLoad([[400, 'Purchase', buy], [3000, 'Purchase', { ...buy, uniqueTransactionId: 'ORDER-2' }]], { t0: T0 + 60_000, ctx: { type: 'OTHER' }, url: `${SITE}/thanks` }),
  ]);
  const second = rows(twice).filter((x) => x.label === 'Purchase')[0];
  assert.equal(second.checks.find((c) => c.id === 'purchase.once')?.status, 'differs');
  assert.match(second.checks.find((c) => c.id === 'purchase.once')!.detail, /with another uniqueTransactionId, so DY counts the revenue again/);

  const { uniqueTransactionId: _id, ...noId } = buy;
  const none = row(eventsReport(productLoad([[400, 'Purchase', { ...noId, cart: [{ productId: 'SKU-7', quantity: 1, itemPrice: 20 }] }]])), 'Purchase');
  assert.equal(prop(none, 'uniqueTransactionId')?.check, 'Missing, so a reload counts the revenue twice');
  assert.equal(none.fix, 'Send the order number as uniqueTransactionId');
  assert.equal(none.checks.find((c) => c.id === 'event.skus')?.status, 'unknown', 'no Add to Cart in this visit');

  const shipping = row(eventsReport(productLoad([[400, 'Purchase', { ...buy, value: 24.99 }]])), 'Purchase');
  assert.equal(prop(shipping, 'value')?.status, 'unknown', 'shipping or a discount can explain it');

  // An item left from an earlier visit: no Add to Cart in this visit sent it, but the Add to Cart's
  // cart listed it, so its SKU reached DY the same way.
  const kept = [{ productId: 'SKU-OLD', quantity: 1, itemPrice: 50 }, ...cart];
  const returning = row(eventsReport([
    ...productLoad([[5000, 'Add to Cart', { ...ADD, cart: kept }]]),
    ...productLoad([[400, 'Purchase', { ...buy, value: 70, cart: kept }]], { t0: T0 + 60_000, ctx: { type: 'OTHER' }, url: `${SITE}/thanks` }),
  ]), 'Purchase');
  const skus = returning.checks.find((c) => c.id === 'event.skus')!;
  assert.equal(skus.status, 'ok');
  assert.equal(skus.detail, 'All 2 SKUs match an Add to Cart or an earlier cart.');
  const stranger = row(eventsReport([
    ...productLoad([[5000, 'Add to Cart', { ...ADD, cart }]]),
    ...productLoad([[400, 'Purchase', { ...buy, value: 70, cart: kept }]], { t0: T0 + 60_000, ctx: { type: 'OTHER' }, url: `${SITE}/thanks` }),
  ]), 'Purchase');
  assert.equal(stranger.checks.find((c) => c.id === 'event.skus')?.detail, 'SKU-OLD is in the cart, but no Add to Cart in this visit sent it, and no earlier cart listed it.');
});

test('Sync Cart: optional, so only its values are judged', () => {
  const cart = [{ productId: 'SKU-1', quantity: 2, itemPrice: 10 }, { productId: 'SKU-OLD', quantity: 1, itemPrice: 5 }];
  const sync = { dyType: 'sync-cart-v1', value: 25, cart };
  const log = [
    ...productLoad([[150, 'Sync Cart', sync], [5000, 'Add to Cart', { ...ADD, cart }]]),
    ...productLoad([], { t0: T0 + 60_000, ctx: { type: 'HOMEPAGE' }, url: `${SITE}/` }),
  ];
  const r = eventsReport(log);
  const s = row(r, 'Sync Cart');
  assert.equal(prop(s, 'value')?.status, 'ok');
  assert.equal(s.checks.find((c) => c.id === 'event.skus')?.status, 'unknown', 'Sync Cart fired before this visit added anything');
  // Some sites send it after each cart change, some never (Oscar, 14 Dec 2026): a note, never a fault.
  const tab = r.checks.find((c) => c.id === 'event.sync');
  assert.equal(tab?.status, 'na');
  assert.equal(tab?.label, 'Sync Cart (optional)');
  assert.equal(tab?.detail, 'Sent 1 time, on 1 of 2 page loads. Not every site needs it, and some send it after each cart change instead; its values are checked on each event.');
  assert.equal(r.groups[0].checks.find((c) => c.id === 'event.sync'), undefined, 'a page load without it is not marked');
  assert.equal(eventsReport(productLoad([[5000, 'Add to Cart', ADD]])).checks.find((c) => c.id === 'event.sync')?.status, 'na');

  // A Sync Cart after an Add to Cart should list the SKU just added.
  const after = (items: typeof cart) => row(eventsReport(productLoad([[5000, 'Add to Cart', ADD], [7000, 'Sync Cart', { ...sync, value: 25, cart: items }]])), 'Sync Cart')
    .checks.find((c) => c.id === 'event.synced');
  assert.equal(after(cart)?.status, 'ok');
  assert.equal(after(cart)?.detail, 'The SKU added since the last cart is in it.');
  const lost = after([{ productId: 'SKU-7', quantity: 2, itemPrice: 10 }, { productId: 'SKU-OLD', quantity: 1, itemPrice: 5 }]);
  assert.equal(lost?.status, 'differs');
  assert.match(lost!.detail, /^SKU-1 was added at \d\d:\d\d:\d\d, but isn’t in this cart\.$/);
  assert.equal(lost?.fix, 'Send the same SKU in Add to Cart and in the cart: the product feed’s SKU in both');

  const wrong = row(eventsReport(productLoad([[150, 'Sync Cart', { ...sync, value: 20 }]])), 'Sync Cart');
  assert.equal(prop(wrong, 'value')?.check, 'The items add up to 25');
  assert.equal(wrong.fix, "Send the whole cart's value: price times quantity of every item");
});

test('an empty Sync Cart is worth exactly 0: the cent of rounding allowed on items is not allowed there (0.7.37)', () => {
  const empty = (value: number) => row(eventsReport(productLoad([[150, 'Sync Cart', { dyType: 'sync-cart-v1', value, cart: [] }]])), 'Sync Cart');
  assert.deepEqual([prop(empty(0.01), 'value')?.status, prop(empty(0.01), 'value')?.check], ['differs', 'The cart is empty, so its value is 0']);
  assert.equal(empty(0.01).fix, "Send the whole cart's value: price times quantity of every item");
  assert.equal(prop(empty(0), 'value')?.status, 'ok');
  // With items, a cent of rounding still passes.
  const one = row(eventsReport(productLoad([[150, 'Sync Cart', { dyType: 'sync-cart-v1', value: 10.01, cart: [{ productId: 'SKU-1', quantity: 1, itemPrice: 10 }] }]])), 'Sync Cart');
  assert.equal(prop(one, 'value')?.status, 'ok');
});

test('Login, Signup, Newsletter and Identify need a CUID, with one CUID type', () => {
  const r = eventsReport(productLoad([
    [1000, 'Login', { dyType: 'login-v1', cuid: 'ab'.repeat(32), cuidType: 'he' }],
    [2000, 'Newsletter', { dyType: 'newsletter-subscription-v1', cuid: 'abc123', cuidType: 'customer_id' }],
    [3000, 'Signup', { dyType: 'signup-v1' }],
    [4000, 'Identify', { dyType: 'identify-v1', cuid: 'a/b' }],
  ]));
  assert.equal(row(r, 'Login').status, 'ok');
  assert.equal(row(r, 'Login').summary, 'cuidType he · cuid sent');
  assert.equal(prop(row(r, 'Signup'), 'cuid')?.check, 'Missing, with no hashedEmail: DY records a login with no one logged in');
  assert.equal(row(r, 'Signup').fix, 'Send the CUID (or hashedEmail), with one CUID type across the section');
  assert.equal(prop(row(r, 'Identify User'), 'cuid')?.check, "Contains /, which DY doesn't accept");
  assert.equal(prop(row(r, 'Identify User'), 'cuidType')?.check, 'Not sent, so DY uses the type id');
  const types = r.checks.find((c) => c.id === 'event.cuidType');
  assert.equal(types?.status, 'differs');
  assert.equal(types?.detail, 'he, customer_id and id (default) in this visit.');
});

test('hashedEmail stands in for cuid when it is a SHA-256 hash', () => {
  const hash = 'a'.repeat(40) + '0123456789abcdef01234567';
  const r = eventsReport(productLoad([
    [1000, 'Signup', { dyType: 'signup-v1', hashedEmail: hash }],
    [2000, 'Login', { dyType: 'login-v1', hashedEmail: hash }],
    [3000, 'Newsletter', { dyType: 'newsletter-subscription-v1', hashedEmail: 'someone@example.com' }],
    [4000, 'Identify', { dyType: 'identify-v1', hashedEmail: 'abc123' }],
    [5000, 'Login', { dyType: 'login-v1', hashedEmail: hash.toUpperCase() }],
  ]));
  const [signup] = rows(r).filter((x) => x.name === 'Signup');
  assert.equal(signup.status, 'ok');
  assert.equal(signup.summary, 'hashedEmail sent');
  assert.equal(prop(signup, 'hashedEmail')?.check, 'A SHA-256 hash (64 hex characters)');
  assert.equal(prop(signup, 'cuid')?.status, 'ok');
  assert.equal(prop(signup, 'cuidType'), undefined, 'no cuidType row when hashedEmail stands in');
  assert.equal(prop(row(r, 'Newsletter'), 'hashedEmail')?.check, 'A plain email, not hashed');
  assert.equal(row(r, 'Newsletter').status, 'differs');
  assert.equal(prop(row(r, 'Identify User'), 'hashedEmail')?.check, "6 hex characters, not SHA-256's 64");
  const logins = rows(r).filter((x) => x.name === 'Login');
  assert.deepEqual(logins.map((x) => x.status).sort(), ['differs', 'ok']);
  assert.ok(logins.some((x) => prop(x, 'hashedEmail')?.check.startsWith('Upper-case hex')));
  const types = r.checks.find((c) => c.id === 'event.cuidType');
  assert.equal(types?.status, 'ok');
  assert.equal(types?.detail, 'hashedEmail on all 5 events.');
});

test('custom events are listed with their properties, unchecked', () => {
  const r = eventsReport(productLoad([[5000, 'PDP View', { productId: 'SKU-1' }], [6000, '35% page scroll', null]]));
  const custom = row(r, 'PDP View');
  assert.equal(custom.status, 'custom');
  assert.equal(custom.summary, 'productId SKU-1');
  assert.deepEqual(custom.props.map((p) => [p.key, p.sent, p.status]), [['productId', '"SKU-1"', null]]);
  assert.equal(row(r, '35% page scroll').summary, 'No properties');
  assert.equal(r.counts.differs, 0);
});

test('the same event twice within a second differs', () => {
  const r = eventsReport(productLoad([[5000, 'Add to Cart', ADD], [5300, 'Add to Cart', ADD]]));
  const [later, first] = rows(r).filter((x) => x.label === 'Add to Cart');
  assert.equal(first.checks.find((c) => c.id === 'event.twice'), undefined);
  assert.equal(later.checks.find((c) => c.id === 'event.twice')?.detail, 'The same event, with the same properties, was sent 300 ms earlier.');
  assert.equal(later.fix, 'Look for a duplicate listener or a second tag');
});

test('page views: one per page load and context, none missing', () => {
  const two = eventsReport(productLoad([], { views: [PRODUCT, { type: 'PRODUCT', data: ['1'] }] }));
  const views = two.groups[0].checks.find((c) => c.id === 'event.views');
  assert.equal(views?.status, 'differs');
  assert.equal(views?.detail, '2 page views for 1 context on this page load. The one at +500 ms carried PRODUCT · 1, which the page never set. Both came within 300 ms, with no click between.');

  const none = eventsReport(productLoad([], { views: [] }));
  assert.equal(none.groups[0].checks.find((c) => c.id === 'event.views')?.detail, 'No uia page view on this page load.');

  // Before the visitor consents, DY collects nothing: no page view is expected.
  const declined = eventsReport(productLoad([], { views: [], consentValue: { accepted: false } })).groups[0].checks.find((c) => c.id === 'event.views');
  assert.equal(declined?.status, 'na');
  assert.match(declined?.detail ?? '', /^No page view, as expected: the page set DY\.userActiveConsent to accepted: false/);
  // Consent given during the load: whether DY counts that page isn't known.
  const consented = eventsReport(productLoad([], {
    views: [], consentValue: { accepted: false },
    extra: [(t0) => note(t0 + 4000, 'consent', { value: { accepted: true }, by: [`${SITE}/p/sku-1:9:1`], script: { src: null, inHead: false } }, `${SITE}/p/sku-1`)],
  })).groups[0].checks.find((c) => c.id === 'event.views');
  assert.equal(consented?.status, 'unknown');

  // A page request Chrome replaced before it loaded has no watcher and no page views: not a load.
  const replaced = eventsReport([page(T0 - 100, `${SITE}/p/sku-1`), ...productLoad([])]);
  assert.equal(replaced.groups.length, 1);
});

test('several currencies and a missing currency are notes, not faults', () => {
  const cur = (adds: Array<Record<string, unknown>>) =>
    eventsReport(productLoad(adds.map((p, i) => [5000 + i * 2000, 'Add to Cart', { ...ADD, ...p }] as [number, string, Record<string, unknown>]))).checks.find((c) => c.id === 'event.currency');

  // A section takes several currencies: each event's currency says which (Oscar, 14 Dec 2026).
  const mixed = cur([{}, { currency: 'EUR' }, {}]);
  assert.equal(mixed?.status, 'ok');
  assert.equal(mixed?.label, 'Currency on revenue events');
  assert.equal(mixed?.detail, 'GBP on 2 and EUR on 1 of 3 revenue events. A section takes several currencies: each event’s currency says which. The basket changed currency 2 times (GBP → EUR → GBP).');
  assert.equal(mixed?.fix, undefined);

  const one = cur([{}, {}]);
  assert.equal(one?.status, 'ok');
  assert.equal(one?.detail, 'GBP on all 2 revenue events.');

  // Without a currency DY uses the section's primary one, which the log doesn't show: info only.
  const some = cur([{}, { currency: undefined }]);
  assert.equal(some?.status, 'na');
  assert.equal(some?.detail, 'GBP on 1 of 2 revenue events. 1 other sends no currency, so DY counts it in the section’s primary currency, which this tool can’t see.');
  const noneSent = cur([{ currency: undefined }]);
  assert.equal(noneSent?.status, 'na');
  assert.equal(noneSent?.detail, 'No currency sent, so DY counts the revenue event in the section’s primary currency, which this tool can’t see.');
});

test('rows are newest first, in page loads newest first', () => {
  const log = [...productLoad([[5000, 'Add to Cart', ADD]]), ...productLoad([], { t0: T0 + 60_000, ctx: { type: 'HOMEPAGE' }, url: `${SITE}/` })];
  const r = eventsReport(log);
  assert.deepEqual(r.groups.map((g) => [g.path, g.type]), [['/', 'HOMEPAGE'], ['/p/sku-1', 'PRODUCT']]);
  assert.deepEqual(r.groups[1].rows.map((x) => x.label ?? x.name), ['Add to Cart', 'Page view']);
  assert.equal(r.pages, 2);
  assert.equal(r.since, T0 + 200);
});

test('an Add to Cart counts only if DY gets it before the next page context', () => {
  const cart = { type: 'CART', data: ['SKU-9', 'SKU-1'] };
  const url = `${SITE}/p/sku-1`;
  // Before the cart context's page view: fine, 43 ms to spare.
  const inTime = eventsReport(productLoad([[1000, 'Add to Cart', ADD]]).concat(uia(T0 + 1043, cart, url)));
  const ok = row(inTime, 'Add to Cart').checks.find((c) => c.id === 'event.order')!;
  assert.equal(ok.status, 'ok');
  assert.equal(ok.detail, 'DY got it while PRODUCT · SKU-1 was the latest page context, 43 ms before the next page view (CART · 2 SKUs).');
  assert.equal(inTime.checks.find((c) => c.id === 'event.order')?.detail, 'The Add to Cart reached DY before the next page context, the closest 43 ms before it.');

  // Sent as the shopper left, after the next page's page view: DY credits the next page.
  const next = load({ t0: T0 + 5000, url: `${SITE}/c/men`, contextValue: { type: 'CATEGORY', data: ['Men'] } })
    .filter((e) => !(e.k === 'dy' && e.kind === 'pageview' && !e.body))
    .concat(uia(T0 + 5600, { type: 'CATEGORY', data: ['Men'] }, `${SITE}/c/men`));
  const late = eventsReport([...productLoad([]), ...next, dpx(T0 + 5700, 'Add to Cart', ADD, url)]);
  const lateRow = row(late, 'Add to Cart');
  assert.equal(lateRow.status, 'differs');
  const order = lateRow.checks.find((c) => c.id === 'event.order')!;
  assert.equal(order.detail, "DY got the next page's context, CATEGORY · Men, 100 ms before this Add to Cart, so DY credits it to that page's campaigns.");
  assert.equal(order.fix, 'Send the event on the page where it happened, before the page sets its next context');
  assert.equal(late.checks.find((c) => c.id === 'event.order')?.detail, "The Add to Cart reached DY after the next page context, so DY credits it to that context's campaigns.");
});

test('an Add to Cart after picking a variant belongs to that variant’s context; a switch after the click doesn’t', () => {
  const url = `${SITE}/p/sku-1`;
  const variant = { type: 'PRODUCT', data: ['SKU-2'] };
  const click = (ms: number): LogEntry => note(T0 + ms, 'user-click', { selector: '#add', tag: 'button', text: 'Add to basket' }, url);
  // The visitor picks variant SKU-2 (its page view at +3000), then clicks Add at +4000.
  const picked = eventsReport(productLoad([[4200, 'Add to Cart', { ...ADD, productId: 'SKU-2' }]]).concat(uia(T0 + 3000, variant, url), click(4000)));
  assert.equal(row(picked, 'Add to Cart').checks.find((c) => c.id === 'event.order')?.status, 'ok');
  // The page sends a new context between the click and the event: DY credits the new one.
  const raced = eventsReport(productLoad([[4200, 'Add to Cart', ADD]]).concat(click(4000), uia(T0 + 4100, variant, url)));
  const late = row(raced, 'Add to Cart').checks.find((c) => c.id === 'event.order')!;
  assert.equal(late.status, 'differs');
  assert.equal(late.detail, "DY got a new page context, PRODUCT · SKU-2, 100 ms before this Add to Cart and after the click that sent it, so DY credits it to that context's campaigns, not to PRODUCT · SKU-1's.");
});

test('an Add to Cart of no items differs', () => {
  const add = row(eventsReport(productLoad([[5000, 'Add to Cart', { ...ADD, quantity: 0, value: 0 }]])), 'Add to Cart');
  assert.equal(prop(add, 'quantity')?.status, 'differs');
  assert.equal(prop(add, 'quantity')?.check, '0: no item added or removed');
  assert.equal(add.fix, 'Send how many items were added or removed: 1 or more');
});

test('page views in a burst: the page load says how many, once', () => {
  const url = `${SITE}/`;
  const log = load({ contextValue: { type: 'HOMEPAGE' }, url, extra: [
    (t0) => note(t0 + 1200, 'context', { value: { type: 'OTHER' }, by: [`${SITE}/app.js:1:500`] }, url),
    (t0) => note(t0 + 1700, 'context', { value: { type: 'HOMEPAGE' }, by: [`${SITE}/app.js:1:500`] }, url),
  ] })
    .filter((e) => !(e.k === 'dy' && e.kind === 'pageview' && !e.body))
    .concat([uia(T0 + 1000, { type: 'HOMEPAGE' }, url), uia(T0 + 1250, { type: 'OTHER' }, url), uia(T0 + 1750, { type: 'HOMEPAGE' }, url)]);
  const g = eventsReport(log).groups[0];
  const views = g.checks.find((c) => c.id === 'event.views')!;
  assert.equal(views.status, 'differs');
  assert.equal(views.detail, '3 page views within 750 ms at +1.00 s, with no click between them: HOMEPAGE, OTHER and HOMEPAGE. DY counts each one.');
  assert.match(views.fix!, /^Set the context once per page or route/);
  // Judged once, for the load: the rows carry no second verdict ("One page view at a time" went in 0.7.37).
  assert.ok(g.rows.every((r) => !r.checks.some((c) => c.id === 'event.burst')));
  assert.deepEqual(g.rows.map((r) => r.status), ['ok', 'ok', 'ok']);
});

test('a page view the visitor clicked for is no burst', () => {
  const url = `${SITE}/p/sku-1`;
  const log = load({ contextValue: { type: 'PRODUCT', data: ['SKU-1'] }, url, extra: [
    (t0) => note(t0 + 900, 'user-click', { selector: '#add', tag: 'button', text: 'Add to basket' }, url),
    (t0) => note(t0 + 1000, 'context', { value: { type: 'CART', data: ['SKU-1'] }, by: [`${SITE}/app.js:1:500`] }, url),
  ] })
    .filter((e) => !(e.k === 'dy' && e.kind === 'pageview' && !e.body))
    .concat([uia(T0 + 200, { type: 'PRODUCT', data: ['SKU-1'] }, url), uia(T0 + 1050, { type: 'CART', data: ['SKU-1'] }, url)]);
  const g = eventsReport(log).groups[0];
  assert.equal(g.checks.find((c) => c.id === 'event.views')?.status, 'ok');
  assert.ok(g.rows.every((r) => r.status !== 'differs'));
});

test('a page that loads itself again right after its page view counts twice, unless the visitor clicked', () => {
  const url = `${SITE}/`;
  const home = (t0: number, extra: NonNullable<LoadOptions['extra']> = []) => load({ t0, contextValue: { type: 'HOMEPAGE' }, url, extra })
    .filter((e) => !(e.k === 'dy' && e.kind === 'pageview' && !e.body))
    .concat(uia(t0 + 200, { type: 'HOMEPAGE' }, url));
  // The page view at +200 ms, then the page loads again at +800 ms with no click.
  const again = eventsReport([...home(T0), ...home(T0 + 800)]);
  const views = again.groups[0].checks.find((c) => c.id === 'event.views')!;
  assert.equal(views.status, 'differs');
  assert.equal(views.detail, 'This page load began 600 ms after the page before sent its page view, with no click between: the page loaded itself again, and DY counted a page view on each.');
  assert.match(views.fix!, /^Find what loads the page again/);
  assert.equal(again.groups[0].rows[0].status, 'ok', 'the load says it, not the row too');
  assert.equal(again.groups[1].checks.find((c) => c.id === 'event.views')?.status, 'ok');
  // A click on a link at +700 ms: the visitor moved on.
  const click = (t0: number) => note(t0 + 700, 'user-click', { selector: 'a', tag: 'a', text: 'Home' }, url);
  const clicked = eventsReport([...home(T0, [click]), ...home(T0 + 800)]);
  assert.equal(clicked.groups[0].checks.find((c) => c.id === 'event.views')?.status, 'ok');
  // Seconds later, it's a page view of its own.
  assert.equal(eventsReport([...home(T0), ...home(T0 + 5000)]).groups[0].checks.find((c) => c.id === 'event.views')?.status, 'ok');
});

test('Add to Cart with value null names the value its cart line gives', () => {
  const r = row(eventsReport(productLoad([[5000, 'Add to Cart', { ...ADD, value: null }]])), 'Add to Cart');
  assert.equal(prop(r, 'value')?.status, 'differs');
  assert.match(prop(r, 'value')?.check ?? '', /^Missing\. Its cart line gives price × quantity: \d/);
  assert.match(r.fix ?? '', /^Send price times quantity of the items added, as a number: here \d/);
});

test('hiding custom events keeps DY events, page views and custom problems under Differs', () => {
  const r = eventsReport(productLoad([[5000, 'Add to Cart', ADD], [6000, 'PLP tile click', { sku: 'A' }], [6300, 'PLP tile click', { sku: 'A' }], [6400, 'Unknown standard', { dyType: 'made-up-v1' }]]));
  const all = rows(r);
  const custom = all.filter(isCustom);
  assert.deepEqual(custom.map((x) => x.name), ['PLP tile click', 'PLP tile click']);
  assert.ok(!isCustom(row(r, 'Unknown standard')), 'an unchecked standard event is not custom');
  assert.ok(!all.some((x) => x.source === 'uia' && isCustom(x)));
  const twin = custom.find((x) => x.status === 'differs')!;
  assert.ok(twin, 'the repeat within a second differs');
  assert.ok(!shows(twin, 'all', false) && !shows(twin, 'dpx', false), 'hidden under All and dpx');
  assert.ok(shows(twin, 'differs', false), 'still under Differs');
  assert.ok(shows(twin, 'all', true));
  assert.ok(all.filter((x) => !isCustom(x)).every((x) => shows(x, 'all', false)));
});

test('a hashed email is a SHA-256: hashedEmail, or cuid with cuidType "he", and it matches the test login’s email (0.7.41)', async () => {
  const { createHash } = await import('node:crypto');
  const sha = (x: string) => createHash('sha256').update(x).digest('hex');
  const HE = sha('qa@example.com');
  const login = (props: Record<string, unknown>, extra: LogEntry[] = []) => row(eventsReport([...productLoad([[3000, 'Login', { dyType: 'login-v1', ...props }]]), ...extra]), 'Login');

  // cuidType "he": the cuid must be a hash too, not any text.
  assert.equal(prop(login({ cuid: HE, cuidType: 'he' }), 'cuid')?.check, 'A SHA-256 hash (64 hex characters)');
  const plain = login({ cuid: 'qa@example.com', cuidType: 'he' });
  assert.deepEqual([prop(plain, 'cuid')?.status, prop(plain, 'cuid')?.check], ['differs', 'A plain email, not hashed']);
  assert.equal(prop(login({ cuid: 'abc123', cuidType: 'customer_id' }), 'cuid')?.status, 'ok', 'other CUID types stay any text');

  // Go-live QA signed in with the test login: the bridge noted its email's SHA-256 only.
  const signedIn = (t: number, hash: string) => note(T0 + t, 'test-login', { emailHash: hash }, `${SITE}/login`);
  const same = login({ hashedEmail: HE }, [signedIn(2000, HE)]);
  assert.deepEqual([prop(same, 'hashedEmail')?.status, prop(same, 'hashedEmail')?.check], ['ok', "The test login's email, hashed"]);
  const other = login({ cuid: sha('QA@example.com'), cuidType: 'he' }, [signedIn(2000, HE)]);
  assert.equal(prop(other, 'cuid')?.status, 'differs');
  assert.match(prop(other, 'cuid')?.check ?? '', /^Not the SHA-256 of the test login's email \(lowercased\)/);
  // A sign-in after the event says nothing about it.
  assert.equal(prop(login({ hashedEmail: sha('x@example.com') }, [signedIn(9000, HE)]), 'hashedEmail')?.check, 'A SHA-256 hash (64 hex characters)');
});
