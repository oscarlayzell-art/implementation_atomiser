import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportsOf } from '../src/checks/findings.ts';
import { compareRuns, goodRun, liveDifferences, propTypes, shapeRun, typeWord, type StepWindow } from '../src/checks/recheck.ts';
import { mergeRecording, recordingOf, replayPlan, sameJson } from '../src/checks/recording.ts';
import type { LogEntry } from '../src/shared/log.ts';
import {
  cleanUrl,
  neverReason,
  pageKey,
  pageKindOf,
  placesOrder,
  searchTerm,
  urlPattern,
  type RecAction,
  type RecPage,
  type Recording,
  type RunRecord,
  type StepResult,
} from '../src/shared/recheck.ts';
import { changesNote, dayText, modeText, setSummary, sinceText, whenText } from '../src/panel/recheck-text.ts';
import { choose, answer, decision, dpx, noDecision, note, SITE, T0 } from './fixtures.ts';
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

// ---- Recording ------------------------------------------------------------------------------------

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

test('merging the same log twice changes nothing; pins and drops survive new browsing', () => {
  const found = recordingOf(browsing(), 'example.com');
  const rec = mergeRecording(null, found, 'example.com', T0 + 10 * MINUTE);
  assert.equal(mergeRecording(rec, found, 'example.com', T0 + 11 * MINUTE), rec);
  const pinned: Recording = { ...rec, pages: rec.pages.map((p) => (p.kind === 'cart' ? { ...p, pin: true } : p)) };
  const again = mergeRecording(pinned, recordingOf(shopLoad(20 * MINUTE, '/cart', { type: 'CART', data: [] }), 'example.com'), 'example.com', T0 + 21 * MINUTE);
  assert.equal(again.pages.find((p) => p.kind === 'cart')!.pin, true);
});

test('a recording read back from storage, its keys sorted, is the same recording', () => {
  const found = recordingOf(browsing(), 'example.com');
  const rec = mergeRecording(null, found, 'example.com', T0 + 10 * MINUTE);
  // chrome.storage hands objects back with their keys in alphabetical order.
  const sortKeys = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(sortKeys) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => p.localeCompare(q)).map(([k, v]) => [k, sortKeys(v)])) : x;
  const stored = sortKeys(JSON.parse(JSON.stringify(rec))) as Recording;
  assert.notEqual(JSON.stringify(stored), JSON.stringify(rec));
  assert.ok(sameJson(stored, rec));
  assert.equal(mergeRecording(stored, found, 'example.com', T0 + 11 * MINUTE), stored);
});

// ---- The replay set ------------------------------------------------------------------------------------

function page(path: string, kind: RecPage['kind'], extra: Partial<RecPage> = {}): RecPage {
  const url = `${SITE}${path}`;
  return { key: pageKey(url), url, kind, ctx: null, pattern: urlPattern(url), category: null, signals: [], first: T0, last: T0, ...extra };
}

function recWith(pages: RecPage[], actions: RecAction[] = []): Recording {
  return { site: 'example.com', since: T0, updated: T0, pages, actions };
}

test('the replay set runs home first, the cookie banner after it, a product’s Add to Cart after the product, the login before account pages', () => {
  const rec = mergeRecording(null, recordingOf(browsing(), 'example.com'), 'example.com', T0 + 10 * MINUTE);
  const full = replayPlan(rec, { perType: 5, mode: 'full' });
  assert.deepEqual(full.steps.map((s) => s.kind + ':' + (s.kind === 'page' ? new URL(s.url).pathname : s.label)), [
    'page:/',
    'consent:Accept the cookie banner',
    'page:/c/shirts',
    'page:/products/linen-shirt',
    'cart:Choose “M”, then Add to Cart',
    'page:/search',
    'page:/cart',
    'login:Sign in with the test login',
    'page:/my-account',
  ]);
  const quick = replayPlan(rec, { perType: 5, mode: 'quick' });
  assert.deepEqual(quick.steps.map((s) => s.kind), ['page', 'consent', 'page', 'page', 'page', 'page', 'page']);
  assert.ok(!quick.steps.some((s) => s.pageKind === 'account'));
  assert.deepEqual(full.actions.map((a) => [a.label, a.detail]), [
    ['Accept the cookie banner', 'every run'],
    ['Choose an option, then Add to Cart', '1 product · full'],
    ['Sign in with the test login', 'full'],
  ]);
});

