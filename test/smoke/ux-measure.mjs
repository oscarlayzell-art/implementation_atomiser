// Smoke test: loads the built extension in Chrome for Testing, opens a stand-in shop on
// localhost, and checks the log and the panel. DY's hosts are answered here, so nothing is sent
// to DY. Usage: npm run build && npm run smoke
// Needs Playwright and a Chrome that still accepts --load-extension (Chrome for Testing does).
// PLAYWRIGHT_DIR: folder holding the playwright package (default: global npm folder).
// CHROME_PATH: the Chrome binary (default /usr/bin/google-chrome).

import { execFileSync, execSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onScreen } from './on-screen.mjs';
import { groupByPage } from '../../src/shared/log.ts';
import { decisionIdFor, slotIdFor } from '../fixtures.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = process.env.OUT_DIR;
const playwrightDir = process.env.PLAYWRIGHT_DIR ?? execSync('npm root -g').toString().trim();
const { chromium } = createRequire(join(playwrightDir, 'noop.js'))('playwright');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Made-up IDs in DY's shapes: a 64-bit _dyid and a 32-character session. Long enough for masking
// to treat them as the real thing.
const DYID = '-7317502948016342215';
const JSESSION = 'c7f1d2e9a4b85f3609e1d7c2b4a8f650';

// ---- A test build: the shop on localhost counts as allowed, as if the TAM had clicked Allow.
const ext = mkdtempSync(join(tmpdir(), 'atomiser-ext-'));
cpSync(process.env.EXT_DIR, ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('http://localhost/*', 'https://localhost/*');
writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));

// ---- The stand-in shop: a category page, product pages, a cart page and an order confirmation.
// Its server sets _dyid_server and redirects /go/* to /product/*; each page sets the context, and
// consent to false until its consent tool (consent.js, at the end of the body) changes it in place,
// as some sites do; it sends a dpx beacon as it's left (as DY's script does). The category page has
// a JSON-LD breadcrumb, the product pages a breadcrumb nav, both for reference only. Add to cart
// keeps a cart in local storage and sends it with each Add to Cart; the stub below sends Sync Cart
// from it on each load. The cart page sets its context from that cart; the confirmation page sends
// the Purchase and empties it. The gloves page's Content Security Policy leaves out DY's API host.
const crumbsLd = `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: ['Home', 'Clothing', 'Socks'].map((name, i) => ({ '@type': 'ListItem', position: i + 1, name })) })}</script>`;
const shopPage = (title, ctx, body) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>${title}</title>
<link rel="preconnect" href="https://cdn.dynamicyield.com"><link rel="preconnect" href="https://st.dynamicyield.com"><link rel="preconnect" href="https://rcom.dynamicyield.com">
<script>window.DY = window.DY || {}; DY.recommendationContext = ${typeof ctx === 'string' ? ctx : JSON.stringify(ctx)}; DY.userActiveConsent = { accepted: false };</script>
<script src="https://cdn.dynamicyield.com/api/8765432/api_dynamic.js"></script>
<script src="https://cdn.dynamicyield.com/api/8765432/api_static.js"></script>
</head><body>${body}
<script>function addToCart(sku) {
  const cart = JSON.parse(localStorage.getItem('shop-cart') || '[]');
  const line = cart.find((x) => x.productId === sku);
  if (line) line.quantity++; else cart.push({ productId: sku, quantity: 1, itemPrice: 49.99 });
  localStorage.setItem('shop-cart', JSON.stringify(cart));
  fetch('https://async-px.dynamicyield.com/dpx?cnst=1', { method: 'POST', body: JSON.stringify({
  name: 'Add to Cart', url: location.href, props: JSON.stringify({ dyType: 'add-to-cart-v1', value: 49.99, currency: 'GBP', productId: sku, quantity: 1, cart }) }) }); }
