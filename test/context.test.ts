import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextReport, formatChecks, type ContextReport } from '../src/checks/context.ts';
import { ctxOf, ctxText } from '../src/checks/signals.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { SITE, T0, ctxSeen, dpx, load, note, uia, type LoadOptions } from './fixtures.ts';

const PRODUCT = { type: 'PRODUCT', data: ['SKU-1'] };
const CATEGORY = { type: 'CATEGORY', data: ['Men', 'Jackets'] };

/** One page load: context set at +20 ms by the page, scripts run at +90 and +130 ms, uia at +200 ms. */
function one(o: LoadOptions & { ctx?: unknown; views?: unknown[] } = {}): LogEntry[] {
  const ctx = o.ctx ?? PRODUCT;
  const url = o.url ?? `${SITE}/p/sku-1`;
  return load({ contextValue: ctx, url, ...o, files: o.files ?? ['dynamic', 'static'] })
    .filter((e) => !(e.k === 'dy' && e.kind === 'pageview' && !e.body))
    .concat((o.views ?? [ctx]).map((v, i) => uia((o.t0 ?? T0) + 200 + i * 300, v, url)));
}

function find(r: ContextReport, id: string) {
  return [...r.timing, ...r.format, ...r.signals].find((c) => c.id === id);
}

test('a context set once by the page, before the scripts, passes', () => {
  const r = contextReport(one());
  assert.equal(r.ctx?.type, 'PRODUCT');
  assert.equal(r.by, 'by an inline script (line 12)');
  assert.deepEqual([...r.timing, ...r.format].map((c) => [c.id, c.status]), [
    ['context.before', 'ok'],
    ['context.own', 'ok'],
    ['context.steady', 'ok'],
    ['context.type', 'ok'],
    ['context.data', 'ok'],
  ]);
  assert.equal(find(r, 'context.before')?.detail, 'Set at +20 ms, 70 ms before api_dynamic.js ran.');
  assert.equal(find(r, 'context.received')?.status, 'ok');
  assert.equal(find(r, 'context.sku')?.status, 'unknown', 'no Add to Cart yet');
  assert.ok([...r.timing, ...r.format, ...r.signals].every((c) => c.status === 'differs' || !c.fix), 'fixes only on differs');
  assert.deepEqual(r.timeline.map((s) => s.text), [
    'Page request starts',
    'Context set: PRODUCT · SKU-1',
    'api_dynamic.js ran',
    'api_static.js ran',
    'uia page view sent: PRODUCT',
    'Page loaded',
  ]);
});