test('several pages of each type, most varied first: a new address pattern before a second of one already kept', () => {
  const products = [
    page('/products/a', 'product', { category: 'Shirts', last: T0 + 9 }),
    page('/products/b', 'product', { category: 'Shirts', last: T0 + 8 }),
    page('/products/c', 'product', { category: 'Boots', last: T0 + 7 }),
    page('/bundles/d', 'product', { category: 'Kits', last: T0 + 1 }),
    page('/products/e', 'product', { category: 'Boots', last: T0 + 6 }),
  ];
  const plan = replayPlan(recWith([page('/', 'home'), ...products]), { perType: 3, mode: 'quick' });
  const kept = plan.steps.filter((s) => s.pageKind === 'product').map((s) => new URL(s.url).pathname);
  // A product from /products/*, then the /bundles/* one, then a product of another category.
  assert.deepEqual(kept, ['/products/a', '/bundles/d', '/products/c']);
  assert.deepEqual(plan.kinds.find((k) => k.kind === 'product'), { kind: 'product', kept: 3, of: 5, patterns: ['/products/*', '/bundles/*'], fullOnly: false });
  assert.equal(plan.left.length, 2);
});

test('a page showing a DY signal no other page does joins the set; pinned pages always, dropped never', () => {
  const pages = [
    page('/', 'home'),
    page('/c/1', 'category', { last: T0 + 5 }),
    page('/c/2', 'category', { last: T0 + 4 }),
    page('/c/3', 'category', { last: T0 + 1, signals: ['choose:Category Recs'] }),
    page('/c/4', 'category', { last: T0 + 3, pin: true }),
    page('/c/5', 'category', { last: T0 + 6, drop: true }),
  ];
  const plan = replayPlan(recWith(pages), { perType: 2, mode: 'quick' });
  const cats = plan.steps.filter((s) => s.pageKind === 'category').map((s) => new URL(s.url).pathname);
  assert.deepEqual(cats.sort(), ['/c/3', '/c/4']);
  assert.deepEqual(plan.signals, { covered: 1, of: 1, missing: [] });
});

test('order and sign-up actions are kept as reminders and never run', () => {
  const order: RecAction = { key: 'order|x', kind: 'order', page: pageKey(`${SITE}/checkout`), url: `${SITE}/checkout`, pageKind: 'other', target: { selector: '#buy', tag: 'button', text: 'Place order' }, before: [], signal: 'event:purchase-v1', label: 'Place the order', first: T0, last: T0, never: 'order' };
  const plan = replayPlan(recWith([page('/', 'home')], [order]), { perType: 5, mode: 'full' });
  assert.ok(!plan.steps.some((s) => s.action?.kind === 'order'));
  assert.deepEqual(plan.actions.at(-1), { key: 'never:order:Place the order', kind: 'order', label: 'Place the order', detail: 'kept as a reminder, never run', never: true });
});

test('the run’s mode in words', () => {
  const rec = mergeRecording(null, recordingOf(browsing(), 'example.com'), 'example.com', T0 + 10 * MINUTE);
  assert.equal(modeText(replayPlan(rec, { perType: 5, mode: 'quick' }), 'quick'), 'Accepts the cookie banner, then opens 6 pages (1 search). 7 steps.');
  assert.equal(
    modeText(replayPlan(rec, { perType: 5, mode: 'full' }), 'full'),
    // The sign-in opens its own page.
    'Opens 6 pages (1 search), adds to cart on 1 product and signs in with the test login. Stops before the order. 9 steps.',
  );
  assert.equal(setSummary(rec, replayPlan(rec, { perType: 5, mode: 'full' })), '7 page types · 3 events');
});

// ---- Runs and the good run --------------------------------------------------------------------------------

const RECS = ['PDP Recs', 'Hero banner'];

/** A decision serving another variation: its variation ID differs, as for a new visitor. */
function decided(name: string, i: number, variation: number): Record<string, unknown> {
  const d = decision(name, `dec-${i}`, `Variation ${variation}`, 1000 + i);
  const v = (d.variations as Array<Record<string, unknown>>)[0];
  return { ...d, variations: [{ ...v, id: 2000000 + variation }] };
}