addEventListener('pagehide', () => navigator.sendBeacon('https://async-px.dynamicyield.com/dpx?cnst=1', JSON.stringify({ name: 'Leaving', url: location.href, props: '{}' })));</script>
<script src="/consent.js"></script>
</body></html>`;
const productBody = (title, sku, extra = '') => `<nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/category/socks">Socks</a></li><li>${title}</li></ol></nav>
<h1>${title}</h1><button id="atc" onclick="addToCart('${sku}')">Add to cart</button>
<p class="promo">Free delivery on every order today</p>
<ul class="grid"><li><a class="pl" href="/product/rec-one">Rec one</a><button class="add" onclick="addToCart('SKU-1')">Add</button></li><li><a class="pl" href="/product/rec-two">Rec two</a><button class="add" onclick="addToCart('SKU-2')">Add</button></li></ul>
${extra}<a id="next" href="/product/hat">Next product</a> <a id="to-cart" href="/cart">Cart</a>`;
// The cart page's context, from the cart in local storage as the page renders.
const cartContext = "{ type: 'CART', data: JSON.parse(localStorage.getItem('shop-cart') || '[]').map((x) => x.productId) }";
// The confirmation page sends the Purchase with the cart's lines, then empties the cart.
const purchaseJs = `<script>(() => {
  const cart = JSON.parse(localStorage.getItem('shop-cart') || '[]');
  const value = Math.round(cart.reduce((sum, x) => sum + x.itemPrice * x.quantity, 0) * 100) / 100;
  fetch('https://async-px.dynamicyield.com/dpx?cnst=1', { method: 'POST', body: JSON.stringify({
    name: 'Purchase', url: location.href, props: JSON.stringify({ dyType: 'purchase-v1', value, currency: 'GBP', uniqueTransactionId: 'ORDER-1001', cart }) }) });
  localStorage.removeItem('shop-cart');
})();</script>`;
// The hat page as a site whose server calls Choose: recommendations rendered in its HTML with their
// slot IDs, and a banner whose decision ID comes in the site's own JSON. DY's IDs in their shape,
// with made-up contents.
const serverDecision = decisionIdFor([3003], 3);
const bannerDecision = decisionIdFor([4004], 4);
// A second strip as some server-side sites keep it: the slot IDs in the page's data, none on the
// tiles. Its tile reports SLOT_CLICK from the browser, then opens the product.
const dataRecs = `<script id="page-data" type="application/json">${JSON.stringify({ recs: [{ sku: 'SKU-888', slotId: slotIdFor('SKU-888', serverDecision, 3) }] })}</script>
<div id="more"><h2>You may also like</h2><a class="plain-tile" href="/product/scarf" onclick="event.preventDefault(); openRec()">Wool scarf</a></div>
<script>function openRec() {
  const { slotId } = JSON.parse(document.getElementById('page-data').textContent).recs[0];
  fetch('https://direct-collect.dy-api.com/v2/collect/user/engagement', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: { dyid: '${DYID}', dyid_server: '${DYID}' }, session: { dy: '${JSESSION}' }, engagements: [{ type: 'SLOT_CLICK', slotId }] }) })
    .finally(() => { location.href = '/product/scarf'; });
}</script>`;
const serverRecs = `<div id="recs"><h2>Picked for you</h2>${['SKU-31', 'SKU-32'].map((sku, i) => `<div class="tile" data-dy-slot="${slotIdFor(sku, serverDecision, i + 1)}"><span>${sku}</span><button class="rec-add">Add</button></div>`).join('')}</div>
<script>fetch('/api/banner').then((r) => r.json());</script>
<script type="speculationrules">{"prefetch":[{"source":"list","urls":["/product/scarf"]}]}</script>
${dataRecs}`;
const server = createServer((req, res) => {
  if (req.url === '/favicon.ico') return void res.writeHead(404).end();
  if (req.url === '/consent.js') return void res.writeHead(200, { 'content-type': 'text/javascript' }).end('DY.userActiveConsent.accepted = true;');
  if (req.url.startsWith('/go/')) return void res.writeHead(302, { location: req.url.replace('/go/', '/product/') }).end();
  if (req.url === '/api/banner') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ banner: { title: 'Winter sale', decisionId: bannerDecision } }));
  const csp = req.url.includes('gloves') ? { 'content-security-policy': "connect-src 'self' https://*.dynamicyield.com" } : {};
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': `_dyid_server=${DYID}; Max-Age=31536000; Path=/`, ...csp });
  if (req.url.startsWith('/category/')) {
    return void res.end(shopPage('Socks', { type: 'CATEGORY', data: ['Clothing', 'Socks'], lng: 'en' }, `${crumbsLd}<h1>Socks</h1><a id="to-socks" href="/go/socks">Merino socks</a>`));
  }
  if (req.url === '/cart') return void res.end(shopPage('Your cart', cartContext, '<h1>Your cart</h1><a id="order" href="/confirmation">Place order</a>'));
  if (req.url === '/confirmation') {
    return void res.end(shopPage('Thank you', { type: 'OTHER', data: ['Order confirmation'] }, `<h1>Thank you for your order</h1>${purchaseJs}<a id="gloves" href="/product/gloves">Keep shopping</a>`));
  }
  const hat = req.url.includes('hat');
  if (req.url.includes('scarf')) return void res.end(shopPage('Wool scarf', { type: 'PRODUCT', data: ['SKU-888'] }, productBody('Wool scarf', 'SKU-888')));
  if (req.url.includes('gloves')) return void res.end(shopPage('Wool gloves', { type: 'PRODUCT', data: ['SKU-999'] }, productBody('Wool gloves', 'SKU-999')));
  res.end(shopPage(hat ? 'Wool hat' : 'Merino socks', { type: 'PRODUCT', data: [hat ? 'SKU-777' : 'SKU-123'], ...(hat ? {} : { lng: 'en_GB' }) }, productBody(hat ? 'Wool hat' : 'Merino socks', hat ? 'SKU-777' : 'SKU-123', hat ? serverRecs : '')));
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

// What DY's script does, in miniature, once the visitor has consented: cookies (one rewritten 50 times, as DY does with
// _dy_soct), the DY object set again and again, a uia page view, impressions (/var and /batch), the
// site's Sync Cart by beacon, and DY's experiment selections in local storage. On the socks page a
// campaign's code fails, and DY's script logs the error. Then the site's own
// API code, script first: a Choose call whose JSON header makes the browser send a CORS preflight
// first, the cookies it returns written back, and an Engagement for a click on each campaign.
const staticJs = `
  for (let i = 0; i < 100; i++) window.DY = window.DY;
  const go = () => {
  if (!(window.DY && DY.userActiveConsent && DY.userActiveConsent.accepted)) return void setTimeout(go, 10);
  document.cookie = '_dyid=${DYID}; path=/; max-age=31536000';
  localStorage.setItem('_dyid', '${DYID}');
  document.cookie = '_dyjsession=${JSESSION}; path=/; max-age=1800';
  for (let i = 0; i < 50; i++) document.cookie = '_dy_soct=' + Date.now() + '.' + i + '; path=/; max-age=31536000';
  navigator.sendBeacon('https://async-px.dynamicyield.com/uia?cnst=1&sec=8765432', JSON.stringify({ url: location.href, ctx: DY.recommendationContext }));
  navigator.sendBeacon('https://async-px.dynamicyield.com/var?cnst=1', JSON.stringify({ t: 'ri', e: 1, ve: '101', va: '[11]' }));
  navigator.sendBeacon('https://async-px.dynamicyield.com/batch?cnst=1', JSON.stringify({ md: { rurl: location.href }, data: [{ type: 'imp', expId: 1, verId: '101', varIds: [11] }, { type: 'imp', expId: 2, verId: '102', varIds: [22] }] }));
  const now = Date.now();
  localStorage.setItem('_dyexps', '1|101::0:' + now + ':11111:22222:1:0:0.25:0.75|11:1011|1|22222:' + now + '##2|102::0:' + now + ':11111:22222:1:0:0.5:0.5|22:2022|1|22222:' + now);
  const cart = JSON.parse(localStorage.getItem('shop-cart') || '[]');
  const value = Math.round(cart.reduce((sum, x) => sum + x.itemPrice * x.quantity, 0) * 100) / 100;
  navigator.sendBeacon('https://async-px.dynamicyield.com/dpx?cnst=1', JSON.stringify({ name: 'Sync Cart', url: location.href, props: JSON.stringify({ dyType: 'sync-cart-v1', value, currency: 'GBP', cart }) }));
  if (location.pathname === '/product/socks') {
    try { document.querySelector('#no-such-slot').appendChild(document.createElement('div')); } catch (e) { console.error(e); }
  }
  const ids = { user: { dyid: '${DYID}', dyid_server: '${DYID}' }, session: { dy: '${JSESSION}' } };
  fetch('https://direct.dy-api.com/v2/serve/user/choose', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    ...ids, selector: { names: ['PDP Hero', 'PDP Recs', 'Free delivery bar'] },
    context: { page: { type: DY.recommendationContext.type, data: DY.recommendationContext.data, location: location.href } } }) })
    .then((r) => r.json())
    .then((a) => {
      for (const c of a.cookies) document.cookie = c.name + '=' + c.value + '; path=/; max-age=' + c.maxAge;
      const hero = a.choices.find((c) => c.name === 'PDP Hero');
      const slot = a.choices.find((c) => c.name === 'PDP Recs').variations[0].payload.data.slots[1];
      return fetch('https://direct-collect.dy-api.com/v2/collect/user/engagement', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        ...ids, engagements: [{ type: 'CLICK', decisionId: hero.decisionId, variations: [hero.variations[0].id] }, { type: 'SLOT_CLICK', slotId: slot.slotId }] }) });
    });
  };
  go();`;

// DY's answer to the shop's Choose: a decision, recommendations and a campaign with no decision.
const chooseAnswer = {
  choices: [
    { id: 1001, name: 'PDP Hero', type: 'DECISION', decisionId: 'dec-hero', groups: [], variations: [{ id: 2001, payload: { type: 'CUSTOM_JSON', data: { title: 'Free delivery on every order today' } }, analyticsMetadata: { campaignName: 'PDP Hero', variationName: 'Variation B' } }] },
    { id: 1002, name: 'PDP Recs', type: 'RECS_DECISION', decisionId: 'dec-recs', groups: [], variations: [{ id: 2002, payload: { type: 'RECS', data: { custom: {}, slots: [{ sku: 'SKU-1', slotId: 'slot-one', productData: { url: 'https://shop.example/product/rec-one', name: 'Rec one' } }, { sku: 'SKU-2', slotId: 'slot-two', productData: { url: 'https://shop.example/product/rec-two', image_url: 'https://cdn.example/rec-two-front.jpg' } }] } } }] },
    { id: 1003, name: 'Free delivery bar', type: 'NO_DECISION', groups: [], variations: [] },
  ],
  cookies: [{ name: '_dyid_server', value: DYID, maxAge: 31536000 }, { name: '_dyjsession', value: JSESSION, maxAge: 1800 }],
};

// SMOKE_HAR=<path>: also save the browsing as a HAR, and the tab's log beside it (<path>.live.json),
// so test/smoke/har-compare.mjs can check a HAR reads the same as the watched tab.
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'atomiser-profile-')), {
  ...(process.env.SMOKE_HAR ? { recordHar: { path: process.env.SMOKE_HAR, content: 'embed' } } : {}),
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
  // Real scrollbars, as the side panel has, so the panel's width is tested with one in place.
  ignoreDefaultArgs: ['--hide-scrollbars'],
  deviceScaleFactor: 2,
  args: [
    `--disable-extensions-except=${ext}`,
    `--load-extension=${ext}`,
    '--no-first-run', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    // No proxy: the shop is local, and nothing else should leave this machine.
    '--no-proxy-server',
    // A safety net: anything for DY that escapes route() below goes nowhere instead of to DY.
    '--host-rules=MAP *.dynamicyield.com 127.0.0.1:9, MAP *.dy-api.com 127.0.0.1:9, MAP *.dy-api.eu 127.0.0.1:9',
  ],
});
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

try {
  // DY's campaigns as its script names them on the page (DYO's debugging calls and DYExps), for the
  // Experiences page: one placed and shown, one shown by its beacons, one whose spot is missing, one
  // waiting for a trigger. Experiments 1 and 2 match the beacons the static script sends.
  // Active Cookie Consent as DY's script gives it on a live site: an object, not a bare boolean.
  const dynamicJs = `window.DY = window.DY || {}; window.DYO = window.DYO || {}; window.DYO.sectionFeatures = { ACTIVE_CONSENT: { enabled: true } };