test('a late context, an OTHER from DY and a switch while loading each differ', () => {
  const late = contextReport(one({ contextAt: 150 }));
  assert.equal(find(late, 'context.before')?.status, 'differs');
  assert.equal(find(late, 'context.before')?.detail, 'Set at +150 ms, after api_dynamic.js ran at +90 ms.');
  assert.equal(find(late, 'context.before')?.fix, "Set the context once, in the page's own code, above the DY scripts");

  // No context from the page: DY's script sets OTHER itself.
  const other = contextReport(one({
    contextAt: null, views: [{ type: 'OTHER' }],
    extra: [(t0) => note(t0 + 95, 'context', { value: { type: 'OTHER' }, by: ['https://cdn-eu.dynamicyield.com/api/9876543/api_dynamic.js:1:500'] }, `${SITE}/p/sku-1`)],
  }));
  assert.equal(find(other, 'context.own')?.status, 'differs');
  assert.match(find(other, 'context.own')!.detail, /^DY set OTHER itself at \+95 ms, as the page hadn't set one\./);
  assert.equal(find(other, 'context.before')?.status, 'differs');

  // No context and no note from DY either: the page view says OTHER.
  const none = contextReport(one({ contextAt: null, views: [{ type: 'OTHER' }] }));
  assert.equal(find(none, 'context.own')?.status, 'differs');
  assert.equal(find(none, 'context.own')?.detail, 'The page set no context, so DY counted the page view as OTHER.');

  const switched = contextReport(one({
    ctx: CATEGORY,
    extra: [(t0) => note(t0 + 250, 'context', { value: PRODUCT, by: [`${SITE}/p/sku-1:40:3`] }, `${SITE}/p/sku-1`)],
    views: [CATEGORY, PRODUCT],
  }));
  assert.equal(find(switched, 'context.steady')?.status, 'differs');
  assert.equal(find(switched, 'context.steady')?.detail, 'Switched from CATEGORY · Men › Jackets to PRODUCT · SKU-1 at +250 ms, while the page loaded.');
});

test("values the page replaced before DY's script read the context are no switch, and their format isn't judged", () => {
  // A tag manager sets the cart context with numbers at +20 ms, then as strings at +40 ms; api_dynamic.js runs at +90 ms.
  const CART = { type: 'CART', data: ['10', '20'] };
  const r = contextReport(one({
    ctx: { type: 'CART', data: [10, 20] },
    url: `${SITE}/basket`,
    extra: [(t0) => note(t0 + 40, 'context', { value: CART, by: [`${SITE}/basket:40:3`] }, `${SITE}/basket`)],
    views: [CART],
  }));
  assert.equal(find(r, 'context.steady')?.status, 'ok');
  assert.equal(find(r, 'context.steady')?.detail, 'Set 2 different ways between +20 ms and +40 ms, before api_dynamic.js ran at +90 ms: DY read only the last.');
  assert.equal(find(r, 'context.data')?.status, 'ok');
  assert.equal(r.history[0].note, "Set again at +40 ms, before DY's script read it");
  assert.equal(r.history[0].status, 'ok');

  // Once DY's script has read it, a change while the page loads is still a switch.
  const after = contextReport(one({
    ctx: { type: 'CART', data: [10, 20] },
    url: `${SITE}/basket`,
    extra: [(t0) => note(t0 + 120, 'context', { value: CART, by: [`${SITE}/basket:40:3`] }, `${SITE}/basket`)],
    views: [{ type: 'CART', data: [10, 20] }, CART],
  }));
  assert.equal(find(after, 'context.steady')?.status, 'differs');
  assert.equal(find(after, 'context.data')?.status, 'differs', 'DY read the numbers');
});

test('a context assigned with no value says so', () => {
  const r = contextReport(one({
    contextAt: null, views: [],
    extra: [(t0) => note(t0 + 20, 'context', { by: [`${SITE}/p/sku-1:12:5`] }, `${SITE}/p/sku-1`)],
  }));
  assert.equal(find(r, 'context.before')?.status, 'differs');
  assert.equal(find(r, 'context.before')?.detail, 'The page set DY.recommendationContext to undefined at +20 ms, so DY had no context when api_dynamic.js ran at +90 ms.');
});

test('a change after the page loaded is a new page view, not a switch', () => {
  const r = contextReport(one({
    extra: [(t0) => note(t0 + 9000, 'context', { value: { type: 'CART', data: ['SKU-1'] }, by: [`${SITE}/p/sku-1:80:3`] }, `${SITE}/p/sku-1`)],
    views: [PRODUCT],
  }));
  assert.equal(find(r, 'context.steady')?.status, 'ok');
  assert.match(find(r, 'context.steady')!.detail, /Later it changed to CART · SKU-1 at \+9\.00 s, and DY counts each change as a page view\./);
  assert.equal(r.history[0].note, 'Changed at +9.00 s, after the page loaded, by an inline script (line 80)');
});

test("a change the visitor's click brought about is a page view, not a switch while loading", () => {
  // A shop whose window load event came at +61 s: at +29 s the visitor opened the
  // sign-in overlay, and the page set OTHER · SignIn over the cart's context.
  const CART = { type: 'CART', data: ['SKU-1'] };
  const SIGN_IN = { type: 'OTHER', data: ['SignIn'] };
  const url = `${SITE}/cart`;
  const r = contextReport(one({
    ctx: CART, url,
    extra: [
      (t0) => note(t0 + 400, 'user-click', { selector: 'a[aria-label="Login to your account"]', tag: 'a', text: 'Login' }, url),
      (t0) => note(t0 + 450, 'context', { value: SIGN_IN, by: [`${url}:80:3`] }, url),
    ],
    views: [CART, SIGN_IN],
  }));
  assert.equal(find(r, 'context.steady')?.status, 'ok');
  assert.match(find(r, 'context.steady')!.detail, /^Steady while the page loaded\. Later it changed to OTHER · SignIn at \+450 ms after a click, and DY counts each change as a page view\.$/);
  assert.equal(r.history[0].status, 'ok');
  assert.match(r.history[0].note, /^Changed at \+450 ms, after a click/);

  // The same change with no click is still a switch while the page loads.
  const alone = contextReport(one({
    ctx: CART, url,
    extra: [(t0) => note(t0 + 450, 'context', { value: SIGN_IN, by: [`${url}:80:3`] }, url)],
    views: [CART, SIGN_IN],
  }));
  assert.equal(find(alone, 'context.steady')?.status, 'differs');
});

test("DY's format: capitals, an array of strings, one SKU on a product page, lng as text", () => {
  const f = (v: unknown) => formatChecks(ctxOf(v)!).map((c) => [c.id, c.status, c.detail]);
  assert.deepEqual(f({ type: 'product', data: ['SKU-1'] })[0], ['context.type', 'differs', "product isn't in capitals."]);
  assert.deepEqual(f({ type: 'PDP', data: ['SKU-1'] })[0], ['context.type', 'differs', "PDP isn't one of DY's page types: HOMEPAGE, CATEGORY, PRODUCT, CART, OTHER, POST."]);
  assert.deepEqual(f({ type: 'PRODUCT', data: 'SKU-1' })[1], ['context.data', 'differs', 'data is a string, not an array.']);
  assert.deepEqual(f({ type: 'PRODUCT', data: [123] })[1], ['context.data', 'differs', 'data holds numbers, not only strings: 123.']);
  assert.deepEqual(f({ type: 'PRODUCT', data: ['A', 'B'] })[1], ['context.data', 'differs', 'data has 2 SKUs, not one.']);
  assert.deepEqual(f({ type: 'CART' })[1], ['context.data', 'differs', 'No data was sent. An empty cart sends [].']);
  assert.deepEqual(f({ type: 'CART', data: [] })[1], ['context.data', 'ok', 'An empty cart.']);
  assert.deepEqual(f({ type: 'HOMEPAGE' })[1], ['context.data', 'ok', "None, which HOMEPAGE doesn't need."]);
  assert.deepEqual(f({ type: 'CATEGORY', data: ['Men', 'Jackets'] })[1], ['context.data', 'ok', '2 levels: Men › Jackets.']);
  // Any lng is valid when it matches the product feed's locale (Oscar, 2026-12-14): never differs for en or en-GB.
  assert.deepEqual(f({ type: 'HOMEPAGE', lng: 'en' })[2], ['context.lng', 'na', "en, as the page set it: fine when it matches the product feed's locale. Only DY's localisation for Variations needs the form en_GB."]);
  assert.equal(f({ type: 'HOMEPAGE', lng: 'de' })[2][1], 'na');
  assert.equal(f({ type: 'HOMEPAGE', lng: 'en-GB' })[2][1], 'na');
  assert.deepEqual(f({ type: 'HOMEPAGE', lng: 'en_GB' })[2], ['context.lng', 'ok', "en_GB, in the form DY's localisation for Variations needs."]);
  assert.deepEqual(f({ type: 'HOMEPAGE', lng: '' })[2].slice(0, 2), ['context.lng', 'differs']);
  assert.deepEqual(f({ type: 'HOMEPAGE', lng: 7 })[2].slice(0, 2), ['context.lng', 'differs']);
  assert.equal(f({ type: 'HOMEPAGE' }).length, 2, 'no lng check when lng is not sent');
});

test('Add to Cart is checked against the product context in force when it fired', () => {
  const url = `${SITE}/p/sku-1`;
  const same = contextReport(one({ extra: [(t0) => dpx(t0 + 5000, 'Add to Cart', { dyType: 'add-to-cart-v1', productId: 'SKU-1', quantity: 1, value: 10 }, url)] }));
  assert.equal(find(same, 'context.sku')?.status, 'ok');
  assert.equal(find(same, 'context.sku')?.detail, 'Add to Cart sent productId SKU-1, the same SKU as the context.');

  const other = contextReport(one({ extra: [(t0) => dpx(t0 + 5000, 'Add to Cart', { dyType: 'add-to-cart-v1', productId: 'SKU-1-RED', quantity: 1, value: 10 }, url)] }));
  assert.equal(find(other, 'context.sku')?.status, 'differs');
  assert.equal(find(other, 'context.sku')?.detail, 'Add to Cart sent productId SKU-1-RED, but the context said SKU-1.');
  assert.equal(find(other, 'context.sku')?.fix, 'Check both SKUs in the feed. Picking another variant before adding explains a difference');

  const empty = contextReport(one({ extra: [(t0) => dpx(t0 + 5000, 'Add to Cart', { dyType: 'add-to-cart-v1', productId: '', quantity: 1, value: 10 }, url)] }));
  assert.equal(find(empty, 'context.sku')?.detail, 'Add to Cart sent an empty productId (""), but the context said SKU-1.');
  assert.equal(find(empty, 'context.sku')?.fix, 'Send the SKU of the product added as productId');
});

test('a cart context found by looking is dated from the page view that carried it, and checked against the adds', () => {
  const url = `${SITE}/p/sku-1`;
  const cart = { type: 'CART', data: ['SKU-9', 'SKU-1'] };
  const add = (t0: number) => dpx(t0 + 5000, 'Add to Cart', { dyType: 'add-to-cart-v1', productId: 'SKU-1', quantity: 1, value: 10 }, url);
  const log = one({
    extra: [add, (t0) => ctxSeen(t0 + 5400, cart, t0 + 4900, url), (t0) => uia(t0 + 5050, cart, url)],
  });
  const r = contextReport(log);
  const moment = r.moments.find((m) => m.ctx.type === 'CART')!;
  assert.equal(moment.source, 'seen');
  assert.equal(moment.at, 5050, 'dated from the uia that carried it first');
  assert.equal(find(r, 'context.cart')?.status, 'ok');
  assert.equal(find(r, 'context.sku')?.status, 'ok', 'the add fired while the context was still PRODUCT');

  const missing = contextReport(one({
    extra: [add, (t0) => ctxSeen(t0 + 5400, { type: 'CART', data: ['SKU-9'] }, t0 + 4900, url)],
  }));
  assert.equal(find(missing, 'context.cart')?.status, 'differs');
  assert.equal(find(missing, 'context.cart')?.detail, 'SKU-1 was added in this visit, but the cart context lists SKU-9, and no Remove from Cart was seen.');

  const sync = contextReport(one({
    ctx: { type: 'CART', data: ['SKU-1'] },
    views: [{ type: 'CART', data: ['SKU-1'] }],
    extra: [(t0) => dpx(t0 + 250, 'Sync Cart', { dyType: 'sync-cart-v1', value: 20, cart: [{ productId: 'SKU-1', quantity: 1, itemPrice: 10 }, { productId: 'SKU-2', quantity: 1, itemPrice: 10 }] }, url)],
  }));
  assert.equal(find(sync, 'context.cart')?.status, 'differs');
  assert.equal(find(sync, 'context.cart')?.detail, 'The cart context lists SKU-1, but Sync Cart lists SKU-1 and SKU-2.');
  assert.equal(find(sync, 'context.cart')?.fix, 'Build the cart context and Sync Cart from the same cart data');
});

test('an empty cart context differs when an Add to Cart before or after it listed an older item in the cart', () => {
  const url = `${SITE}/cart`;
  const empty = { type: 'CART', data: [] };
  // The product page's Add to Cart lists the whole cart: SKU-OLD from an earlier visit, and SKU-1.
  const product = one({ extra: [(t0) => dpx(t0 + 5000, 'Add to Cart', { dyType: 'add-to-cart-v1', productId: 'SKU-1', quantity: 1, value: 10, cart: [{ productId: 'SKU-OLD', quantity: 1, itemPrice: 50 }, { productId: 'SKU-1', quantity: 1, itemPrice: 10 }] })] });
  const cartPage = one({ t0: T0 + 20_000, url, ctx: empty, views: [empty] });
  const before = contextReport([...product, ...cartPage]);
  assert.equal(find(before, 'context.cart')?.status, 'differs');
  assert.equal(find(before, 'context.cart')?.detail, 'SKU-1 was added in this visit, and the Add to Cart 15.2 s before listed SKU-OLD in the cart, but the cart context lists nothing, and no Remove from Cart was seen.');

  // The cart page is the first page, and an add from its carousel lists the cart afterwards.
  const after = contextReport(one({
    url, ctx: empty, views: [empty],
    extra: [(t0) => dpx(t0 + 8000, 'Add to Cart', { dyType: 'add-to-cart-v1', productId: 'SKU-2', quantity: 1, value: 10, cart: [{ productId: 'SKU-OLD', quantity: 1, itemPrice: 50 }, { productId: 'SKU-2', quantity: 1, itemPrice: 10 }] }, url)],
  }));
  assert.equal(find(after, 'context.cart')?.status, 'differs');
  assert.equal(find(after, 'context.cart')?.detail, 'The cart context lists nothing, but the Add to Cart 7.8 s later listed SKU-OLD in the cart, and no Add to Cart for it came in between, so it was in the cart here already.');

  // Nothing to compare with: the first page, and no event lists the cart.
  assert.equal(find(contextReport(one({ url, ctx: empty, views: [empty] })), 'context.cart')?.status, 'unknown');
});

test('an Add to Cart DY gets after the next page context differs, as DY credits that context', () => {
  const url = `${SITE}/p/sku-1`;
  const cart = { type: 'CART', data: ['SKU-9', 'SKU-1'] };
  const add = (t0: number) => dpx(t0 + 5000, 'Add to Cart', { dyType: 'add-to-cart-v1', productId: 'SKU-1', quantity: 1, value: 10 }, url);

  // In time, just: the page had switched to CART 1 ms before, but that page view left 135 ms after.
  const near = contextReport(one({ extra: [(t0) => ctxSeen(t0 + 4999, cart, t0 + 4950, url), add, (t0) => uia(t0 + 5135, cart, url)] }));
  assert.equal(find(near, 'context.sku')?.status, 'ok', "checked against the product page's SKU, not the CART it switched to");
  assert.equal(find(near, 'context.order')?.status, 'ok');
  assert.equal(find(near, 'context.order')?.detail, 'Add to Cart: DY got it while PRODUCT · SKU-1 was the latest page context, 135 ms before the next page view (CART · 2 SKUs). The page itself switched to CART at about the same moment.');

  // Late: DY got the CART page view 40 ms before the Add to Cart.
  const late = contextReport(one({ extra: [(t0) => ctxSeen(t0 + 4980, cart, t0 + 4900, url), (t0) => uia(t0 + 4960, cart, url), add] }));
  assert.equal(find(late, 'context.sku')?.status, 'ok');
  assert.equal(find(late, 'context.order')?.status, 'differs');
  assert.equal(find(late, 'context.order')?.detail, "DY got a new page context, CART · 2 SKUs, 40 ms before this Add to Cart, so DY credits it to that context's campaigns, not to PRODUCT · SKU-1's.");
  assert.equal(find(late, 'context.order')?.fix, 'Send the event on the page where it happened, before the page sets its next context');
});

test('a page view whose context the page never set differs', () => {
  const r = contextReport(one({ views: [PRODUCT, { type: 'PRODUCT', data: ['1'] }] }));
  assert.equal(find(r, 'context.received')?.status, 'differs');
  assert.match(find(r, 'context.received')!.detail, /^The page view at \+500 ms carried PRODUCT · 1, but the page set PRODUCT · SKU-1\./);
});

test('on a single-page site the context has to follow the URL', () => {
  const url = `${SITE}/c/men`;
  const moved = (t0: number) => note(t0 + 6000, 'url-change', { how: 'pushState', url: `${SITE}/p/sku-1` }, url);
  const later = (ms: number) => (t0: number) => note(t0 + ms, 'user-click', { selector: '#x', tag: 'a', text: 'x' }, `${SITE}/p/sku-1`);
  const stale = contextReport(one({ ctx: CATEGORY, url, views: [CATEGORY], extra: [moved, later(9000)] }));
  assert.equal(find(stale, 'context.route')?.status, 'differs');
  assert.equal(find(stale, 'context.route')?.detail, 'The URL changed to /p/sku-1 at +6.00 s, but the context stayed CATEGORY · Men › Jackets.');

  // Changed, but seconds late: DY kept the last page's context until then.
  const late = contextReport(one({
    ctx: CATEGORY, url, views: [CATEGORY],
    extra: [moved, (t0) => note(t0 + 9600, 'context', { value: PRODUCT, by: [`${SITE}/app.js:1:200`] }, `${SITE}/p/sku-1`), later(12_000)],
  }));
  assert.equal(find(late, 'context.route')?.status, 'differs');
  assert.equal(find(late, 'context.route')?.detail, 'The URL changed to /p/sku-1 at +6.00 s, but the context changed only 3.6 s later, to PRODUCT · SKU-1: until then DY kept CATEGORY · Men › Jackets.');

  // The page left (or the log ends) before the context could change: nothing to judge yet.
  const left = contextReport(one({ ctx: CATEGORY, url, views: [CATEGORY], extra: [moved, later(6400)] }));
  assert.equal(find(left, 'context.route'), undefined);

  const followed = contextReport(one({
    ctx: CATEGORY, url, views: [CATEGORY],
    extra: [
      (t0) => note(t0 + 6000, 'url-change', { how: 'pushState', url: `${SITE}/p/sku-1` }, url),
      (t0) => note(t0 + 6100, 'context', { value: PRODUCT, by: [`${SITE}/app.js:1:200`] }, `${SITE}/p/sku-1`),
    ],
  }));
  assert.equal(find(followed, 'context.route')?.status, 'ok');
});

test('the category map places each product under the category it was opened from', () => {
  const cat = one({ ctx: CATEGORY, url: `${SITE}/c/jackets`, views: [CATEGORY] });
  const shirts = one({ t0: T0 + 30_000, ctx: { type: 'CATEGORY', data: ['Men', 'Shirts'] }, url: `${SITE}/c/shirts`, views: [{ type: 'CATEGORY', data: ['Men', 'Shirts'] }] });
  const back = one({ t0: T0 + 60_000, ctx: CATEGORY, url: `${SITE}/c/jackets`, views: [CATEGORY] });
  const product = one({ t0: T0 + 90_000 });
  const r = contextReport([...cat, ...shirts, ...back, ...product]);
  assert.equal(r.categories, 2);
  assert.deepEqual(r.reachedFrom, ['Men', 'Jackets']);
  const men = r.map[0];
  assert.equal(men.name, 'Men');
  assert.deepEqual(men.children.map((c) => [c.name, c.skus, c.current]), [
    ['Jackets', ['SKU-1'], true],
    ['Shirts', [], false],
  ]);
  assert.deepEqual(r.history.map((h) => ctxText(h.ctx)), ['PRODUCT · SKU-1', 'CATEGORY · Men › Jackets', 'CATEGORY · Men › Shirts', 'CATEGORY · Men › Jackets']);
});

test("the page's breadcrumb and language are kept for reference only", () => {
  const log = one({ extra: [(t0) => note(t0 + 301, 'dom-ready', { head: { count: 1, dy: [], links: [] }, page: { lang: 'en-GB', breadcrumb: ['Home', 'Men', 'Jackets'] } }, `${SITE}/p/sku-1`)] })
    .filter((e) => !(e.k === 'note' && e.kind === 'dom-ready' && !(e.data as { page?: unknown }).page));
  const r = contextReport(log);
  assert.deepEqual(r.reference, { breadcrumb: ['Home', 'Men', 'Jackets'], lang: 'en-GB', lng: null });
  assert.ok(!r.signals.some((c) => /breadcrumb/i.test(c.detail)), 'no verdict from page facts');
});

// A home page that sends HOMEPAGE, then OTHER, then HOMEPAGE again, a second after it loaded, with no click.
const HOME = { type: 'HOMEPAGE' };
const OTHER = { type: 'OTHER' };
const flipFlop = (click?: number): LogEntry[] => {
  const url = `${SITE}/`;
  const set = (ms: number, value: unknown) => (t0: number) => note(t0 + ms, 'context', { value, by: [`${SITE}/app.js:1:500`] }, url);
  return load({ contextValue: HOME, url, extra: [set(1200, OTHER), set(1700, HOME), ...(click ? [(t0: number) => note(t0 + click, 'user-click', { selector: '#x', tag: 'a', text: 'x' }, url)] : [])] })
    .filter((e) => !(e.k === 'dy' && e.kind === 'pageview' && !e.body))
    .concat([uia(T0 + 1000, HOME, url), uia(T0 + 1250, OTHER, url), uia(T0 + 1750, HOME, url)]);
};

test('a context set again moments later, with no click, is a burst DY counts as page views', () => {
  const steady = find(contextReport(flipFlop()), 'context.steady');
  assert.equal(steady?.status, 'differs');
  assert.equal(steady?.detail, 'HOMEPAGE at +20 ms, then OTHER at +1.20 s, then HOMEPAGE at +1.70 s: 2 changes within 1.7 s, with no click between. DY counts each change as a page view.');
  assert.match(steady!.fix!, /^Set the context once per page or route/);
});

test('a change the visitor clicked for is no burst', () => {
  // A click just before OTHER: OTHER is the visitor's move, but HOMEPAGE half a second later isn't.
  const steady = find(contextReport(flipFlop(1150)), 'context.steady');
  assert.equal(steady?.status, 'differs');
  assert.equal(steady?.detail, 'OTHER at +1.20 s, then HOMEPAGE at +1.70 s: a change within 500 ms, with no click between. DY counts each change as a page view.');
  // Changes seconds apart are page views of their own.
  const r = contextReport(one({
    extra: [(t0) => note(t0 + 9000, 'context', { value: { type: 'CART', data: ['SKU-1'] }, by: [`${SITE}/p/sku-1:80:3`] }, `${SITE}/p/sku-1`),
      (t0) => note(t0 + 12000, 'context', { value: PRODUCT, by: [`${SITE}/p/sku-1:80:3`] }, `${SITE}/p/sku-1`)],
  }));
  assert.equal(find(r, 'context.steady')?.status, 'ok');
});

test('a context the page empties, so that DY sends OTHER, differs', () => {
  const url = `${SITE}/`;
  const log = load({ contextValue: { type: 'HOMEPAGE' }, url, extra: [
    (t0) => note(t0 + 1500, 'context-changed', { how: 'seen', since: t0 + 1400 }, url),
    (t0) => note(t0 + 1620, 'context-changed', { value: { data: [], type: 'OTHER' }, how: 'seen', since: t0 + 1500 }, url),
    (t0) => note(t0 + 1900, 'context-changed', { value: { type: 'HOMEPAGE' }, how: 'seen', since: t0 + 1800 }, url),
  ] })
    .filter((e) => !(e.k === 'dy' && e.kind === 'pageview' && !e.body))
    .concat([uia(T0 + 200, { type: 'HOMEPAGE' }, url), uia(T0 + 1650, { type: 'OTHER', data: [] }, url), uia(T0 + 1920, { type: 'HOMEPAGE' }, url)]);
  const own = find(contextReport(log), 'context.own');
  assert.equal(own?.status, 'differs');
  assert.equal(own?.detail, 'The page emptied the context at +1.50 s, and the page view DY sent at +1.65 s carried OTHER: DY uses OTHER when it finds no context.');
  assert.match(own!.fix!, /^Replace the context with the next one in a single step/);
  // An OTHER the page sets itself, its caller seen, is the page's own.
  const own2 = find(contextReport(one({ ctx: { type: 'OTHER' }, url })), 'context.own');
  assert.equal(own2?.status, 'ok');
});

test('a load settles once loaded, its page view sent, and the context still for 2 s', () => {
  // Loaded at +500 ms, page view at +200 ms, context set at +20 ms: the page view starts the 2 s.
  const log = one();
  const r = contextReport(log);
  assert.equal(r.settleAt, T0 + 2200);
  // A change later (a route on a single-page site) starts the wait again.
  const later = contextReport(one({ extra: [(t0) => note(t0 + 6000, 'context', { value: CATEGORY, by: [`${SITE}/app.js:1:2`] }, `${SITE}/c/men`)] }));
  assert.equal(later.settleAt, T0 + 8000);
  // No load event or page view yet: wait 4 s for them at most.
  const bare = contextReport(load({ contextValue: PRODUCT, url: `${SITE}/p/sku-1`, files: [] }).filter((e) => !(e.k === 'note' && e.kind === 'load')));
  assert.equal(bare.settleAt, T0 + 4000);
});

test('each page of a single-page load is judged on its own, with the checks about it', () => {
  const url = `${SITE}/c/men`;
  const r = contextReport(one({
    ctx: CATEGORY, url, views: [CATEGORY],
    extra: [
      (t0) => note(t0 + 6000, 'url-change', { how: 'pushState', url: `${SITE}/p/sku-1` }, url),
      (t0) => note(t0 + 6100, 'context', { value: { type: 'PRODUCT', data: [123] }, by: [`${SITE}/app.js:1:200`] }, `${SITE}/p/sku-1`),
      (t0) => uia(t0 + 6200, { type: 'PRODUCT', data: [123] }, `${SITE}/p/sku-1`),
      (t0) => note(t0 + 9000, 'url-change', { how: 'pushState', url: `${SITE}/c/women` }, `${SITE}/p/sku-1`),
      (t0) => note(t0 + 12_500, 'user-click', { selector: '#x', tag: 'a', text: 'x' }, `${SITE}/c/women`),
    ],
  }));
  assert.deepEqual(r.pages.map((p) => [p.index, p.ctx?.type, p.status]), [[0, 'CATEGORY', 'ok'], [1, 'PRODUCT', 'differs'], [2, 'PRODUCT', 'differs']]);
  const [first, product, women] = r.pages;
  assert.deepEqual(first.checks.map((c) => c.id), ['context.before', 'context.own', 'context.steady', 'context.type', 'context.data', 'context.received']);
  assert.equal(first.line, 'Men › Jackets');
  assert.equal(first.ahead, 70);
  assert.equal(product.line, 'data holds numbers, not only strings');
  assert.deepEqual(product.checks.map((c) => [c.id, c.status]), [['context.route', 'ok'], ['context.type', 'ok'], ['context.data', 'differs'], ['context.sku', 'unknown']]);
  // The context didn't follow the move to /c/women: DY kept the product's.
  assert.equal(women.checks[0].id, 'context.route');
  assert.equal(women.checks[0].detail, 'The URL changed to /c/women at +9.00 s, but the context stayed PRODUCT · 123.');
});

test('the summary gives the latest settled page of each type, and how the context is set across the site', async () => {
  const { contextSummary } = await import('../src/checks/context-summary.ts');
  const home = one({ ctx: { type: 'HOMEPAGE' }, url: `${SITE}/` });
  const cat = one({ ctx: CATEGORY, url: `${SITE}/c/men`, t0: T0 + 10_000 });
  const cart = one({ ctx: { type: 'CART', data: [40020571] }, url: `${SITE}/basket`, t0: T0 + 20_000 });
  const login = load({ contextAt: null, url: `${SITE}/account/login`, t0: T0 + 30_000 }).filter((e) => !(e.k === 'dy' && e.kind === 'pageview'));
  const cat2 = one({ ctx: { type: 'CATEGORY', data: ['Men', 'Coats'] }, url: `${SITE}/c/coats`, t0: T0 + 40_000 });
  const log = [...home, ...cat, ...cart, ...login, ...cat2];
  const s = contextSummary(log);
  assert.equal(s.headline, 'Set well on 2 of 3 page types');
  assert.equal(s.status, 'differs');
  assert.deepEqual(s.issues.map((i) => `${i.type ?? ''}: ${i.text}`), [
    'CART: data holds numbers, not only strings',
    ": 1 page load had no context, where DY's scripts ran: /account/login",
  ]);
  assert.deepEqual(s.facts.map((f) => `${f.label} [${f.status}] ${f.text}`), [
    'Set by [ok] an inline script, on every page load',
    'Timing [ok] Before api_dynamic.js every time, 70 ms ahead',
    'Fallback [ok] DY never set OTHER itself: every page gave it a context',
    'Steady [ok] No switches or bursts while pages loaded',
  ]);
  assert.deepEqual(s.tiles.map((t) => [t.type, t.latest?.status ?? null, t.count, t.latest?.line ?? null]), [
    ['HOMEPAGE', 'ok', 1, 'Set before the scripts, one page view'],
    ['CATEGORY', 'ok', 2, 'Men › Coats'],
    ['PRODUCT', null, 0, null],
    ['CART', 'differs', 1, 'data holds numbers, not only strings'],
  ]);
  assert.deepEqual(s.more.map((t) => [t.type, t.count, t.latest?.line]), [[null, 1, 'DY ran, the page set nothing']]);
  assert.ok(!s.facts.some((f) => f.label === 'Language'), 'no Language fact without lng');

  // While the last page still loads, its tile keeps the earlier one and the summary waits.
  const loading = contextSummary(log, -Infinity);
  assert.equal(loading.settled, false);
  assert.equal(loading.tiles[1].count, 1);
  assert.equal(loading.tiles[1].latest?.line, 'Men › Jackets');
  // A first page of its type says it is checking.
  const first = contextSummary([...home, ...cart.map((e) => ({ ...e }))], -Infinity);
  assert.equal(first.tiles[3].latest, null);
  assert.equal(first.tiles[3].checking?.ctx?.type, 'CART');
});

test('the summary notes the lng sent, and when it changes between pages, without a verdict', async () => {
  const { contextSummary } = await import('../src/checks/context-summary.ts');
  const lang = (log: ReturnType<typeof one>) => contextSummary(log).facts.find((f) => f.label === 'Language');
  const home = one({ ctx: { type: 'HOMEPAGE', lng: 'en' }, url: `${SITE}/` });
  const cat = one({ ctx: { ...CATEGORY, lng: 'en' }, url: `${SITE}/c/men`, t0: T0 + 10_000 });
  const de = one({ ctx: { ...CATEGORY, lng: 'de' }, url: `${SITE}/de/c/men`, t0: T0 + 20_000 });
  const gb = one({ ctx: { type: 'HOMEPAGE', lng: 'en_GB' }, url: `${SITE}/`, t0: T0 + 30_000 });
  assert.deepEqual(lang([...home, ...cat]), { label: 'Language', status: 'na', text: 'lng en on every page' });
  assert.deepEqual(lang(gb), { label: 'Language', status: 'na', text: 'lng en_GB on the one page' });
  const changed = contextSummary([...home, ...cat, ...de]);
  assert.deepEqual(changed.facts.find((f) => f.label === 'Language'), { label: 'Language', status: 'unknown', text: "lng changed between pages: en on 2 pages, de on 1 page. Check each matches its product feed" });
  assert.notEqual(changed.status, 'differs', 'a short lng never makes the context differ');
  assert.equal(changed.headline, 'Set well on all 2 page types so far');
});