/** One run of the journey: home, a product with an Add to Cart, the cart. Times from `at`; value as sent. */
function run(at: number, o: { value?: unknown; variation?: number; noDecision?: boolean; data?: string[] } = {}): { log: LogEntry[]; steps: StepWindow[] } {
  const t = (ms: number) => T0 + at + ms;
  const chooseAt = (base: number, url: string, type: string) =>
    choose(t(base + 300), { names: RECS, pageType: type, url, answer: answer(o.noDecision ? RECS.map((n, i) => noDecision(n, 1000 + i)) : RECS.map((n, i) => decided(n, i, o.variation ?? 1))) });
  const log: LogEntry[] = [
    ...shopLoad(at, '/', { type: 'HOMEPAGE' }, [SYNC([])]),
    ...chooseAt(0, `${SITE}/`, 'HOMEPAGE'),
    ...shopLoad(at + 20_000, '/products/linen-shirt', { type: 'PRODUCT', data: o.data ?? ['SKU-1'] }, [SYNC([]), [9000, 'Add to Cart', { ...ADD('SKU-1', [LINE('SKU-1')]), value: o.value ?? 25 }]]),
    ...chooseAt(20_000, `${SITE}/products/linen-shirt`, 'PRODUCT'),
    ...shopLoad(at + 40_000, '/cart', { type: 'CART', data: ['SKU-1'] }, [SYNC([LINE('SKU-1')])]),
  ];
  const steps: StepWindow[] = [
    { key: `page:${SITE}/`, kind: 'page', from: t(-50), to: t(8000) },
    { key: `page:${SITE}/products/linen-shirt`, kind: 'page', from: t(19_950), to: t(28_000) },
    { key: 'cart|linen', kind: 'cart', from: t(28_500), to: t(30_000) },
    { key: `page:${SITE}/cart`, kind: 'page', from: t(39_950), to: t(48_000) },
  ];
  return { log, steps };
}

function recordOf(id: string, r: { log: LogEntry[]; steps: StepWindow[] }): RunRecord {
  const shaped = shapeRun(r.log, r.steps);
  const steps: StepResult[] = r.steps.map((s) => ({
    key: s.key,
    kind: s.kind,
    label: s.key,
    pageKind: s.key.includes('products') || s.kind === 'cart' ? 'product' : s.key.endsWith('/cart') ? 'cart' : 'home',
    url: s.key.startsWith('page:') ? s.key.slice(5) : `${SITE}/products/linen-shirt`,
    status: 'done',
    from: s.from,
    to: s.to,
    pattern: s.key.includes('products') || s.kind === 'cart' ? '/products/*' : s.key.endsWith('/cart') ? '/cart' : '/',
    ...(s.kind !== 'page' ? { answered: true } : {}),
    ...(shaped.shapes.get(s.key) ? { shape: shaped.shapes.get(s.key)! } : {}),
  }));
  return { id, site: 'example.com', mode: 'full', started: r.steps[0].from, ended: r.steps.at(-1)!.to, complete: true, newVisitor: true, version: 'test', steps, visit: shaped.visit, pauses: [], allNoDecision: shaped.allNoDecision, chooses: shaped.chooses };
}

test('shapes keep types, never values: a number, text holding a number, a list of items', () => {
  assert.equal(typeWord(25), 'a number');
  assert.equal(typeWord('25.00'), 'text holding a number');
  assert.equal(typeWord('GBP'), 'text');
  assert.deepEqual(propTypes({ dyType: 'add-to-cart-v1', value: 25, cart: [{ productId: 'A', quantity: 1 }] }), { value: 'a number', cart: 'a list', 'cart[].productId': 'text', 'cart[].quantity': 'a number' });
  const shaped = shapeRun(run(0).log, run(0).steps);
  const product = shaped.shapes.get(`page:${SITE}/products/linen-shirt`)!;
  assert.deepEqual(product.ctx, { type: 'PRODUCT', data: '1 item' });
  // The Add to Cart belongs to its action step, not to the page.
  assert.deepEqual(Object.keys(product.events), ['sync-cart-v1']);
  assert.deepEqual(Object.keys(shaped.shapes.get('cart|linen')!.events), ['add-to-cart-v1']);
  // Property types only, never their values.
  assert.ok(!JSON.stringify([...shaped.shapes.values()].map((x) => Object.values(x.events).map((e) => e.props))).includes('SKU-1'));
});