window.DYExps = {
  oexps: {
    '1': { name: '_dy_smart_object_501', variations: { 0: { id: 11, name: '9011', weight: 50 } } },
    '2': { name: '_dy_smart_object_502', variations: { 0: { id: 22, name: '9022', weight: 100 } } },
    '3': { name: '_dy_smart_object_503', variations: { 0: { id: 33, name: '9033', weight: 100 } } },
    '4': { name: '_dy_smart_object_504', variations: { 0: { id: 44, name: '9044', weight: 100 } } },
  },
  otags: {
    '101': { name: 'Smoke hero', embedOptions: { enabled: true, selector: 'body', replaceOption: 'after' } },
    '103': { name: 'Size guide', embedOptions: { enabled: true, selector: '#size-guide', replaceOption: 'replace' } },
  },
};
window.DYO.getUserObjectsAndVariations = function () {
  return [
    { objectId: 101, objectName: 'Smoke%20hero', conditionName: 'All visitors', conditionId: 501, objectType: 'SmartObject - Single', variations: ['Variation A'], variationIds: [9011] },
    { objectId: 102, objectName: 'Promo strip', conditionName: 'Everyone', conditionId: 502, objectType: 'SmartObject - Single', variations: ['Default'], variationIds: [9022] },
    { objectId: 103, objectName: 'Size guide', conditionName: 'Shoes', conditionId: 503, objectType: 'SmartObject - Single', variations: ['Banner'], variationIds: [9033] },
    { objectId: 104, objectName: 'Exit offer', conditionName: 'Leaving', conditionId: 504, objectType: 'Overlay', variations: ['10% off'], variationIds: [9044] },
  ];
};
window.DYO.getRenderedObjectsOnPage = function () { return { '101': { name: 'Smoke hero', so: { experiment: 1 } } }; };`;
  let preflights = 0;
  await context.route(/^https:\/\/[^/]*(dynamicyield\.com|dy-api\.com|dy-api\.eu)\//, (route) => {
    const req = route.request();
    const url = req.url();
    const cors = { 'access-control-allow-origin': '*' };
    if (req.method() === 'OPTIONS') {
      preflights++;
      return route.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' } });
    }
    if (url.endsWith('api_dynamic.js')) return route.fulfill({ contentType: 'application/javascript', body: dynamicJs });
    if (url.endsWith('api_static.js')) return route.fulfill({ contentType: 'application/javascript', body: staticJs });
    if (url.includes('/choose')) {
      return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify(chooseAnswer) });
    }
    if (url.includes('/collect/user/engagement')) return route.fulfill({ status: 204, headers: cors, body: '' });
    return route.fulfill({ headers: cors, body: '' });
  });

  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(sw.url()).host;
  await wait(1500);
  const scripts = await sw.evaluate(() => chrome.scripting.getRegisteredContentScripts().then((s) => s.map((x) => x.id)));
  check(scripts.includes('ia-watcher') && scripts.includes('ia-bridge'), 'watcher and bridge registered for the allowed site');

  const shop = await context.newPage();
  await shop.goto(`http://localhost:${port}/category/socks`);
  await wait(1500);
  await shop.click('#to-socks');
  await shop.waitForURL(/\/product\/socks$/);
  await wait(1500);
  await shop.click('#atc');
  await wait(300);
  await shop.click('.grid li:nth-child(2) button');
  await wait(2500);
  const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: `${u}/*` }))[0]?.id, `http://localhost:${port}`);

  // The panel as a tab in the shop's window, then the shop made active so the panel follows it.
  const panel = onScreen(await context.newPage());
  const errors = [];
  panel.on('pageerror', (e) => errors.push(String(e)));
  // The side panel is in view while it's open; this tab sits behind the shop, so say it's in view.
  // Copy buttons write to a list here rather than to the clipboard.
  await panel.addInitScript(() => {
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'visible', configurable: true });
    Object.defineProperty(Document.prototype, 'hidden', { get: () => false, configurable: true });
    window.copied = [];
    // Copy for email writes rich text and plain text: the plain text is kept with the rest, the HTML beside it.
    const write = async (items) => {
      window.copiedHtml = await (await items[0].getType('text/html')).text();
      window.copied.push(await (await items[0].getType('text/plain')).text());
    };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => void window.copied.push(t), write }, configurable: true });
  });
  await panel.addInitScript(() => {
    window.__phase = 'start';
    window.__shifts = [];
    const sel = (n) => { if (!n || !n.tagName) return '?'; const c = String(n.className || '').split(' ').filter(Boolean).slice(0, 2).join('.'); const p = n.parentElement; const pc = p ? String(p.className || '').split(' ')[0] : ''; return `${pc ? pc + ' > ' : ''}${n.tagName.toLowerCase()}${c ? '.' + c : ''}`; };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__shifts.push({ phase: window.__phase, t: Math.round(e.startTime), v: +e.value.toFixed(4), input: e.hadRecentInput,
          src: (e.sources || []).slice(0, 3).map((s) => ({ el: sel(s.node), dy: Math.round(s.currentRect.y - s.previousRect.y), dh: Math.round(s.currentRect.height - s.previousRect.height), dx: Math.round(s.currentRect.x - s.previousRect.x) })) });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await panel.setViewportSize({ width: 440, height: 1100 });
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  const windowId = await panel.evaluate(() => chrome.windows.getCurrent().then((w) => w.id));
  await sw.evaluate(async ([id, win]) => {
    if ((await chrome.tabs.get(id)).windowId !== win) await chrome.tabs.move(id, { windowId: win, index: -1 });
    await chrome.tabs.update(id, { active: true });
  }, [tabId, windowId]);
  await wait(1000);
  mkdirSync(out, { recursive: true });
  const phase = (p) => panel.evaluate((x) => { window.__phase = x; }, p);
  const openPage = async (name) => {
    const b = panel.locator('nav.rail button').filter({ hasText: new RegExp(`^\\s*${name}`) }).first();
    if (await b.count()) { await b.click(); return true; }
    const c = panel.locator('nav.rail').getByRole('button', { name: new RegExp(`^${name}(,|$)`) }).first();
    if (await c.count()) { await c.click(); return true; }
    return false;
  };
  const results = {};
  // 1. Live updates while sitting on a page.
  for (const [pg, act] of [
    ['Home', async () => { await shop.click('#next'); await wait(3500); }],
    ['QA', async () => { await shop.click('h1'); await shop.click('#recs .tile:nth-of-type(1) .rec-add'); await wait(2500); }],
    ['API', async () => { await shop.click('#more .plain-tile'); await wait(3500); }],
    ['Events', async () => { await shop.click('#atc'); await wait(2000); }],
    ['Identity', async () => { await shop.click('#to-cart'); await wait(3500); }],
    ['Home', async () => { await shop.click('#order'); await wait(3500); }],
  ]) {
    await openPage(pg); await wait(1200);
    await panel.evaluate(() => window.scrollTo(0, 0));
    await phase(`live:${pg}`);
    await act();
  }
  // 2. Rail page switches: shifts that land after the switch settles, and scroll memory.
  const pages = ['Home', 'QA', 'Setup', 'Context', 'Events', 'API', 'Experiences', 'Identity', 'Errors', 'Log', 'Accounts'];
  const switchTimes = {};
  for (const pg of pages) {
    await phase(`switch:${pg}`);
    const t0 = Date.now();
    await openPage(pg);
    // frames until the h1 changes
    await panel.waitForFunction((name) => (document.querySelector('main h1:not(.tab-view--kept *)')?.textContent ?? '').length > 0, pg).catch(() => {});
    switchTimes[pg] = Date.now() - t0;
    await wait(1500);
  }
  // Scroll memory: scroll Events, go to Home, come back.
  await openPage('Events'); await wait(500);
  await panel.evaluate(() => window.scrollTo(0, 1500)); await wait(200);
  const before = await panel.evaluate(() => scrollY);
  await openPage('Home'); await wait(500);
  const homeY = await panel.evaluate(() => scrollY);
  await openPage('Events'); await wait(500);
  const after = await panel.evaluate(() => scrollY);
  results.scroll = { eventsBefore: before, homeOnArrival: homeY, eventsOnReturn: after };
  // 3. Expanding folds: how much moves below.
  await phase('expand');
  const expands = [];
  for (const pg of ['Home', 'QA', 'API', 'Context', 'Identity']) {
    await phase(`expand:${pg}:open`);
    await openPage(pg); await wait(600);
    await phase(`expand:${pg}:top`);
    await panel.evaluate(() => window.scrollTo(0, 0));
    const sums = await panel.locator('main details > summary, main .qa-step-head').all();
    let i = 0;
    for (const s of sums.slice(0, 4)) {
      await phase(`expand:${pg}:click${i++}`);
      const box0 = await panel.evaluate(() => document.documentElement.scrollHeight);
      await s.click().catch(() => {}); await wait(250);
      const box1 = await panel.evaluate(() => document.documentElement.scrollHeight);
      expands.push({ pg, grew: box1 - box0 });
    }
  }
  results.expands = expands;
  // 4. Per page: header anatomy, overflow at 360 and 440, truncation, distinct styles in use.
  const audit = {};
  for (const pg of pages) {
    await openPage(pg); await wait(700);
    const per = {};
    for (const width of [440, 360]) {
      await panel.setViewportSize({ width, height: 1100 }); await wait(300);
      per[width] = await panel.evaluate(() => {
        const main = [...document.querySelectorAll('main')].find((m) => !m.closest('.tab-view--kept')) ?? document.querySelector('main');
        const over = [...main.querySelectorAll('*')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right > innerWidth + 1; }).map((el) => el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0]).slice(0, 5);
        const clipped = [...main.querySelectorAll('*')].filter((el) => { const cs = getComputedStyle(el); return (cs.textOverflow === 'ellipsis' || cs.overflow === 'hidden') && el.scrollWidth > el.clientWidth + 1 && el.textContent.trim().length > 3; }).length;
        const h1 = main.querySelector('h1');
        const h1r = h1?.getBoundingClientRect();
        const lines = h1 ? Math.round(h1r.height / parseFloat(getComputedStyle(h1).lineHeight || '24')) : 0;
        return { overflow: document.documentElement.scrollWidth - innerWidth, overEls: over, clipped, h1: h1?.textContent.trim(), h1Top: Math.round(h1r?.top ?? -1), h1Lines: lines, height: document.documentElement.scrollHeight };
      });
    }
    await panel.setViewportSize({ width: 440, height: 1100 });
    per.styles = await panel.evaluate(() => {
      const main = [...document.querySelectorAll('main')].find((m) => !m.closest('.tab-view--kept')) ?? document.querySelector('main');
      const fs = new Set(), rad = new Set(), btn = new Set(), statuses = new Set();
      for (const el of main.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) fs.add(cs.fontSize + '/' + cs.fontWeight);
        if (cs.borderTopLeftRadius !== '0px' && cs.borderStyle !== 'none') rad.add(cs.borderTopLeftRadius);
        if (el.tagName === 'BUTTON') btn.add(`${Math.round(el.getBoundingClientRect().height)}h/${cs.fontSize}/${cs.borderTopLeftRadius}`);
        const c = String(el.className);
        for (const k of ['dsi-status', 'capsule', 'pill', 'qa-step--', 'check--', 'answer--', 'led', 'dot']) if (c.includes(k)) statuses.add(k);
      }
      const head = main.querySelector('h1')?.parentElement;
      return { fonts: [...fs].sort(), radii: [...rad].sort(), buttons: [...btn].sort(), statusKinds: [...statuses], headHtml: head ? head.outerHTML.replace(/\s+/g, ' ').slice(0, 400) : '' };
    });
    audit[pg] = per;
  }
  results.audit = audit;
  results.switchTimes = switchTimes;
  results.shifts = await panel.evaluate(() => window.__shifts);
  writeFileSync(join(out, 'measure.json'), JSON.stringify(results, null, 1));
  console.log('done', results.shifts.length, 'shifts');
} finally {
  for (const pg of context.pages()) await pg.goto('about:blank').catch(() => undefined);
  await wait(500);
  await context.close();
  server.close();
}