test('the same journey run twice has no changes; another variation is not counted', () => {
  const good = recordOf('a', run(0));
  const now = recordOf('b', run(10 * MINUTE, { variation: 2 }));
  const cmp = compareRuns(good, now);
  assert.deepEqual(cmp.changes, []);
  assert.equal(cmp.compared, 4);
  assert.deepEqual(cmp.notCounted, ['variations differed on 2 selectors, as expected for a new visitor']);
});

test('a change planted in the log is the only change reported', () => {
  const good = recordOf('a', run(0));
  const now = recordOf('b', run(10 * MINUTE, { value: '25.00' }));
  const cmp = compareRuns(good, now);
  assert.deepEqual(cmp.changes.map((c) => [c.area, c.kind, c.what, c.was, c.count, c.of]), [
    ['Events', 'product', 'Add to Cart: `value` was sent as text holding a number', 'A number in the good run', 1, 1],
  ]);
});

test('context data emptied on product pages is reported once, with where', () => {
  const cmp = compareRuns(recordOf('a', run(0)), recordOf('b', run(10 * MINUTE, { data: [] })));
  const ctx = cmp.changes.filter((c) => c.area === 'Context');
  assert.ok(ctx.length >= 1);
  assert.equal(ctx[0].what, '`data` was empty');
  assert.deepEqual(ctx[0].where, ['/products/*']);
});

test('every Choose answering NO_DECISION now, but not in the good run, may be the control group', () => {
  const cmp = compareRuns(recordOf('a', run(0)), recordOf('b', run(10 * MINUTE, { noDecision: true })));
  assert.equal(cmp.controlGroup, true);
  assert.ok(cmp.changes.some((c) => c.what === 'PDP Recs returned NO_DECISION'));
});

test('the good run is the first complete run, per mode', () => {
  const a = recordOf('a', run(0));
  const runs = { runs: [recordOf('b', run(MINUTE)), a], good: { full: 'a' } };
  assert.equal(goodRun(runs, 'full')?.id, 'a');
  assert.equal(goodRun(runs, 'quick'), null);
  assert.equal(goodRun(runs)?.id, 'a');
});

test('browsing by hand: an event property sent with another type than in the good run is a Re-check finding', () => {
  const good = recordOf('a', run(0));
  const now = run(10 * MINUTE, { value: '25.00' }).log.filter((e) => e.t < T0 + 10 * MINUTE + 39_000);
  const f = liveDifferences(reportsOf(now), good);
  assert.deepEqual(f.map((x) => [x.page, x.check.label]), [['recheck', 'Add to Cart: value sent as text holding a number']]);
  assert.deepEqual(liveDifferences(reportsOf(run(10 * MINUTE).log.filter((e) => e.t < T0 + 10 * MINUTE + 39_000)), good), []);
});

test('the copied note lists the changes and what didn’t count', () => {
  const good = recordOf('a', run(0));
  const now = recordOf('b', run(10 * MINUTE, { value: '25.00', variation: 2 }));
  const text = changesNote('example.com', now, compareRuns(good, now), '0.5.0');
  assert.match(text, /^Re-check on example\.com: full check, 10 Dec 2026, \d\d:\d\d:\d\d, as a new visitor\./);
  assert.match(text, /1 change since the good run:\n- Events · Product \(1 of 1\): Add to Cart: value was sent as text holding a number \(A number in the good run\)\./);
  assert.match(text, /Not counted: variations differed on 2 selectors, as expected for a new visitor\./);
  assert.match(text, /Implementation Atomiser 0\.5\.0$/);
});

test('days in words', () => {
  const now = Date.parse('2026-12-11T15:00:00');
  assert.equal(dayText(Date.parse('2026-12-11T09:00:00'), now), 'today');
  assert.equal(dayText(Date.parse('2026-12-10T23:59:00'), now), 'yesterday');
  assert.equal(dayText(Date.parse('2026-12-09T10:00:00'), now), '9 Dec');
  assert.equal(whenText(Date.parse('2026-12-11T09:05:00'), now), 'at 09:05');
  assert.equal(whenText(Date.parse('2026-12-10T09:05:00'), now), 'yesterday');
  assert.equal(whenText(Date.parse('2026-12-09T09:05:00'), now), 'on 9 Dec');
  assert.equal(sinceText(Date.parse('2026-12-11T09:05:00'), now), 'since 09:05');
  assert.equal(sinceText(Date.parse('2026-12-09T09:05:00'), now), 'since 9 Dec');
});
