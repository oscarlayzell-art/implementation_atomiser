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
const out = join(here, 'out');
const playwrightDir = process.env.PLAYWRIGHT_DIR ?? execSync('npm root -g').toString().trim();
const { chromium } = createRequire(join(playwrightDir, 'noop.js'))('playwright');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Made-up IDs in DY's shapes: a 64-bit _dyid and a 32-character session. Long enough for masking
// to treat them as the real thing.
const DYID = '-7317502948016342215';
const JSESSION = 'c7f1d2e9a4b85f3609e1d7c2b4a8f650';

// ---- A test build: the shop on localhost counts as allowed, as if the TAM had clicked Allow.
const ext = mkdtempSync(join(tmpdir(), 'atomiser-ext-'));
cpSync(join(root, 'dist'), ext, { recursive: true });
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
    body: JSON.stringify({ user: { dyid: '${DYID}', dyid_server: '${DYID}', active_consent_accepted: true }, session: { dy: '${JSESSION}' }, engagements: [{ type: 'SLOT_CLICK', slotId }] }) })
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
  const ids = { user: { dyid: '${DYID}', dyid_server: '${DYID}', active_consent_accepted: true }, session: { dy: '${JSESSION}' } };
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
    '--no-first-run',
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
  await panel.setViewportSize({ width: 440, height: 1100 });
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  const windowId = await panel.evaluate(() => chrome.windows.getCurrent().then((w) => w.id));
  await sw.evaluate(async ([id, win]) => {
    if ((await chrome.tabs.get(id)).windowId !== win) await chrome.tabs.move(id, { windowId: win, index: -1 });
    await chrome.tabs.update(id, { active: true });
  }, [tabId, windowId]);
  await wait(1000);
  mkdirSync(out, { recursive: true });

  const shots = async (name) => {
    for (const width of [440, 360]) {
      await panel.setViewportSize({ width, height: 1100 });
      // A full-page shot of a scrolled page draws the sticky rail where the scroll left it.
      await panel.evaluate(() => { window.scrollTo(0, 0); for (const el of document.querySelectorAll('main, .content, .page')) el.scrollTop = 0; });
      await wait(200);
      const overflow = await panel.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const widest = overflow > 0 ? await panel.evaluate(() => [...document.querySelectorAll('main *')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`).slice(-3).join(', ')) : '';
      check(overflow <= 0, `${name} fits ${width}px without sideways scrolling${overflow > 0 ? ` (${overflow}px too wide: ${widest})` : ''}`);
      await panel.screenshot({ path: join(out, `${name}-${width}.png`), fullPage: true });
    }
    await panel.setViewportSize({ width: 440, height: 1100 });
  };
  // The rail, by name: a page with new findings is named with their count.
  const openPage = async (name) => {
    await panel.locator('nav.rail').getByRole('button', { name: new RegExp(`^${name}(,|$)`) }).click();
    await wait(300);
  };
  const dots = async () => Object.fromEntries((await panel.locator('nav.rail button[aria-label*="new finding"]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))))
    .map((label) => /^(.+), (\d+) new findings?$/.exec(label)).filter(Boolean).map((m) => [m[1], Number(m[2])]));
  const badge = async () => {
    await wait(1500);
    return sw.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
  };
  const lastCopied = () => panel.evaluate(() => window.copied.at(-1) ?? '');

  // Watching: the rail, and the panel opens on the dashboard of the page in view.
  const rail = await panel.locator('nav.rail').innerText().catch(() => '');
  check(/Home[\s\S]*QA[\s\S]*Setup[\s\S]*Context[\s\S]*Events[\s\S]*API[\s\S]*Experiences[\s\S]*Identity[\s\S]*Errors[\s\S]*Log[\s\S]*Open\s*Wrong\?\s*$/.test(rail) && !rail.includes('Re-check') && (await panel.locator('.live-dot').count()) === 1,
    'rail shows Home, QA, Setup, Context, Events, API, Experiences, Identity, Errors, Log, Open and Wrong? (no Re-check since 0.7.8), with the live dot');
  let text = await panel.locator('main').innerText();
  const head = (await panel.locator('.dash-head').innerText()).replace(/\s+/g, ' ');
  check((await panel.locator('main h1').innerText()) === 'localhost' && head.includes('/product/socks') && head.includes('section 8765432') && head.includes('data centre US') && head.includes('setup script + API · script first'),
    `Home: the header names the site, the page, the section, the data centre and the setup (${head.slice(0, 200)})`);
  // Labels are set in capitals by the stylesheet, which innerText follows.
  const tiles = (await panel.locator('.dash-pair .tile').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').toLowerCase());
  check(tiles[0] === 'dy was told product' && /^context set \+\d+ ms once, before the scripts$/.test(tiles[1] ?? ''), `Home: what DY was told, and when (${tiles.join(' | ')})`);
  const counts = (await panel.locator('.dash-counts .tile').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  check(counts.join(' | ') === '4 events | 2 API calls | 1 DY error', `Home: live counts of events, API calls and errors (${counts.join(' | ')})`);
  const answers = await panel.locator('.answers .answer').evaluateAll((els) => els.map((el) => [el.querySelector('.answer-q')?.textContent, el.querySelector('.dsi-card__answer')?.textContent, el.className.replace(/.*answer--/, ''), el.querySelector('.dsi-card__detail')?.textContent]));
  const answer = (q) => answers.find(([x]) => x === q) ?? [];
  check(answers.map(([q]) => q).join(' | ') === 'Is DY installed? | Does DY know this page? | Is it tracking? | Is it personalising? | Is anything broken?', `Home: the five answers, in order (${answers.map(([q]) => q).join(' | ')})`);
  check(answer('Is DY installed?')[1] === 'Both scripts loaded' && answer('Is DY installed?')[2] === 'ok', `Home: installed (${answer('Is DY installed?').join(' / ')})`);
  check(answer('Does DY know this page?')[1] === 'PRODUCT · SKU-123' && answer('Does DY know this page?')[2] === 'differs' && answer('Does DY know this page?')[3].startsWith('Differs: Same SKU as the Add to Cart on this page.'),
    `Home: knows the page, and the SKU-2 adds differ (${answer('Does DY know this page?').join(' / ')})`);
  check(answer('Is it tracking?')[1] === 'Page view and 3 events' && answer('Is it tracking?')[2] === 'differs', `Home: tracking (${answer('Is it tracking?').join(' / ')})`);
  check(/^\d+ campaigns served$/.test(answer('Is it personalising?')[1] ?? '') && answer('Is it personalising?')[2] === 'ok', `Home: personalising (${answer('Is it personalising?').join(' / ')})`);
  check(answer('Is anything broken?')[1] === '1 error from DY' && answer('Is anything broken?')[2] === 'differs' && (answer('Is anything broken?')[3] ?? '').includes("Cannot read properties of null (reading 'appendChild')"),
    `Home: the error from DY's code (${answer('Is anything broken?').join(' / ')})`);
  const body = (await panel.locator('section[aria-label="On this product page"]').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(body.includes('Add to Cart productId SKU-123') && body.includes('2 Add to Cart events on this page, the first shown; 1 more differs') && body.includes('Category Clothing › Socks'),
    `Home: the product page's SKU against its next Add to Cart, and the category it was reached from (${body.slice(0, 260)})`);
  const idCard = (await panel.locator('.dsi-card', { hasText: 'Identity' }).last().innerText()).replace(/\s+/g, ' ');
  check(idCard.includes('_dyid matches _dyid_server') && idCard.includes(DYID) && idCard.includes('Differs: Secure'), `Home: the identity card (${idCard.replace(DYID, 'the ID')})`);
  check(text.includes('Watching only. Nothing leaves this browser.'), 'Home: says it only watches');
  await shots('dashboard');

  // Alert dots on the rail for findings not yet opened, and the same count on the toolbar icon.
  const dots1 = await dots();
  const total1 = Object.values(dots1).reduce((a, b) => a + b, 0);
  check(['Context', 'Events', 'Identity', 'Errors'].every((p) => dots1[p] > 0) && !dots1.Setup && !dots1.API, `dots on the pages with findings (${JSON.stringify(dots1)})`);
  const badge1 = await badge();
  check(badge1 === String(total1), `the toolbar icon counts the same findings (${badge1} for ${total1})`);
  await panel.locator('.answers .answer', { hasText: 'Does DY know this page?' }).click();
  await wait(400);
  check((await panel.locator('main h1').innerText()) === 'Context' && !(await dots()).Context, 'an answer opens its page, which clears its dot');
  const badge2 = await badge();
  check(badge2 === String(total1 - dots1.Context), `the toolbar count drops by the findings opened (${badge2})`);
  await openPage('Home');

  // Masking: one click hides IDs and cookie values everywhere, and is remembered.
  await panel.locator('main').getByRole('button', { name: 'Mask IDs and cookie values for screen sharing' }).click();
  await wait(200);
  const shown = [];
  for (const name of ['Home', 'API', 'Events', 'Identity', 'Log']) {
    await openPage(name);
    if (name === 'Log') await panel.getByRole('button', { name: /^All/ }).click();
    if (name === 'API') for (const sum of await panel.locator('.api-more > summary').all()) await sum.click();
    await wait(200);
    const t = await panel.locator('main').innerText();
    if (t.includes(DYID) || t.includes(JSESSION)) shown.push(name);
  }
  check(!shown.length && (await panel.locator('nav.rail .rail-mask').getAttribute('aria-pressed')) === 'true', `masked: no ID or session value on any page${shown.length ? ` (shown on ${shown.join(', ')})` : ''}`);
  await panel.reload();
  await wait(1200);
  check((await panel.locator('nav.rail .rail-mask').getAttribute('aria-pressed')) === 'true', 'masking is remembered');
  await panel.locator('nav.rail .rail-mask').click();
  await wait(200);
  check((await panel.locator('main').innerText()).includes(DYID), 'one more click shows them again');

  // Setup, as before.
  await openPage('Setup');
  text = await panel.locator('main').innerText();
  check(text.includes('Installed') && text.includes('8765432') && text.includes('Open in admin'), 'Setup shows Installed and the section with its admin link');
  check(text.includes('Match the US data centre') && /High in the head|Middle of the head|Low in the head/.test(text), 'Setup shows the data centre and the snippet position');
  const setupStates = await panel.locator('.checks .check').evaluateAll((els) => els.map((el) => el.className));
  check(setupStates.length === 9 && setupStates.every((c) => c.includes('check--ok')), `every How it loads check passes on the shop (${setupStates.map((c) => c.replace('check check--', '')).join(', ')})`);
  check(text.includes('api_dynamic.js') && /load timeline/i.test(text), 'Setup shows the timeline and the scripts');
  await shots('setup');

  // Context: the site's summary and page-type tiles, then the product page's context, its timing
  // (the run order behind Timeline), the SKU against the Add to Cart events, the category map from
  // the category page before it, and the page's own facts for reference (folded).
  await openPage('Context');
  await panel.locator('.ctx-checking').waitFor({ state: 'detached', timeout: 8000 }).catch(() => undefined);
  text = await panel.locator('main').innerText();
  check((await panel.locator('.type-capsule').innerText().catch(() => '')) === 'PRODUCT', 'Context shows the type capsule');
  const siteCard = (await panel.locator('.site-card').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(/^Context on this site 2 page loads/i.test(siteCard) && siteCard.includes('Set well on 1 of 2 page types') && siteCard.includes('PRODUCT: 1 of 2 Add to Cart events sent productId SKU-2, but the context said SKU-123')
    && siteCard.includes('Set by an inline script, on every page load') && /Timing Before api_dynamic\.js every time, \d+ (to \d+ )?ms ahead/.test(siteCard),
    `Context: the site's summary (${siteCard.slice(0, 400)})`);
  // Any lng is fine if it matches the product feed: en and en_GB are noted, never flagged.
  check(siteCard.includes("Language lng changed between pages: en on 1 page, en_GB on 1 page. Check each matches its product feed")
    && !siteCard.includes('CATEGORY:'), `Context: lng noted on the site summary, not flagged (${siteCard.slice(0, 600)})`);
  const typeTiles = (await panel.locator('.type-grid .type-tile').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  check(typeTiles.length === 4 && /^HOMEPAGE Not seen yet$/.test(typeTiles[0]) && /^CATEGORY ×1 Clothing › Socks \d\d:\d\d:\d\d · \/category\/socks$/.test(typeTiles[1])
    && /^PRODUCT ×1 1 of 2 Add to Cart events sent productId SKU-2, but the context said SKU-123 This page · \d\d:\d\d:\d\d$/.test(typeTiles[2]) && /^CART Not seen yet$/.test(typeTiles[3]),
    `Context: the page-type tiles, latest of each (${typeTiles.join(' | ')})`);
  check(/Set \d+ ms before api_dynamic\.js, once\. One page view\./.test(text) && !text.includes('api_dynamic.js ran'), `Context: timing in one line, the run order folded (${(/Set \d+ ms[^\n]*/.exec(text) ?? ['none'])[0]})`);
  await panel.locator('.page-checks').getByRole('button', { name: 'Timeline' }).click();
  await wait(200);
  text = await panel.locator('main').innerText();
  check(text.includes('Context set: PRODUCT · SKU-123') && text.includes('api_dynamic.js ran') && text.includes('uia page view sent: PRODUCT'), 'Context timeline: set, scripts ran, page view');
  check(text.includes('DY.recommendationContext = {') && text.includes('type: "PRODUCT"') && text.includes('by an inline script (line 3)'), 'Context shows the code as set, and who set it');
  const ctxChecks = await panel.locator('.checks .check').evaluateAll((els) => els.map((el) => [el.querySelector('.check-label')?.textContent, el.className.replace('check check--', '')]));
  const ctxState = (label) => ctxChecks.find(([l]) => l === label)?.[1];
  check(ctxState('Same SKU as the Add to Cart on this page') === 'differs' && text.includes('1 of 2 Add to Cart events sent productId SKU-2, but the context said SKU-123.'),
    `Context: the SKU-2 adds differ from the product page's SKU (${ctxChecks.map((c) => c.join('=')).join(', ')})`);
  check(ctxState('DY received the context the page set') === 'ok' && /Format: type, data and lng as DY expects/.test(text), `Context format and page view as expected (${(/Format:[^\n]*/.exec(text) ?? ['none'])[0]})`);
  // An ok check keeps its detail folded: read it from the row.
  const orderDetail = await panel.locator('.check', { hasText: 'Reached DY before the next page context' }).first().locator('.check-detail').textContent();
  check(ctxState('Reached DY before the next page context') === 'ok' && /DY got (it|each) while PRODUCT · SKU-123 was the latest page context\./.test(orderDetail ?? ''),
    `Context: the adds reached DY while the product context was the latest (${orderDetail})`);
  check(text.includes('This SKU was opened from Clothing › Socks') && (await panel.locator('.node--current').innerText().catch(() => '')).includes('Socks'), 'Category map: SKU-123 under Clothing › Socks');
  check(!text.includes('Home › Socks › Merino socks') && !/CATEGORY\s+Clothing › Socks\s+Page load/.test(text), 'Reference and the change list start folded');
  for (const summary of await panel.locator('.fold summary').all()) await summary.click();
  await wait(200);
  text = await panel.locator('main').innerText();
  check(text.includes('Home › Socks › Merino socks') && text.includes('en-GB'), "Reference: the page's breadcrumb and html lang");
  check(/CATEGORY\s+Clothing › Socks/.test(text) && /PRODUCT\s+SKU-123/.test(text), 'Context changes list the category page and the product page');
  // A tile opens that type's latest page below, with Back to this page.
  await panel.locator('.type-tile').filter({ has: panel.locator('.tile-type', { hasText: /^CATEGORY$/ }) }).click();
  await wait(200);
  const openedCat = (await panel.locator('section.opened').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(/^CATEGORY PAGE \d\d:\d\d:\d\d · \/category\/socks Back to this page/.test(openedCat) && openedCat.includes('type: "CATEGORY"'), `Context: the CATEGORY tile opens its page (${openedCat.slice(0, 160)})`);
  await panel.getByRole('button', { name: 'Back to this page' }).click();
  await wait(200);
  check((await panel.locator('section.opened').count()) === 0 && (await panel.locator('section[aria-label="This page"]').count()) === 1, 'Context: Back to this page');
  await shots('context');

  // Events: every dpx and uia on both pages, checked.
  await openPage('Events');
  text = await panel.locator('main').innerText();
  const chips = await panel.locator('.filters .dsi-filter').allInnerTexts();
  check(chips.length === 5 && /^Differs\s+[1-9]/.test(chips[3]) && /^Custom\s+[1-9]/.test(chips[4]), `Events filters with counts (${chips.join(' | ')})`);
  const evRows = await panel.locator('.ev-row').evaluateAll((els) => els.map((el) => [el.querySelector('.ev-title')?.textContent, el.querySelector('.ev-summary')?.textContent, el.querySelector('.ev-status')?.textContent]));
  const evRow = (title, summary) => evRows.find(([t, s]) => t === title && (!summary || s.includes(summary)));
  check(evRow('Add to Cart', 'productId SKU-123')?.[2] === 'as expected' && evRow('Add to Cart', 'productId SKU-2')?.[2] === 'differs', `Events: SKU-123 add as expected, SKU-2 add differs (${evRows.filter((r) => r[0] === 'Add to Cart').map((r) => r.join(' / ')).join(' ; ')})`);
  check(evRow('Sync Cart')?.[2] === 'as expected' && evRow('Page view', 'PRODUCT · SKU-123')?.[2] === 'as expected' && evRow('Page view', 'CATEGORY · Clothing › Socks')?.[2] === 'as expected', 'Events: Sync Cart and both page views as expected');
  // route() can't answer a beacon sent as a page unloads, so --host-rules refuses it: the custom
  // Leaving event shows that it never reached DY.
  await panel.locator('.ev-row', { hasText: 'Leaving' }).first().click();
  await wait(200);
  const leavingDetail = await panel.locator('.ev-row-wrap', { hasText: 'Leaving' }).first().locator('.ev-detail').innerText().catch(() => '');
  check(evRow('Leaving')?.[2] === 'differs' && leavingDetail.includes('Not delivered: net::ERR_CONNECTION_REFUSED'), `Events: the custom Leaving event from the category page, refused here (${evRow('Leaving')?.join(' / ')})`);
  await panel.locator('.ev-row', { hasText: 'Leaving' }).first().click();
  const visitOrder = await panel.locator('.check', { hasText: 'Reached DY before the next page context' }).first().locator('.check-detail').textContent();
  check(text.includes('Sync Cart on every page load') && text.includes('The same currency on every revenue event') && visitOrder === 'All 2 Add to Cart events reached DY before the next page context.',
    `Events: checks across the visit, the Add to Cart order among them (${visitOrder})`);
  await panel.locator('.ev-row', { hasText: 'productId SKU-123' }).first().click();
  await wait(200);
  const detailText = await panel.locator('.ev-detail').first().innerText();
  check(detailText.includes('dyType add-to-cart-v1') && detailText.includes('Price × quantity: 49.99 × 1') && detailText.includes("The product page's SKU"), 'Events: an Add to Cart opens to its properties and checks');
  await panel.locator('.ev-row', { hasText: 'productId SKU-2' }).first().click();
  await wait(200);
  const differsDetail = await panel.locator('.ev-row-wrap', { hasText: 'productId SKU-2' }).first().locator('.ev-detail').innerText();
  check(differsDetail.includes('The context says SKU-123') && differsDetail.includes('Check both SKUs in the feed'), 'Events: the differing add says why, with the next step');
  check(/\d+ events on 2 pages since \d\d:\d\d:\d\d\./.test(text), 'Events footer counts events and pages');
  await shots('events');
  // Custom events hide with one chip; a custom event that differs stays under Differs and in the note.
  await panel.locator('.filter-toggle').click();
  await wait(200);
  const hiddenText = await panel.locator('main').innerText();
  const titlesHidden = await panel.locator('.ev-title').allInnerTexts();
  check(!titlesHidden.includes('Leaving') && titlesHidden.includes('Add to Cart') && /1 custom event hidden, 1 differs \(still under Differs\)\./.test(hiddenText) && /^Custom hidden/.test(await panel.locator('.filter-toggle').innerText()),
    `Events: Custom hides the custom events and says one differs (${hiddenText.match(/\d+ custom events? hidden[^.]*\./)?.[0]})`);
  await shots('events-custom-hidden');
  await panel.locator('.dsi-filter', { hasText: 'Differs' }).click();
  await wait(200);
  check((await panel.locator('.ev-title').allInnerTexts()).includes('Leaving'), 'Events: a hidden custom event that differs still shows under Differs');
  await panel.locator('.dsi-filter', { hasText: 'All' }).click();
  await panel.locator('.events-hidden .link').click();
  await wait(200);
  check((await panel.locator('.ev-title').allInnerTexts()).includes('Leaving'), 'Events: Show brings custom events back');

  // API calls (0.6.7 layout): the visit in one card with every check folded, the newest page with
  // calls, earlier pages one line each. Each Choose reads as a few lines; its tables and raw bodies fold.
  await openPage('API');
  text = await panel.locator('main').innerText();
  const counts2 = (await panel.locator('.api-counts').innerText()).replace(/\s+/g, ' ');
  check(counts2 === '2 choose · 2 engagement · 0 failed', `API calls counts (${counts2})`);
  check((await panel.locator('.api-setup-tag').innerText()) === 'script + API · script first', 'API calls: setup found, script first');
  check(text.includes('Every call named one visitor') && /IDs\s+Sent on all \d+ calls, the same as the cookies/.test(text), `API calls: the visit card's headline and IDs line (${(/This visit[\s\S]{0,200}/.exec(text) ?? [''])[0].replace(/\s+/g, ' ')})`);
  check((await panel.locator('.api-logs-link').getAttribute('href')) === 'https://adm.dynamicyield.com/r?redirectToSectionId=8765432#/r/api/logs', 'API calls: a link to DY’s API logs for the section');
  await panel.locator('.api-all-checks > summary').click();
  await wait(150);
  text = await panel.locator('main').innerText();
  check(text.includes('On both page loads with Choose, the first Choose went out after DY\u2019s script ran. See the identity flow'), 'API calls: the folded checks open to the setup found');
  const apiChecks = await panel.locator('.api-all-checks .checks .check').evaluateAll((els) => els.map((el) => [el.querySelector('.check-label')?.textContent, el.className.replace('check check--', '')]));
  const apiState = (label) => apiChecks.find(([l]) => l === label)?.[1];
  check(['Calls send the IDs whenever the cookies exist', 'IDs sent match the DY cookies on the page', 'Every call sends the same device identification', 'Cookies returned by Choose are set on the page', 'Engagements report a decision or slot Choose returned', 'Every API call gets a successful answer'].every((l) => apiState(l) === 'ok'),
    `API calls: identity, cookies and engagement checks pass (${apiChecks.map((c) => c.join('=')).join(', ')})`);
  // The shop's server sets _dyid_server on a first visit, which only a Choose on the server could give it.
  // A check that isn't ok or differs keeps its detail folded: read it from the row.
  const signs = await panel.locator('.api-all-checks .check', { hasText: 'Signs that Choose runs on the customer' }).first().locator('.check-detail').textContent();
  check(apiState('Signs that Choose runs on the customer\u2019s server') === 'unknown' && (signs ?? '').includes('On a first visit (no DY cookies sent), the page response set _dyid_server'), `API calls: the shop's first-visit _dyid_server shows as a sign of Choose on the server (${signs})`);
  // The product page's Choose: open it from the list when a later page has calls too.
  if (!(await panel.locator('.api-card', { hasText: 'PDP Hero' }).count())) {
    await panel.locator('.api-line', { hasText: '/product/socks' }).first().click();
    await wait(150);
  }
  const card = await panel.locator('.api-card', { hasText: 'PDP Hero' }).first();
  const lines = await card.innerText();
  check(lines.includes('Sent the visitor\u2019s IDs, the same as the cookies') && lines.includes('The 2 cookies it returned were set, with their maxAge') && /3 campaigns: PDP Hero \(Variation B\), PDP Recs \(2 products\), Free delivery bar \(nothing\)/.test(lines),
    `Choose card: IDs and cookies in a line each, campaigns in the summary (${lines.replace(/\s+/g, ' ').slice(0, 260)})`);
  check(/On the page: 2 of 2 products, in ul\.grid/.test(lines) && lines.includes('PDP Hero: On the page, matched by its text \u201cFree delivery on every order today\u201d, in p.promo'),
    `Choose card: where each campaign sits on the page (${(/PDP Hero: On[^\n]*|On the page[^\n]*/.exec(lines) ?? ['none'])[0]})`);
  await card.locator('.api-show').first().click();
  await wait(400);
  const outlined = await shop.evaluate(() => !!document.getElementById('__atomiser_outline__'));
  const gone = (await card.innerText()).includes('Not on the page now');
  check(shop.url().includes('/product/socks') ? outlined : gone, `Show on page: outlined in the tab, or not on the page now (${shop.url()}, outlined ${outlined})`);
  await card.locator('.api-show').nth(1).click();
  await wait(400);
  await shop.screenshot({ path: join(out, 'show-on-page.png') });
  check(!(await card.locator('.api-raw').count()), 'Choose card: tables and raw bodies folded');
  await card.locator('.api-more > summary').click();
  await wait(150);
  const cardOpen = await card.innerText();
  check(/user\.dyid[\s\S]*Same as _dyid[\s\S]*user\.dyid_server[\s\S]*Same as _dyid_server[\s\S]*session\.dy[\s\S]*Same as _dyjsession/.test(cardOpen), 'Choose card: every ID the same as the page\'s cookie');
  check(/PDP Hero[\s\S]*custom code[\s\S]*Variation B/.test(cardOpen) && /PDP Recs[\s\S]*recs[\s\S]*2 products/.test(cardOpen) && /Free delivery bar[\s\S]*NO_DECISION[\s\S]*nothing/.test(cardOpen), 'Choose card: the campaigns returned');
  check(/_dyid_server[\s\S]*Set on the page, with its maxAge[\s\S]*_dyjsession[\s\S]*Set on the page, with its maxAge/.test(cardOpen), `Choose card: both cookies written back (${(/Cookies returned[\s\S]*/.exec(cardOpen) ?? [''])[0].replace(/\s+/g, ' ').slice(0, 200)})`);
  const raw = await card.locator('.api-raw').innerText();
  check(raw.includes('"selector"') && raw.includes('"decisionId": "dec-hero"'), 'Choose card opens to its request and response');
  for (const sum of await panel.locator('.api-more:not([open]) > summary').all()) await sum.click();
  await wait(150);
  const eng = await panel.locator('main').innerText();
  check(eng.includes('decisionId matches the Choose response for PDP Hero') && eng.includes('slotId matches the Choose response for PDP Recs, slot 2 (SKU SKU-2)'), 'Engagement: the click and the slot click match Choose');
  await shots('api');

  // Experiences: one row per campaign, by name from DY's script, this page first; the bucket and dyexps fold away.
  await openPage('Experiences');
  await wait(300);
  text = await panel.locator('main').innerText();
  check(/Smoke hero[\s\S]*All visitors · Variation A/.test(text) && /Size guide[\s\S]*isn’t on the page/.test(text) && /Exit offer[\s\S]*may wait for a trigger/.test(text) && /PDP Hero/.test(text), `Experiences: campaigns by name with their status (${text.replace(/\s+/g, ' ').slice(0, 300)})`);
  check(/Not shown[\s\S]*Size guide: its spot #size-guide isn’t on the page/.test(text), 'Experiences: the visit card names the campaign whose spot is missing');
  check(await panel.locator('.exp-row a[aria-label="Open Smoke hero in DY admin"]').count() === 1, 'Experiences: each named campaign links to DY admin');
  await panel.locator('.exp-visit details > summary').click();
  await wait(150);
  text = await panel.locator('main').innerText();
  check(text.includes(`Bucket ${Number(BigInt.asUintN(64, BigInt(DYID)) >> 52n) % 100}: DY Experiences`), `Experiences: the global control group bucket from _dyid, folded under the visit (${(/Bucket[^\n]*/.exec(text) ?? ['none'])[0]})`);
  const stored = await panel.locator('.stored').innerText();
  check(/_dyexps[\s\S]*\b1\s*version 101\s+11\b[\s\S]*\b2\s*version 102\s+22\b/.test(stored) && stored.includes('2 of 2 match'), `Experiences: dyexps read as a table and matched with the beacons (${stored.replace(/\s+/g, ' ').slice(0, 140)})`);
  await panel.locator('.exp-visit details > summary').click();
  await shots('experiences');
  await panel.locator('.exp-row-main', { hasText: 'Smoke hero' }).first().click();
  await panel.locator('.exp-detail').waitFor({ timeout: 3000 }).catch(() => undefined);
  text = await panel.locator('.exp-detail').innerText().catch(() => '');
  check(/Smoke hero[\s\S]*All visitors[\s\S]*Variation A · 50% of traffic[\s\S]*After body[\s\S]*campaign 101 · experiment 1 · variation 11/.test(text) && /Where it ran/i.test(text), `Experiences: a campaign opens with its experience, variation, place and IDs (${text.replace(/\s+/g, ' ').slice(0, 260)})`);
  await shots('experiences-campaign');
  await panel.locator('.exp-detail .btn--primary', { hasText: 'Show on page' }).click();
  await wait(400);
  check(await shop.evaluate(() => !!document.getElementById('__atomiser_outline__')), 'Experiences: Show on page outlines a script campaign at the selector DY places it at');
  await panel.locator('.exp-detail .back').click();

  await openPage('Identity');
  text = await panel.locator('main').innerText();
  check(text.includes('Values match') && text.includes(DYID), 'Identity shows both IDs and Values match');
  const rows = await panel.locator('.checks-table tbody tr').evaluateAll((trs) => trs.map((tr) => [tr.querySelector('th').innerText, tr.querySelector('.result').className.replace('result result--', '')]));
  const row = (label) => rows.find(([l]) => l === label)?.[1];
  check(row('Same value as _dyid') === 'ok' && row('Set by the server') === 'ok' && row('Expiry about 1 year') === 'ok' && row('Domain and path') === 'ok', `Identity: match, set by the server, 1 year, localhost path / (${rows.map((r) => r.join('=')).join(', ')})`);
  check(row('Secure') === 'differs' && text.includes('Add Secure to the Set-Cookie header'), 'Identity: Secure differs on http localhost, with the next step');
  check(text.includes('Active cookie consent is in use') && text.includes('before api_static.js ran'), 'Identity shows consent set before api_static.js');
  check(text.includes('DY.userActiveConsent = { accepted: true }')
    && /On the last load: false at \+\d+ ms by an inline script \(line \d+\); then true at \+\d+ ms by consent\.js \(line 1\), after api_static\.js ran\./.test(text),
    `Identity shows the latest consent and when the consent tool changed it (${(/On the last load[^\n]*/.exec(text) ?? ['none'])[0]})`);
  check(text.includes('DY cookies were written after consent.'), 'DY cookies judged by the consent at the time');
  check(text.includes('Also in local storage, same value'), "Identity shows DY's copy of _dyid in local storage");
  await shots('identity');
  await panel.locator('main').getByRole('button', { name: 'Mask IDs and cookie values for screen sharing' }).click();
  await wait(200);
  text = await panel.locator('main').innerText();
  check(!text.includes(DYID) && text.includes('Show IDs'), 'Mask IDs hides both IDs');
  await panel.locator('main').getByRole('button', { name: 'Show IDs and cookie values' }).click();

  // Errors and speed: the error DY's script logged, every DY request through, and how long DY took.
  await openPage('Errors');
  text = await panel.locator('main').innerText();
  const errChecks = await panel.locator('.checks .check').evaluateAll((els) => els.map((el) => [el.querySelector('.check-label')?.textContent, el.className.replace('check check--', '')]));
  const errState = (label) => errChecks.find(([l]) => l === label)?.[1];
  check(errState('No errors from DY\u2019s code') === 'differs' && errState('Every DY request went through') === 'ok' && errState('No engagements waiting to be sent again') === 'ok' && errState('The page\u2019s Content Security Policy allows what DY needs') === 'ok',
    `Errors: the checks on this page load (${errChecks.map((c) => c.join('=')).join(', ')})`);
  const errItem = (await panel.locator('.err-list .err').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(/^console \+\d+ ms api_static\.js TypeError: Cannot read properties of null \(reading 'appendChild'\)/.test(errItem), `Errors: the error from DY's code, with its file (${errItem.slice(0, 200)})`);
  const speed = (await panel.locator('section[aria-label="Speed"]').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(/api_dynamic\.js [\d,]+ ms/.test(speed) && /api_static\.js [\d,]+ ms/.test(speed) && /First Choose Answered \+\d+ ms · sent \+\d+ ms · took [\d,]+ ms/.test(speed) && /Page view Sent \+\d+ ms/.test(speed),
    `Errors: the scripts' load times, the first Choose and the page view (${speed.slice(0, 260)})`);
  check(text.includes('Nothing in _dyrc or _dybatch: DY had nothing waiting to send again.'), 'Errors: nothing kept to send again');
  await panel.locator('.err-list .copy-btn').first().click();
  await wait(200);
  const errNote = await lastCopied();
  check(errNote.startsWith('Dynamic Yield check: An error from DY\u2019s code\nWhat we saw: TypeError: Cannot read properties of null (reading \'appendChild\') (in api_static.js)\nWhat DY expects: Open the campaign named in the stack trace.\n')
    && /\nEvidence: console\.error, \d{1,2} \w{3} \d{4}, \d\d:\d\d:\d\d, http:\/\/localhost:\d+\/product\/socks\n/.test(errNote) && /\nDY section 8765432 · Implementation Atomiser \d+\.\d+\.\d+$/.test(errNote),
    `Copy note: what was seen, what DY expects and the evidence (${errNote.replace(/\n/g, ' ⏎ ')})`);
  await shots('errors');

  await openPage('Log');

  // Repeat the last real click (the second Add button, which has no ID) from the panel.
  const lastClick = await panel.locator('.click-last').innerText().catch(() => '');
  check(/button "Add"/.test(lastClick), `panel shows the last click (${lastClick.replace(/\s+/g, ' ')})`);
  await panel.getByRole('button', { name: 'Repeat it as a scripted click' }).click();
  await wait(2500);
  const result = await panel.locator('.click-result').innerText().catch(() => '');
  check(/DY sent Event Add to Cart/.test(result), `panel says what DY sent after the scripted click (${result})`);

  const readLog = async () => (await sw.evaluate(() => chrome.storage.session.get(null)))[`log:${tabId}`] ?? [];
  let log = await readLog();
  const pages = log.filter((e) => e.k === 'page');
  check(pages.length === 2 && pages[0].url.endsWith('/category/socks') && pages[1].url.endsWith('/product/socks') && pages[1].redirectedFrom?.endsWith('/go/socks'), 'one page for the redirect, first URL kept');
  // The rest is about the product page.
  const productEntries = groupByPage(log).find((g) => g.page?.url.endsWith('/product/socks'))?.entries ?? [];
  const has = (pred) => productEntries.filter(pred).length;
  check(has((e) => e.k === 'site-set-cookie' && e.cookies[0]?.name === '_dyid_server') >= 1, "site's server set _dyid_server");
  check(has((e) => e.k === 'note' && e.kind === 'script-tag' && /api_dynamic\.js$/.test(e.data.src)) === 1, 'api_dynamic.js tag seen');
  check(has((e) => e.k === 'dy' && e.kind === 'script-static' && e.status === 200) === 1, 'api_static.js loaded');
  check(has((e) => e.k === 'dy' && e.kind === 'pageview' && e.body?.format === 'json') === 1, 'uia page view with its body');
  check(has((e) => e.k === 'dy' && e.kind === 'batch' && e.body?.value?.data?.length === 2) === 1, 'batch beacon classified');
  check(has((e) => e.k === 'dy' && e.kind === 'choose' && e.body?.value?.user?.dyid === DYID && e.status === 200) === 1, 'Choose with its body and status');
  const chooseReq = productEntries.find((e) => e.k === 'dy' && e.kind === 'choose');
  const chooseNote = productEntries.find((e) => e.k === 'note' && e.kind === 'fetch-response' && /\/choose$/.test(e.data.url));
  check(!!chooseReq?.bodyHash && chooseNote?.data.reqHash === chooseReq.bodyHash && chooseNote?.data.api?.choices?.length === 3 && chooseNote.data.api.choices[1].variations[0].slots.length === 2,
    'Choose answer kept with its campaigns and slots, paired to its request by fingerprint');
  check(has((e) => e.k === 'dy' && e.kind === 'engagement-api' && e.status === 204 && e.body?.value?.engagements?.length === 2) === 1, 'Engagement with its body and 204');
  check(has((e) => e.k === 'note' && e.kind === 'load' && e.data.storage?.exps?._dyexps) === 1, "load note keeps DY's _dyexps");
  check(has((e) => e.k === 'note' && e.kind === 'objects' && e.data.hasDY && e.data.hasDYO) >= 1, "DY and DYO looked at again after DY's scripts ran");
  check(has((e) => e.k === 'dy' && e.method === 'OPTIONS') === 0, `no CORS preflights in the log (the shop sent ${preflights})`);
  const propsOf = (e) => { try { return JSON.parse(e.body?.value?.props ?? '{}'); } catch { return {}; } };
  const sku = (s) => has((e) => e.k === 'dy' && e.kind === 'event' && propsOf(e).productId === s);
  check(sku('SKU-123') === 1 && sku('SKU-2') === 2, 'Add to Cart events: one real, and the second button twice (real and scripted)');
  check(has((e) => e.k === 'note' && e.kind === 'dy-object') === 1, 'DY object noted once, not on each re-set');
  check(has((e) => e.k === 'note' && e.kind === 'cookie-write' && e.data.raw.startsWith('_dy_soct=')) === 1, '_dy_soct written 50 times, noted once');
  check(has((e) => e.k === 'cookie-change' && e.cookie.name === '_dy_soct') === 1, '_dy_soct changed 50 times, logged once');
  check(has((e) => e.k === 'note' && e.kind === 'cookie-write' && e.data.raw.startsWith('_dyid=')) === 1, '_dyid write noted');
  check(has((e) => e.k === 'cookie-change' && !e.removed) >= 4, 'cookie changes for _dyid_server, _dyid, _dyjsession, _dy_soct');
  check(has((e) => e.k === 'cookies' && e.cookies.length === 4) >= 1, 'cookie snapshot holds the four DY cookies');
  check(log.filter((e) => e.k === 'note' && (e.kind === 'beacon' || e.kind === 'xhr')).length === 0, 'no copies of requests Chrome already logged');
  check(has((e) => e.k === 'note' && e.kind === 'dom-ready' && e.data.page?.lang === 'en-GB' && e.data.page?.breadcrumb?.join('/') === 'Home/Socks/Merino socks') === 1, "page facts: html lang and the breadcrumb nav");
  const catFacts = groupByPage(log)[0].entries.find((e) => e.k === 'note' && e.kind === 'dom-ready')?.data.page;
  check(catFacts?.breadcrumb?.join('/') === 'Home/Clothing/Socks', `page facts: the category page's JSON-LD breadcrumb (${catFacts?.breadcrumb?.join(' › ')})`);
  const clicks = productEntries.filter((e) => e.k === 'note' && e.kind === 'user-click');
  check(clicks.length === 2 && clicks[0].data.selector === '#atc' && /nth-of-type\(2\)/.test(clicks[1].data.selector ?? ''), `your clicks recorded with selectors (${clicks.map((c) => c.data.selector).join(' | ')})`);
  check(has((e) => e.k === 'note' && e.kind === 'click-test' && e.data.found && e.data.shown) === 1, 'scripted click found its element');
  check(has((e) => e.k === 'note' && e.kind === 'consent-changed' && e.data.how === 'in place' && /consent\.js/.test(e.data.by?.[0] ?? '')) === 1, 'consent changed in place, noted once with who did it');
  check(has((e) => e.k === 'note' && (e.kind === 'load' || e.kind === 'storage') && e.data.storage?.ids?._dyid === DYID) >= 1, "storage look keeps DY's local _dyid");
  for (const kind of ['start', 'context', 'consent', 'script-tag', 'fetch-response', 'load']) {
    check(has((e) => e.k === 'note' && e.kind === kind) >= 1, `page note: ${kind}`);
  }
  // Each batch of notes arrives with the page's clock against the browser's, and its page document.
  const pageNotes = log.filter((e) => e.k === 'note' && e.kind !== 'click-test');
  const leads = pageNotes.map((e) => e.cs);
  const docsSeen = new Set(pageNotes.map((e) => e.doc));
  check(leads.every((x) => typeof x === 'number' && Math.abs(x) < 1000) && pageNotes.every((e) => typeof e.doc === 'string') && docsSeen.size >= 2,
    `notes carry the page clock's lead and their page document (leads ${Math.min(...leads)} to ${Math.max(...leads)} ms, ${docsSeen.size} documents)`);
  const startT = productEntries.find((e) => e.k === 'note' && e.kind === 'start')?.t ?? Infinity;
  const tagT = productEntries.find((e) => e.k === 'note' && e.kind === 'script-tag')?.t ?? -Infinity;
  check(startT < tagT, 'watcher started before the DY script tag');

  text = await panel.locator('main').innerText();
  check(text.includes('8765432') && /Add to Cart\s*×\s*3/.test(text), 'Log shows the facts with Add to Cart ×3');
  const keys = await panel.locator('.row-key').allInnerTexts();
  check(keys.some((k) => /^props \{ dyType: "add-to-cart-v1"/.test(k)) && keys.some((k) => /^ctx \{ type: "PRODUCT", data: \["SKU-123"\], lng: "en_GB" \}/.test(k)),
    `Log rows lead with props for dpx and ctx for uia (${keys.slice(0, 2).join(' | ')})`);
  check(text.includes('Event Add to Cart') && text.includes('You clicked button "Add"') && !text.includes('_dy_soct'), 'Log opens on Events');
  await panel.screenshot({ path: join(out, 'log-440.png'), fullPage: true });

  // The go-live QA journey counts only what happens after it starts: here, from the hat page on.
  await openPage('QA');
  const preview = await panel.locator('.qa-steps--preview .qa-step-name').evaluateAll((els) => els.map((el) => el.firstChild?.textContent));
  check(preview.join(' | ') === 'Setup | Home | Category | Product | Cart | Confirmation | Login or signup | Identity | API engagement | Consent | Errors' && (await panel.locator('.qa-steps--preview .qa-auto').count()) === 2,
    `QA: the journey's steps before it starts, Setup and Errors automatic (${preview.join(' | ')})`);
  await panel.getByRole('button', { name: 'Start as I am' }).click();
  await wait(400);
  const qaMark = async () => (await panel.locator('nav.rail .rail-qa').innerText().catch(() => '')).trim();
  const qaStarted = await qaMark();
  // The API engagement step is optional: it counts once it's tried. The run opens at the Test stage, with what to do next.
  const stageStart = (await panel.locator('.stage--now').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  const nextStart = (await panel.locator('.qa-next').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  check(qaStarted === '0/10' && (await panel.locator('.qa-steps .qa-step--todo').count()) === 11 && stageStart === '1 Test' && /^NEXT \d+ steps to go /i.test(nextStart)
    && (await panel.getByRole('button', { name: 'End and review' }).count()) === 1,
    `QA: started at the Test stage, nothing seen yet (${qaStarted} | ${stageStart} | ${nextStart.slice(0, 120)})`);

  // Leave the page: its last beacon lands after the next page starts, but belongs to the first.
  await shop.click('#next');
  await wait(3000);
  log = await readLog();
  const groups = groupByPage(log);
  const leaving = (g) => g.entries.some((e) => e.k === 'dy' && e.body?.value?.name === 'Leaving');
  check(groups.length === 3 && leaving(groups[0]) && leaving(groups[1]) && !leaving(groups[2]), 'beacon sent while leaving shows on the page it left');
  check(groups[1].entries.filter((e) => e.k === 'note' && e.kind === 'user-click' && e.data.selector === '#next').length === 1, 'the link click recorded too');
  const hatSync = groups[2].entries.find((e) => e.k === 'dy' && e.body?.value?.name === 'Sync Cart');
  const synced = hatSync ? JSON.parse(hatSync.body.value.props).cart.map((x) => `${x.productId}×${x.quantity}`).join(' ') : '';
  check(synced === 'SKU-123×1 SKU-2×2', `the next page's Sync Cart carries the cart (${synced})`);

  // The hat page's server picked recommendations and a banner: their IDs are found in the page and
  // in the site's own answer, and a click on one is checked for an Engagement call.
  await shop.click('h1');
  await shop.click('#recs .tile:nth-of-type(1) .rec-add');
  await wait(1500);
  log = await readLog();
  const hat = groupByPage(log).at(-1)?.entries ?? [];
  // The hat page asks Chrome to fetch the scarf page ahead of a click: that's no page load.
  check(groupByPage(log).length === 3 && hat.some((e) => e.k === 'page' && e.speculative === 'prefetch' && e.url.endsWith('/product/scarf')),
    `Chrome's prefetch of the next page stays a row on the page that asked for it (${log.filter((e) => e.k === 'page').map((e) => `${new URL(e.url).pathname}${e.speculative ? ` ${e.speculative}` : ''}`).join(', ')})`);
  const titleClick = hat.find((e) => e.k === 'note' && e.kind === 'user-click' && e.data.tag === 'h1');
  check(titleClick && !titleClick.data.dy, `a click outside the recommendations carries no DY IDs (${JSON.stringify(titleClick?.data.dy ?? null)})`);
  const found = (source) => hat.filter((e) => e.k === 'note' && e.kind === 'dy-ids' && e.data.source === source).flatMap((e) => e.data.items);
  const inPage = found('page');
  const inAnswer = found('response');
  const onTiles = inPage.filter((x) => x.where === '#recs … div.tile');
  check(onTiles.length === 2 && inPage.every((x) => x.kind === 'slot' && x.variations[0] === 3003) && onTiles.map((x) => x.sku).join(',') === 'SKU-31,SKU-32' && inPage.some((x) => x.sku === 'SKU-888' && x.where === '#page-data'),
    `slot IDs found in the page's HTML (${inPage.map((x) => `${x.kind} ${x.sku} ${x.where}`).join(' | ')})`);
  check(inAnswer.length === 1 && inAnswer[0].kind === 'decision' && inAnswer[0].variations[0] === 4004 && hat.some((e) => e.k === 'note' && e.kind === 'dy-ids' && e.data.url === `http://localhost:${port}/api/banner`),
    `a decision ID found in the site's own answer (${inAnswer.map((x) => x.kind).join(',')})`);
  check(!JSON.stringify(hat.filter((e) => e.k === 'note' && e.kind === 'dy-ids')).includes(serverDecision.slice(0, 40)), 'only fingerprints of the IDs are kept, never the IDs');
  const recClick = hat.find((e) => e.k === 'note' && e.kind === 'user-click' && e.data.text === 'Add');
  check(recClick?.data.dy?.count === 1 && recClick.data.dy.where === '#recs … div.tile', `the click on a recommendation carries its slot (${JSON.stringify(recClick?.data.dy ?? null).slice(0, 120)})`);

  await openPage('API');
  text = await panel.locator('main').innerText();
  const facts2 = (await panel.locator('.api-counts').innerText()).replace(/\s+/g, ' ');
  check(facts2.endsWith('· 2 on the server') && (await panel.locator('.api-setup-tag').innerText()) === 'script + API · script first · server too', `API calls: two decisions chosen on the server, and the setup says so (${facts2})`);
  const serverCard = await panel.locator('.api-card', { hasText: 'Chosen on the server' }).first().innerText();
  check(/Variation 3003[\s\S]*3 products: SKU-31, SKU-32, SKU-888[\s\S]*#recs … div\.tile/.test(serverCard) && /Variation 4004[\s\S]*answer \/api\/banner/.test(serverCard), `API calls: the server card names the variations, SKUs and places (${serverCard.replace(/\s+/g, ' ').slice(0, 200)})`);
  const clickCard = panel.locator('.api-card[aria-label="Your click on content Choose picked"]').first();
  const waitingText = await clickCard.innerText();
  // For 10 seconds after the click the card waits for its CLICK or SLOT_CLICK, then asks for a look in DY's API logs.
  check(/Waiting for a CLICK or SLOT_CLICK · \d+ s of 10/.test(waitingText) || waitingText.includes('no engagement'), `API calls: the click waits for its engagement (${waitingText.replace(/\s+/g, ' ').slice(0, 160)})`);
  await panel.locator('.api-card--check').first().waitFor({ timeout: 15000 });
  const clicksCard = await clickCard.innerText();
  check(clicksCard.includes('No CLICK or SLOT_CLICK left the browser: the customer\u2019s server may report it') && /Check it in DY[\s\S]*DY\u2019s API logs for section 8765432[\s\S]*Filter by this visitor\u2019s _dyid \S+[\s\S]*Look for a CLICK or SLOT_CLICK at about \d\d:\d\d:\d\d/i.test(clicksCard),
    `API calls: the click on a recommendation, with no Engagement from the browser, and how to check DY's logs (${clicksCard.replace(/\s+/g, ' ').slice(0, 300)})`);
  check((await clickCard.locator('.api-copy-dyid').count()) === 1 && !(await clickCard.locator('.api-nodyid').count()), 'API calls: the steps give the _dyid cookie with a Copy button');
  check((await panel.locator('.api-visit .site-title').innerText()) === '1 click to check in DY\u2019s API logs', `API calls: the visit card asks for the check (${await panel.locator('.api-visit .site-title').innerText()})`);
  await shots('api-noeng');
  await clickCard.locator('.api-mark-missing').click();
  await wait(150);
  const marked = (await clickCard.innerText()).replace(/\s+/g, ' ');
  const clicksFact = (await panel.locator('.api-facts .site-fact', { hasText: 'Clicks' }).innerText()).replace(/\s+/g, ' ');
  check(marked.includes('You marked it not in DY\u2019s API logs') && !(await clickCard.locator('.api-checkdy').count()) && clicksFact.includes('1 not in DY\u2019s API logs'), `API calls: marked not in the logs (${marked.slice(0, 200)} | ${clicksFact})`);
  await clickCard.locator('.api-undo').click();
  await wait(150);
  check((await clickCard.locator('.api-checkdy').count()) === 1, 'API calls: Undo brings the steps back');
  const signs2 = await panel.locator('.check', { hasText: 'Signs that Choose runs on the customer' }).first().locator('.check-detail').textContent();
  check((signs2 ?? '').startsWith('The page held IDs of 2 Choose decisions (3 products) that no Choose in the browser returned, in #recs … div.tile and #page-data and in the site\u2019s own answer from /api/banner'), `API calls: the page's IDs are the first sign of Choose on the server (${signs2})`);
  const clickCheck = await panel.locator('.check', { hasText: 'Clicks on content Choose picked are reported' }).first().locator('.check-detail').textContent();
  check(/^No CLICK or SLOT_CLICK naming it left the browser after your click on content Choose picked \(\u201cAdd\u201d in #recs … div\.tile\)/.test(clickCheck ?? ''), `API calls: the click check (${clickCheck})`);
  await shots('api-server');

  // The Log shows Chrome's prefetch as a row of the page that asked for it.
  await openPage('Log');
  await panel.getByRole('button', { name: /^All/ }).click();
  await wait(300);
  const logText = await panel.locator('main').innerText();
  check(logText.includes('Chrome fetched /product/scarf ahead of a click (prefetch)'), 'Log: the prefetch is a row, not a page load');
  await shots('log-prefetch');

  // A tile holding no IDs: the click counts by the product it opened, whose SKU a slot in the
  // page's data named, and the SLOT_CLICK the tile sent counts as its report.
  await shop.click('#more .plain-tile');
  await shop.waitForURL('**/product/scarf');
  await wait(2500);
  log = await readLog();
  const appIds = groupByPage(log).at(-2)?.entries.filter((e) => e.k === 'note' && e.kind === 'dy-ids').flatMap((e) => e.data.items).filter((x) => x.sku === 'SKU-888') ?? [];
  check(appIds.length === 1 && appIds[0].kind === 'slot', `the slot in the page's data is found (${appIds.map((x) => `${x.kind} ${x.sku} ${x.where}`).join(' | ')})`);
  await openPage('API');
  // The click sits on the page it happened on: look through this page, then each earlier one.
  const clickCards = async () => (await panel.locator('.api-card[aria-label="Your click on content Choose picked"]').allInnerTexts()).join(' ').replace(/\s+/g, ' ');
  let opened = await clickCards();
  for (let i = 0; !opened.includes('SKU-888') && i < (await panel.locator('.api-line').count()); i++) {
    await panel.locator('.api-line').nth(i).click();
    await wait(150);
    opened = await clickCards();
  }
  check(/You opened SKU-888 .*SLOT_CLICK left the browser \d+ ms later/.test(opened), `API calls: the tile click counts by the product it opened (${opened.slice(0, 220)})`);
  const carriedText = (await panel.locator('.api-carried').allInnerTexts()).join(' ').replace(/\s+/g, ' ');
  check(/^Your click on the last page Open the last page on \/product\/hat, which opened this page .*You opened SKU-888/i.test(carriedText), `API calls: the click on the last page follows you to the page it opened (${carriedText.slice(0, 200)})`);
  const clickCheck2 = await panel.locator('.check', { hasText: 'Clicks on content Choose picked are reported' }).first().locator('.check-detail').textContent();
  check((clickCheck2 ?? '').includes('after 1 of the 2 clicks on content Choose picked (\u201cAdd\u201d in #recs … div.tile)') && (clickCheck2 ?? '').includes('The click that opened SKU-888 counts by that product'),
    `API calls: the click check names how the tile click was placed (${clickCheck2})`);
  await shots('api-opened');

  // The rest of the journey: add the scarf to the cart, open the cart, and place the order.
  await shop.click('#atc');
  await wait(500);
  // The Context page while the cart page loads: it keeps the product page until the cart context
  // is seen, says it is checking, and no check shows a result it later changes.
  await openPage('Context');
  await shop.click('#to-cart');
  const samples = [];
  let loadingShot = false;
  for (let i = 0; i < 45; i++) {
    samples.push(await panel.evaluate(() => ({
      type: document.querySelector('.page-header .type-capsule, .page-header .capsule')?.textContent ?? '',
      checking: !!document.querySelector('.ctx-checking'),
      headline: document.querySelector('.site-title')?.textContent ?? '',
      rows: [...document.querySelectorAll('section[aria-label="This page"] .check')].map((el) => [el.querySelector('.check-label')?.textContent ?? '', el.className.replace(/.*check--/, '')]),
    })));
    if (!loadingShot && samples.at(-1).checking && samples.at(-1).type === 'CART') {
      loadingShot = true;
      await panel.screenshot({ path: join(out, 'context-loading-440.png'), fullPage: true });
    }
    await wait(100);
  }
  const types = samples.map((x) => x.type).filter((t, i, a) => i === 0 || t !== a[i - 1]);
  check(types.join(' > ') === 'PRODUCT > CART' && samples.some((x) => x.checking) && !samples.at(-1).checking,
    `Context while the cart loads: PRODUCT until the cart context, then CART, checking until it settles (${types.join(' > ')}; checking in ${samples.filter((x) => x.checking).length} of ${samples.length})`);
  const flips = [];
  const lastState = new Map();
  for (const x of samples.filter((x) => x.type === 'CART')) {
    for (const [label, state] of x.rows) {
      const was = lastState.get(label);
      if (was && was !== 'checking' && state !== was) flips.push(`${label}: ${was} > ${state}`);
      lastState.set(label, state);
    }
  }
  const headlines = samples.map((x) => x.headline).filter((t, i, a) => i === 0 || t !== a[i - 1]);
  check(!flips.length && headlines.length <= 2, `Context while the cart loads: no check changes once shown, the summary changes once (${flips.join('; ') || 'none'} | ${headlines.join(' > ')})`);
  await wait(500);
  await openPage('Home');
  const cartBody = (await panel.locator('section[aria-label="On this cart page"]').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(cartBody.includes('Cart context SKU-123, SKU-2, SKU-888') && cartBody.includes('Sync Cart 3 items') && cartBody.includes('Added in this visit 4 Add to Cart events'),
    `Home on the cart page: the cart context, Sync Cart and the adds (${cartBody.slice(0, 260)})`);
  check((await panel.locator('.answers .answer').first().locator('.dsi-card__answer').innerText()) === 'Both scripts loaded' && (await panel.locator('.answers .answer', { hasText: 'Does DY know this page?' }).locator('.dsi-card__answer').innerText()) === 'CART · 3 SKUs',
    'Home on the cart page: DY knows it as CART with 3 SKUs');
  await shop.click('#order');
  await shop.waitForURL('**/confirmation');
  await wait(2500);
  const purchase = (await panel.locator('section[aria-label="Purchase on this page"]').innerText().catch(() => '')).replace(/\s+/g, ' ');
  const blocks = await panel.locator('main section.block').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  check(purchase.includes('Value 199.96') && purchase.includes('GBP') && purchase.includes('Cart 3 lines') && purchase.includes('ORDER-1001') && blocks[blocks.indexOf('At a glance') + 1] === 'Purchase on this page',
    `Home on the confirmation page: the Purchase leads (${purchase.slice(0, 260)})`);
  const strip = (await panel.locator('.qa-strip').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  check(/^Go-live QA \d+ seen pass · .*\d+ to go/i.test(strip) && !/ of \d+ steps/.test(strip), `Home: the QA journey’s progress in words (${strip})`);

  // The QA journey: the product, cart and order steps ticked; Identity differs on http (no Secure).
  await openPage('QA');
  // A click that can't be made is a failed check, and the rest of the run still reports.
  const tap = (loc) => loc.click({ timeout: 5000 }).then(() => true, (e) => { check(false, `click: ${String(e).split('\n').slice(0, 3).join(' ').slice(0, 300)}`); return false; });
  const flat1 = (t) => t.replace(/\s+/g, ' ').trim();
  const qaSteps = async () => panel.locator('.qa-steps .qa-step').evaluateAll((els) => els.map((el) => [el.querySelector('.qa-step-name')?.firstChild?.textContent, /qa-step--(\w+)/.exec(el.className)?.[1]]));
  // A step by its title: other steps name it in their text ("Blocked by Consent").
  const qaStep = (title) => panel.locator('.qa-steps .qa-step').filter({ has: panel.locator('.qa-step-name', { hasText: new RegExp(`^${title}`) }) });
  const steps1 = await qaSteps();
  const stepState = (steps, title) => steps.find(([t]) => t === title)?.[1];
  if (process.env.SMOKE_DUMP) writeFileSync(process.env.SMOKE_DUMP, JSON.stringify(await readLog()));
  const mark1 = await qaMark();
  const outcome1 = flat1(await panel.locator('.qa-outcome').innerText().catch(() => ''));
  // The shop's Leaving beacon is refused here (DY's hosts answer only what the test serves), and a step
  // never passes while its page shows a differing check: Product and Cart differ on it, and so does Errors.
  const productText = flat1(await qaStep('Product').locator('.qa-step-text').innerText().catch(() => ''));
  check(stepState(steps1, 'Product') === 'differs' && /^Leaving: Reached DY: Not delivered.* Otherwise: Add to Cart: productId SKU-888/.test(productText) && stepState(steps1, 'Cart') === 'differs'
    && stepState(steps1, 'Confirmation') === 'ok' && stepState(steps1, 'Identity') === 'differs'
    && stepState(steps1, 'Home') === 'todo' && stepState(steps1, 'Category') === 'todo' && stepState(steps1, 'Consent') === 'todo'
    // Setup and Errors tick on their own, and the browser's Choose brings an API calls step.
    && stepState(steps1, 'Setup') === 'ok' && stepState(steps1, 'Errors') === 'differs' && stepState(steps1, 'API calls') === 'ok'
    // The click on the tile the server's Choose picked sent no CLICK or SLOT_CLICK: the optional step was tried, so it counts.
    && stepState(steps1, 'API engagement') === 'missed' && mark1 === '3/12' && /^✓ 3 seen pass ≠ 4 differ ! 1 tried, DY saw nothing 4 to go$/.test(outcome1),
    `QA: the steps this journey covered (${steps1.map((x) => x.join('=')).join(', ')} | ${mark1} | ${outcome1})`);
  const identityStep = flat1(await qaStep('Identity').innerText());
  const identityChips = await qaStep('Identity').locator('.qa-step-chips .chip').allInnerTexts();
  check(identityStep.includes('Secure') && identityStep.includes('clear this site’s cookies before Home') && identityChips.some((c) => /^Fix \d+$/.test(c.trim())),
    `QA: Identity names what differs, its fix, and that the journey began with DY's cookies set (${identityChips.join(', ')} | ${identityStep.slice(0, 240)})`);
  // Show on <Page>: a step opens its page on the load and the row it was judged on, with a way back and its fix.
  await tap(qaStep('Identity').getByRole('button', { name: /Show on Identity/ }));
  await wait(600);
  const showBar = flat1(await panel.locator('.show-bar').innerText().catch(() => ''));
  const shownPage = flat1(await panel.locator('.page-header h1').first().innerText().catch(() => ''));
  const focusRows = await panel.locator('.show-focus').evaluateAll((els) => els.map((el) => el.getAttribute('data-report-label') ?? el.className));
  await shots('qa-show-on-page');
  await tap(panel.locator('.show-bar .chip--fix'));
  await wait(400);
  const fixFromBar = flat1(await panel.locator('.fix-row--open .fix-row-title').innerText().catch(() => ''));
  check(/^← Go-live QA ≠ Identity step · Differs Fix \d+$/.test(showBar) && shownPage === 'Identity' && focusRows.length === 1 && fixFromBar.length > 0 && (await panel.locator('.show-bar').count()) === 0,
    `QA: Show on Identity opens the page under a bar naming the step, and its Fix chip opens the fix (${showBar} | marked: ${focusRows.join(', ')} | ${fixFromBar})`);
  await tap(panel.getByRole('tab', { name: /^Steps/ }));
  await wait(200);
  // The Product step lays its Add to Cart out as the Events page does, and opens Events on that event.
  if (!(await qaStep('Product').locator('.qa-step-chevron--open').count())) await tap(qaStep('Product').locator('.qa-step-head'));
  await wait(200);
  const evidence = flat1(await qaStep('Product').locator('.qa-evidence').innerText().catch(() => ''));
  await tap(qaStep('Product').getByRole('button', { name: /Show on Events/ }));
  await wait(700);
  const evFocus = await panel.locator('li[data-show].show-focus').count();
  const evBar = flat1(await panel.locator('.show-bar').innerText().catch(() => ''));
  await tap(panel.locator('.show-back'));
  await wait(400);
  const backOpen = await qaStep('Product').locator('.qa-step-chevron--open').count();
  check(/^Evidence, as the Events page shows it .* Property Sent Rule .*productId/i.test(evidence) && evFocus === 1 && /^← Go-live QA ≠ Product step · Differs Fix \d+$/.test(evBar) && backOpen === 1 && (await panel.locator('.show-bar').count()) === 0,
    `QA: the Product step shows its event as Events does, opens it there, and Back returns to the step (${evidence.slice(0, 200)} | ${evBar} | ${evFocus} marked)`);
  // The Login step keeps the site's test login in view (panel only), and fills it into the sign-in form on the page.
  const loginStep = qaStep('Login or signup');
  const loginForm = (await loginStep.locator('.qa-login').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(/^test login for localhost/i.test(loginForm), `QA Login: asks for the site's test login once (${loginForm.slice(0, 120)})`);
  await loginStep.getByLabel('Test user or email').fill('qa-tester@example.com');
  await loginStep.getByLabel('Test password').fill('Smoke-Pass-77');
  await tap(loginStep.getByRole('button', { name: 'Save test login' }));
  await wait(300);
  await tap(loginStep.getByRole('button', { name: 'Fill the sign-in form' }));
  await wait(300);
  const noForm = (await loginStep.locator('.qa-login-said').innerText().catch(() => '')).trim();
  // A sign-in form on the page: Fill types the login, and the site's own button is left to the TAM.
  await shop.evaluate(() => {
    const f = document.createElement('form');
    f.id = 'smoke-login';
    f.innerHTML = '<input type="email" name="email"><input type="password" name="password"><button type="submit">Sign in</button>';
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      window.smokeSent = true;
    });
    document.body.prepend(f);
  });
  await tap(loginStep.getByRole('button', { name: 'Fill the sign-in form' }));
  await wait(400);
  const typed = await shop.evaluate(() => [document.querySelector('#smoke-login [name=email]').value, document.querySelector('#smoke-login [name=password]').value, !!window.smokeSent]);
  const filled = (await loginStep.locator('.qa-login-said').innerText().catch(() => '')).trim();
  check(noForm.startsWith('No sign-in form showing on this page') && typed[0] === 'qa-tester@example.com' && typed[1] === 'Smoke-Pass-77' && !typed[2] && filled === 'Filled. Now click the site\u2019s own sign-in button.',
    `QA Login: Fill types the test login into the page's form and leaves the sending to you (${noForm} | ${typed.join(', ')} | ${filled})`);
  await shots('qa-login');
  // Spot something wrong, live, with the test login on screen: the pack never carries it. The
  // whole flow is in test/smoke/report.mjs; this checks what only a live panel has.
  await tap(loginStep.getByRole('button', { name: 'Show' }));
  check((await loginStep.innerText()).includes('Smoke-Pass-77'), 'QA Login: Show puts the password on screen');
  await tap(panel.locator('nav.rail .rail-wrong'));
  await panel.locator('.pick-bar').waitFor({ timeout: 15000 });
  await tap(loginStep.locator('.qa-step-head'));
  await panel.locator('section.report[aria-label="Spot something wrong"]').waitFor({ timeout: 5000 });
  const liveForm = (await panel.locator('section.report').innerText()).replace(/\s+/g, ' ');
  const siteTick = panel.locator('section.report label', { hasText: 'Picture of the site’s page' }).locator('input');
  const qaTick = panel.locator('section.report label', { hasText: 'Go-live QA run' }).locator('input');
  check(liveForm.includes('Login or signup') && (await qaTick.count()) === 1 && (await qaTick.isChecked()) && (await siteTick.count()) === 1 && !(await siteTick.isChecked()),
    `Wrong? live: the QA step picked, the QA run in the pack, the site picture offered but off (${liveForm.slice(0, 80)})`);
  await panel.locator('section.report textarea').fill('Smoke: the login step should pass');
  await tap(panel.locator('section.report label', { hasText: 'Picture of the site’s page' }));
  check(await siteTick.isChecked(), 'Wrong? live: the site picture ticks on');
  const liveDownload = panel.waitForEvent('download');
  await tap(panel.getByRole('button', { name: 'Download pack' }));
  const livePack = join(out, 'report-live.zip');
  await (await liveDownload).saveAs(livePack);
  await panel.locator('section.report[aria-label="Pack saved"]').waitFor({ timeout: 10000 });
  const liveDone = (await panel.locator('section.report').innerText()).replace(/\s+/g, ' ');
  const zipText = (code) => execFileSync('python3', ['-I', '-c', `import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1])\n${code}`, livePack]).toString();
  const liveNames = JSON.parse(zipText('print(json.dumps(z.namelist()))'));
  const leaks = JSON.parse(zipText('print(json.dumps([n for n in z.namelist() if any(w in z.read(n) for w in (b"Smoke-Pass-77", b"qa-tester@example.com"))]))'));
  const liveChecks = JSON.parse(zipText('sys.stdout.write(z.read("checks.json").decode())'));
  const siteSaved = liveNames.includes('site.png');
  check(siteSaved || liveDone.includes('Chrome didn’t allow a picture of the site’s page'), `Wrong? live: the site picture saved, or the done card says Chrome refused it (${liveNames.join(', ')})`);
  check(leaks.length === 0, `Wrong? live: the test login is in none of the pack’s files${leaks.length ? ` (found in ${leaks.join(', ')})` : ''}`);
  check(liveChecks.where.source.kind === 'tab' && liveChecks.where.panelPage === 'qa' && liveChecks.target.kind === 'step' && liveChecks.qa?.steps?.length > 0 && liveChecks.where.url?.startsWith('http://localhost'),
    `Wrong? live: from the tab, on QA, with the QA run (${liveChecks.target.id}, ${liveChecks.qa?.steps?.length} steps)`);
  await tap(panel.getByRole('button', { name: 'Back to Go-live QA' }));
  await wait(200);
  check((await loginStep.innerText()).includes('Smoke-Pass-77') && (await panel.locator('section.report').count()) === 0, 'Wrong? live: back on QA as it was');
  await tap(loginStep.getByRole('button', { name: 'Hide' }));
  await shop.evaluate(() => document.querySelector('#smoke-login')?.remove());
  await tap(loginStep.locator('.qa-step-head'));
  await tap(loginStep.getByRole('button', { name: 'Skip: doesn\u2019t apply to this site' }));
  await wait(300);
  const steps2 = await qaSteps();
  const engagementStep = flat1(await qaStep('API engagement').locator('.qa-step-text').innerText().catch(() => ''));
  check(/^No CLICK or SLOT_CLICK left the browser within 10 s of your click on .+ check DY’s API logs for this visitor’s dyid, then mark it on the API page\.$/.test(engagementStep), `QA: the optional engagement step says what to check (${engagementStep})`);
  const outcome2 = flat1(await panel.locator('.qa-outcome').innerText().catch(() => ''));
  check(stepState(steps2, 'Login or signup') === 'na' && (await qaMark()) === '3/11' && /3 to go$/.test(outcome2) && (await panel.locator('.page-header .capsule').count()) === 0,
    `QA: a skipped step leaves the count, and the outcome line stands in for "n of m" (${await qaMark()} | ${outcome2})`);
  // The click marked on the API page: found in DY's API logs ticks the step, not there makes it differ.
  const markClick = async (cls) => {
    await openPage('API');
    const card = panel.locator('.api-card[aria-label="Your click on content Choose picked"]').first();
    // The click was on an earlier page: open it from the list.
    if (!(await card.count())) {
      await tap(panel.locator('.api-line', { hasText: 'not reported' }).first());
      await wait(150);
    }
    if (cls) await card.locator(cls).click();
    else await card.locator('.api-undo').click();
    await wait(150);
    await openPage('QA');
    await tap(panel.getByRole('tab', { name: /^Steps/ }));
    await wait(150);
    return [stepState(await qaSteps(), 'API engagement'), flat1(await qaStep('API engagement').locator('.qa-step-text').innerText().catch(() => '')), await qaMark()];
  };
  const [foundState, foundText, foundMark] = await markClick('.api-mark-found');
  check(foundState === 'ok' && /^(Your click on .+ reached DY from outside the browser: you found it|1 of 2 clicks was followed by SLOT_CLICK naming it; you found the other one) in DY’s API logs\.$/.test(foundText) && foundMark === '4/11', `QA: a click found in DY's API logs ticks the engagement step (${foundState}, ${foundMark}: ${foundText})`);
  await markClick(null);
  const [goneState, goneText] = await markClick('.api-mark-missing');
  check(goneState === 'differs' && goneText.includes('as not in DY’s API logs: DY never heard about it'), `QA: a click not in DY's API logs makes the step differ (${goneState}: ${goneText})`);
  // A click not in DY's API logs is a fix of its own: the step names it, and it opens to the developer's ticket.
  const clickChip = qaStep('API engagement').locator('.qa-step-chips .chip--fix').first();
  const clickChipText = flat1(await clickChip.innerText().catch(() => ''));
  await tap(clickChip);
  await wait(400);
  await tap(panel.locator('.fix-row--open .fix-open').getByRole('tab', { name: 'Developer ticket' }));
  await wait(200);
  const clickPaper = flat1(await panel.locator('.fix-row--open .paper--ticket').innerText().catch(() => ''));
  await tap(panel.locator('.fix-row--open .fix-open').getByRole('button', { name: 'Copy ticket' }));
  await wait(300);
  const clickTicket = await lastCopied();
  check(/^Fix \d+$/.test(clickChipText) && clickTicket.startsWith('## [DY] Report clicks on API campaigns with SLOT_CLICK or CLICK\n') && clickTicket.includes('/v2/collect/user/engagement')
    && / · From the API engagement step · /.test(clickTicket) && clickPaper.includes('Report clicks on API campaigns'),
    `QA: a click not in DY's API logs is a fix, opened from its step (${clickChipText} | ${clickTicket.split('\n').slice(0, 3).join(' ⏎ ')})`);
  const [backState, , backMark] = await markClick(null);
  check(backState === 'missed' && backMark === '3/11', `QA: Undo on the API page puts the step back (${backState}, ${backMark})`);
  await shots('qa');
  // QA's Fixes while testing: the API clicks with no engagement to check in DY's logs come first.
  await tap(panel.getByRole('tab', { name: /^Fixes/ }));
  await wait(300);
  const checkCard = flat1(await panel.locator('.fix-check').innerText().catch(() => ''));
  check(checkCard.startsWith('Before you share: check the API clicks') && (await panel.locator('.fix-check').getByRole('button', { name: 'Open the API page' }).count()) === 1,
    `QA Fixes: the API clicks to check in DY's logs come first (${checkCard.slice(0, 160)})`);
  await shots('qa-fixes-ask');
  await tap(panel.getByRole('tab', { name: /^Steps/ }));
  await wait(200);
  // A finding's own ticket, from the Identity step.
  await tap(qaStep('Identity').locator('.check', { hasText: 'Secure' }).getByRole('button', { name: /^Copy as ticket/ }));
  await wait(200);
  const ticket = await lastCopied();
  check(/^## \[DY\] Add Secure to _dyid_server[^\n]*\n/.test(ticket) && / · From the Identity step · /.test(ticket) && /\*\*Done when\*\*/.test(ticket) && !ticket.includes('## Question') && !/Closes [a-z]+\.[a-z-]+/.test(ticket),
    `Copy as ticket: the finding's own fix, named by its step with no check ID (${ticket.split('\n').slice(0, 3).join(' ⏎ ')})`);
  // Share on Home keeps its menu.
  const share = async (item) => {
    await tap(panel.locator('main .share-btn').first());
    await tap(panel.locator('.share-menu').getByRole('menuitem', { name: item }));
    await wait(300);
  };

  // A page whose Content Security Policy leaves out DY's API host: its Choose is blocked.
  await shop.click('#gloves');
  await shop.waitForURL('**/product/gloves');
  await wait(2500);
  await openPage('Errors');
  const errChecks2 = await panel.locator('.checks .check').evaluateAll((els) => els.map((el) => [el.querySelector('.check-label')?.textContent, el.className.replace('check check--', ''), el.querySelector('.check-detail')?.textContent]));
  const failedCheck = errChecks2.find(([l]) => l === 'Every DY request went through');
  check(failedCheck?.[1] === 'differs' && /^Choose: blocked by the page\u2019s Content Security Policy: connect-src doesn\u2019t allow direct\.dy-api\.com\.$/.test(failedCheck?.[2] ?? ''), `Errors: the blocked Choose (${failedCheck?.join(' / ')})`);
  // Chrome tells no extension what a policy blocked when the request passed through the watcher's code: the policy is read instead.
  const cspCheck = errChecks2.find(([l]) => l === 'The page\u2019s Content Security Policy allows what DY needs');
  check(cspCheck?.[1] === 'differs' && cspCheck?.[2] === 'connect-src doesn\u2019t allow direct.dy-api.com or direct-collect.dy-api.com.' && errChecks2.find(([l]) => l === 'No errors from DY\u2019s code')?.[1] === 'ok',
    `Errors: the page's policy against DY's list, and the failed fetch's rejection not counted again (${errChecks2.map((c) => c.slice(0, 2).join('=')).join(', ')} | ${cspCheck?.[2]})`);
  const blocked = (await panel.locator('section[aria-label="Failed or blocked requests"] .err').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(blocked.startsWith('CSP') && blocked.includes('https://direct.dy-api.com/v2/serve/user/choose'), `Errors: the blocked request, with its URL (${blocked.slice(0, 200)})`);
  await tap(panel.locator('section[aria-label="Failed or blocked requests"] .copy-btn').first());
  await wait(200);
  const blockedNote = await lastCopied();
  check(blockedNote.includes('What DY expects: Check the request\u2019s status and the Content Security Policy.') && /\nEvidence: Choose, .+, https:\/\/direct\.dy-api\.com\/v2\/serve\/user\/choose\n/.test(blockedNote) && /\nPage: http:\/\/localhost:\d+\/product\/gloves, loaded /.test(blockedNote),
    `Copy note for the blocked request (${blockedNote.replace(/\n/g, ' ⏎ ')})`);
  check((await panel.locator('.checks .check').count()) >= 3 && (await panel.locator('main').innerText()).includes('Earlier in this tab: 1 error from DY\u2019s code'), 'Errors: earlier errors in the tab are counted');
  await shots('errors-blocked');
  await openPage('Home');
  const broken = (await panel.locator('.answers .answer', { hasText: 'Is anything broken?' }).innerText()).replace(/\s+/g, ' ');
  check(broken.includes('1 DY request failed') && broken.includes('Choose: blocked by the page\u2019s Content Security Policy'), `Home: the blocked request is what's broken (${broken})`);
  // Share on Home: everything in the tab, so the blocked Choose's policy is a fix too.
  await share(/^Copy fixes as tickets/);
  const homeTickets = await lastCopied();
  const homeTitles = homeTickets.split('\n').filter((x) => x.startsWith('## '));
  check(homeTickets.startsWith('# DY implementation fixes: localhost\n') && homeTitles.some((x) => /^## \[DY\] Add Secure to _dyid_server/.test(x)) && homeTitles.some((x) => /Content Security Policy|policy/.test(x)),
    `Share on Home: the tab's fixes, the page's policy among them (${homeTitles.join(' | ')})`);
  await tap(panel.locator('main .share-btn').first());
  await shots('home-share');
  await panel.keyboard.press('Escape');

  // The dots and the toolbar count agree; ending the journey puts QA back as it was.
  const dots2 = await dots();
  const badge3 = await badge();
  check(badge3 === String(Object.values(dots2).reduce((a, b) => a + b, 0) || ''), `the toolbar count matches the dots (${badge3} for ${JSON.stringify(dots2)})`);
  await openPage('QA');
  await tap(panel.getByRole('tab', { name: /^Steps/ }));
  await wait(200);
  const liveSteps = await qaSteps();
  await tap(panel.getByRole('button', { name: 'End and review' }));
  await wait(800);
  // Ending keeps the run for the site: it stays on screen at the Review stage, on its fixes, and in the list of runs.
  const savedCard = flat1(await panel.locator('.qa-saved').innerText().catch(() => ''));
  const stageSaved = flat1(await panel.locator('.stage--now').innerText().catch(() => ''));
  check(savedCard.startsWith('Run saved') && (await panel.locator('.runs-item').count()) === 1 && (await panel.locator('nav.rail .rail-qa').count()) === 0
    && (await panel.getByRole('button', { name: 'Review and share' }).count()) === 1 && stageSaved === '2 Review' && (await panel.getByRole('tab', { name: /^Fixes/ }).getAttribute('aria-selected')) === 'true',
    `QA: End and review keeps the run and opens Review on its fixes (${stageSaved} | ${savedCard.slice(0, 120)})`);
  await shots('qa-saved');
  // A saved run keeps each step's detail: what was checked, and the event as its page showed it.
  await tap(panel.getByRole('tab', { name: /^Steps/ }));
  await wait(200);
  const savedSteps = await qaSteps();
  const savedIdentity = flat1(await qaStep('Identity').innerText().catch(() => ''));
  if (!(await qaStep('Product').locator('.qa-step-chevron--open').count())) await tap(qaStep('Product').locator('.qa-step-head'));
  await wait(200);
  const savedProduct = flat1(await qaStep('Product').locator('.qa-step-detail').innerText().catch(() => ''));
  const savedOutcome = flat1(await panel.locator('.qa-outcome').innerText().catch(() => ''));
  check(savedSteps.length === liveSteps.length && savedIdentity.includes('Secure') && (await qaStep('Identity').locator('.check').count()) > 0 && /Property Sent Rule .*productId/i.test(savedProduct)
    && (await qaStep('Identity').getByRole('button', { name: /Show on Identity/ }).count()) === 1 && /not tested$/.test(savedOutcome) && !/to go/.test(savedOutcome),
    `QA: a saved run keeps each step's detail, and what it never reached reads Not tested (${savedSteps.length} steps | ${savedOutcome} | Product: ${savedProduct.slice(0, 160)})`);
  await shots('qa-saved-steps');
  // The Fixes tab: what Share sends. Until a priority is set, fixes where DY received nothing come first and each reads as Medium.
  await tap(panel.getByRole('tab', { name: /^Fixes/ }));
  await wait(200);
  const openRow = () => panel.locator('.fix-rows .fix-row:not(.fix-row--out):not(.fix-row--done)');
  const fixTitles = await openRow().locator('.fix-row-title').allInnerTexts();
  const fixMeta = await openRow().locator('.fix-row-meta').allInnerTexts();
  const unsetWord = await openRow().first().locator('.prio-select').evaluate((el) => el.selectedOptions[0]?.textContent).catch(() => '');
  const sum0 = flat1(await panel.locator('.fixes-sum').innerText().catch(() => ''));
  check(fixTitles.length >= 3 && /doesn’t reach DY$/.test(fixTitles[0].trim()) && /requests to DY fail$/.test(fixTitles[1].trim()) && !fixTitles.slice(2).some((t) => /reach DY|to DY fail/.test(t)) && unsetWord === 'Medium (not set)'
    && sum0.startsWith(`Share sends ${fixTitles.length} fixes`) && sum0.includes('No priorities set yet: fixes where DY received nothing come first'),
    `QA Fixes: what Share sends, nothing-received first, unset reads as Medium (${fixTitles.join(' | ')} | ${fixMeta[0]} | ${unsetWord} | ${sum0})`);
  // A fix opens to what will be sent: what the customer reads, and the developer's ticket.
  await tap(openRow().first().locator('.fix-row-toggle'));
  await wait(200);
  const customerReads = flat1(await panel.locator('.fix-open .paper').innerText().catch(() => ''));
  await tap(panel.locator('.fix-open').getByRole('tab', { name: 'Developer ticket' }));
  await wait(150);
  const devTicket = flat1(await panel.locator('.fix-open .paper--ticket').innerText().catch(() => ''));
  await tap(panel.locator('.fix-open').getByRole('button', { name: 'Copy ticket' }));
  await wait(300);
  const oneTicket = await lastCopied();
  const oneRich = await panel.evaluate(() => window.copiedHtml ?? '');
  check(customerReads.startsWith(`1. ${fixTitles[0].trim()}`) && customerReads.includes('Done when') && devTicket.includes('[DY] ') && /Done when/i.test(devTicket) && /What we tested/i.test(devTicket)
    && oneTicket.startsWith('## [DY] ') && /\nFix 1 of \d+ · /.test(oneTicket) && oneRich.includes('[DY] ') && !oneRich.includes('<style'),
    `QA Fixes: a fix opens to what the customer reads and to the developer's ticket, copied as formatted text (${customerReads.slice(0, 140)} | ${oneTicket.split('\n').slice(0, 3).join(' ⏎ ')})`);
  await shots('qa-fix-open');
  // A fix names its step and the step names its fix: each opens the other.
  const chipText = flat1(await openRow().first().locator('.chip--step').first().innerText().catch(() => ''));
  const chipStep = chipText.replace(/ step.*$/, '');
  await tap(openRow().first().locator('.chip--step').first());
  await wait(300);
  const chipOpened = await qaStep(chipStep).locator('.qa-step-chevron--open').count().catch(() => 0);
  const backChip = flat1(await qaStep(chipStep).locator('.qa-step-chips .chip--fix').first().innerText().catch(() => ''));
  await tap(qaStep(chipStep).locator('.qa-step-chips .chip--fix').first());
  await wait(300);
  check(chipText.length > 0 && chipOpened === 1 && backChip === 'Fix 1' && flat1(await panel.locator('.fix-row--open .fix-row-title').innerText().catch(() => '')) === fixTitles[0].trim(),
    `QA: a fix names its step and the step names its fix, each opening the other (${chipText} | ${backChip})`);
  // One priority control, and Leave out in the row's menu: both change what's shared.
  await tap(openRow().first().locator('.more-btn'));
  await tap(openRow().first().getByRole('menuitem', { name: 'Leave out' }));
  await wait(400);
  await openRow().first().locator('.prio-select').selectOption('high').catch(() => undefined);
  await wait(400);
  const firstOpen = (await openRow().first().locator('.fix-row-title').innerText().catch(() => '')).trim();
  const pressed = await openRow().first().locator('.prio-select').inputValue().catch(() => '');
  const sum1 = flat1(await panel.locator('.fixes-sum').innerText().catch(() => ''));
  check((await panel.locator('.fix-row--out').count()) === 1 && firstOpen === fixTitles[1].trim() && pressed === 'high' && /1 High/.test(sum1) && /1 left out/.test(sum1) && (await panel.locator('.fix-rows .prio').count()) === 0,
    `QA Fixes: a priority and a fix left out (${fixTitles.join(' | ')} → first ${firstOpen}, ${pressed} | ${sum1})`);
  // Review and share: who it is for, what to settle before sending, and a preview of what they get.
  const openSheet = async () => {
    await tap(panel.getByRole('button', { name: 'Review and share' }));
    await panel.locator('.sheet').waitFor({ timeout: 5000 }).catch(() => undefined);
    await wait(200);
  };
  const sendIt = async () => {
    await tap(panel.locator('.sheet-actions .btn--primary'));
    await wait(300);
    return lastCopied();
  };
  await openSheet();
  const sheetHead = flat1(await panel.locator('.page-header h1').innerText().catch(() => ''));
  const audiences = await panel.locator('.aud-card').evaluateAll((els) => els.map((el) => `${el.querySelector('.aud-title')?.textContent}${el.getAttribute('aria-checked') === 'true' ? '*' : ''}`));
  const before = await panel.locator('.send-row').evaluateAll((els) => els.map((el) => `${el.className.replace('send-row send-row--', '')}: ${el.querySelector('.send-title')?.textContent}`));
  const previewDev = flat1(await panel.locator('.sheet .paper').innerText().catch(() => ''));
  check(sheetHead === 'Review and share' && flat1(await panel.locator('.stage--now').innerText().catch(() => '')) === '3 Share' && audiences.join(' | ') === 'Business contact | Developers* | AI assistant | DY’s QA team'
    && before.some((b) => /question/i.test(b)) && before.some((b) => /not tested/i.test(b)) && /What we tested/i.test(previewDev) && /\d tickets/i.test(previewDev) && /Not tested: Home/.test(previewDev),
    `Review and share: who it is for, what to settle first, and a preview (${audiences.join(' | ')} || ${before.join(' | ')} || ${previewDev.slice(0, 700)})`);
  const unasked = await sendIt();
  check(unasked.startsWith('# DY implementation fixes: localhost\n') && !unasked.includes('## Question'), 'Share: a question not asked yet stays out');
  await shots('qa-share');
  await tap(panel.locator('.icon-close'));
  await wait(200);
  check(flat1(await panel.locator('.stage--now').innerText().catch(() => '')) === '2 Review' && (await panel.locator('.sheet').count()) === 0, 'Review and share: its × goes back to Review');
  await tap(panel.getByRole('tab', { name: /^Fixes/ }));
  await wait(200);
  const question0 = flat1(await panel.locator('.fix-q').first().innerText().catch(() => ''));
  await tap(panel.locator('.fix-q').first().getByRole('button', { name: 'Ask them' }));
  await wait(300);
  check(question0.includes('Not asked yet. It goes to the customer only once you choose Ask them.') && (await panel.locator('.fix-q--on').count()) === 1, `QA Fixes: Ask them confirms the question (${question0.slice(0, 140)})`);
  await shots('qa-fixes');
  // For developers: one ticket per fix, in the order and with the priorities chosen, then the question.
  await openSheet();
  const tickets = await sendIt();
  const ticketsRich = await panel.evaluate(() => window.copiedHtml ?? '');
  const ticketTitles = tickets.split('\n').filter((x) => x.startsWith('## '));
  check(tickets.startsWith('# DY implementation fixes: localhost\n') && ticketTitles.filter((x) => x.startsWith('## [DY]')).length === fixTitles.length - 1 && /\nFix 1 of \d+ · Priority: High · /.test(tickets)
    && (fixTitles.length < 3 || / · Priority: Medium · /.test(tickets)) && / · From the [A-Z][A-Za-z ]+ step · /.test(tickets) && !/Closes [a-z]+\.[a-z-]+/.test(tickets) && tickets.includes('**What we tested.**')
    && /\*\*Done when\*\*/.test(tickets) && tickets.includes('\n## Question for your team\n') && tickets.includes(`Implementation Atomiser ${manifest.version}`) && ticketsRich.includes('<h2') && !ticketsRich.includes('<style'),
    `Share for developers: one ticket per fix as formatted text, High first, unset as Medium, the left-out fix gone, then the question (${ticketTitles.join(' | ')})`);
  await tap(panel.locator('.sheet').getByRole('button', { name: 'Copy as Markdown instead' }));
  await wait(300);
  check((await lastCopied()) === tickets, 'Share for developers: the same tickets as Markdown');
  // For the business contact: the email and the report.
  await tap(panel.getByRole('radio', { name: /^Business contact/ }));
  await wait(200);
  const emailPlain = await sendIt();
  const emailRich = await panel.evaluate(() => window.copiedHtml ?? '');
  check(emailPlain.startsWith('Dynamic Yield implementation review: localhost\n') && emailPlain.includes('\nWHAT TO FIX\n') && emailPlain.includes('\nQUESTION FOR YOUR TEAM\n') && /\nWHAT WE TESTED\n/.test(emailPlain)
    && emailRich.includes('Dynamic Yield implementation review: localhost') && !emailRich.includes('<style'),
    `Share for the business contact: Copy for email puts the review on the clipboard as rich and plain text (${emailPlain.split('\n').slice(0, 4).join(' ⏎ ')})`);
  const [download] = await Promise.all([panel.waitForEvent('download', { timeout: 5000 }).catch(() => null), panel.locator('.sheet-actions').getByRole('button', { name: 'Download report' }).click()]);
  const reportPath = download ? await download.path().catch(() => null) : null;
  const report = reportPath ? readFileSync(reportPath, 'utf8') : '';
  check(/^dy-review-localhost-\d{4}-\d\d-\d\d\.html$/.test(download?.suggestedFilename() ?? '') && /^<!doctype html>/i.test(report) && report.includes('Details for your developers') && /What we tested/i.test(report),
    `Share: Download report saves one HTML file (${download?.suggestedFilename() ?? 'no download'}, ${report.length} bytes)`);
  const status = (await panel.locator('.share-status').innerText().catch(() => '')).trim();
  check(status.startsWith('Saved dy-review-localhost-'), `Share: says what it did (${status})`);
  await panel.locator('.sheet').getByRole('button', { name: /Add a note/ }).click().catch(() => undefined);
  await panel.locator('.sheet-note textarea').fill('Here is what we found on the go-live check.').catch(() => undefined);
  await shots('qa-share-business');
  // For an AI assistant: the brief with its JSON.
  await tap(panel.getByRole('radio', { name: /^AI assistant/ }));
  await wait(200);
  const brief = await sendIt();
  check(brief.startsWith('# Dynamic Yield fixes for localhost\n') && brief.includes('\n## DY rules that apply to every task\n') && brief.includes('```json\n') && brief.includes('implementation-atomiser-fixes/0.2'),
    `Share for an AI assistant: the brief with its JSON (${brief.split('\n')[2]?.slice(0, 160)})`);
  // For DY's QA team: the implementation validation ticket, filled from the run.
  await tap(panel.getByRole('radio', { name: /QA team/ }));
  await wait(200);
  const vticket = await sendIt();
  const tline = (name) => (vticket.split('\n').find((l) => l.startsWith(`* ${name}: `)) ?? '').slice(2);
  check(vticket.startsWith('* Type of Validation: ') && vticket.split('\n').length === 18 && tline('Full Account Name') === 'Full Account Name: [Add yourself]' && tline('Section Number').startsWith('Section Number: 8765432 + https://adm.dynamicyield.')
    && /^Additional Events: Add to Cart \(/.test(tline('Additional Events')) && tline('Username/Password') === 'Username/Password: qa-tester@example.com / Smoke-Pass-77'
    && /^Other Notes: Go-live QA with Implementation Atomiser [\d.]+ on /.test(tline('Other Notes')) && /fixes for the customer \(\d+\): 1\. .+ \[High\]/.test(tline('Other Notes')) && /^ITP Solution: .*Identity step: Differs/.test(tline('ITP Solution'))
    && tline('Active Cookie Consent').startsWith('Active Cookie Consent: Yes (DYO.sectionFeatures.ACTIVE_CONSENT is enabled; '),
    `Share for DY's QA team: the validation ticket agrees with the steps, lists the fixes, and adds the saved test login (${vticket.split('\n').slice(0, 18).join(' ⏎ ').slice(0, 1400)})`);
  await shots('qa-share-ticket');
  await tap(panel.locator('.sheet').getByRole('button', { name: 'Copy the checklist as plain text' }));
  await wait(300);
  const checklist = await lastCopied();
  check(/^Go-live QA on localhost: \d+ seen pass · /.test(checklist) && /\n. Product: /.test(checklist) && /\n. Identity: /.test(checklist) && /\n. Login or signup: Skipped/.test(checklist),
    `QA: the checklist copies every step (${checklist.replace(/\n/g, ' ⏎ ').slice(0, 400)})`);
  check(!checklist.includes('Smoke-Pass-77') && !checklist.includes('qa-tester@example.com') && !tickets.includes('Smoke-Pass-77') && !emailPlain.includes('Smoke-Pass-77') && !brief.includes('Smoke-Pass-77') && !report.includes('Smoke-Pass-77'),
    'QA: the test login goes into the validation ticket and nothing else');
  await tap(panel.locator('.icon-close'));
  await wait(200);
  // The next run is compared with this one as you browse. Its page address has a long query string, which wraps.
  await tap(panel.getByRole('tab', { name: /^Steps/ }));
  await tap(panel.getByRole('button', { name: 'Start the next run by hand' }));
  await shop.goto(`http://localhost:${port}/product/gloves?utm_source=newsletter&utm_campaign=${'winter-sale-'.repeat(14)}end&ref=${'a1b2c3d4'.repeat(14)}`);
  await wait(3500);
  const cmp = (await panel.locator('.cmp').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(/Since the last run .*\d+ Fixed \d+ Still there \d+ Not re-tested \d+ New/.test(cmp) && (await panel.locator('nav.rail .rail-qa').count()) === 1, `QA: the next run against the last (${cmp})`);
  await panel.locator('.qa-steps .qa-step').evaluateAll((els) => els.forEach((el) => { if (!el.querySelector('.qa-step-chevron--open')) el.querySelector('.qa-step-head')?.click(); }));
  await wait(200);
  const longWhere = await panel.locator('.qa-step-where').allInnerTexts();
  check(longWhere.some((t) => t.includes('utm_source=newsletter') && t.includes('a1b2c3d4a1b2c3d4')), `QA: a step names its page with the whole query string (${longWhere.length} steps name a page)`);
  await shots('qa-long-query');
  await tap(panel.getByRole('tab', { name: /^Fixes/ }));
  await wait(300);
  const groupsNow = await panel.locator('.fix-group-title').allInnerTexts();
  check(groupsNow.some((g) => /^(Still there|Not re-tested yet) \(\d+\)$/i.test(g)) && groupsNow.some((g) => /^Left out \(1\)$/i.test(g)), `QA Fixes on the next run: grouped against the last run (${groupsNow.join(' | ')})`);
  await shots('qa-retest');
  await tap(panel.getByRole('tab', { name: /^Steps/ }));
  await tap(panel.getByRole('button', { name: 'End and review' }));
  await wait(600);
  check((await panel.locator('.runs-item').count()) === 2 && (await panel.locator('.qa-saved').innerText().catch(() => '')).startsWith('Run saved'), 'QA: the second run is kept too, newest first');
  // A run whose tab closed before End: the visit store (0.7.1) keeps its QA state and log, and the
  // panel turns it into a saved run. Here a closed visit is written as the background would.
  const pendingSince = await sw.evaluate(async ([tab, log]) => {
    const all = await chrome.storage.local.get(null);
    const runsKey = Object.keys(all).find((k) => k.startsWith('qaRuns:'));
    const site = runsKey.slice('qaRuns:'.length);
    const since = all[runsKey][0].since + 1;
    const id = `${tab + 1000}-${since}`;
    const meta = { id, site, tabId: tab + 1000, incognito: false, since, until: since + 60_000, endedBy: 'tab-closed', pages: 1, dyRequests: 1, entries: log.length, version: 'smoke', qa: { since, skipped: [] }, start: '' };
    const index = all[`visits:${site}`] ?? { site, visits: [] };
    await chrome.storage.local.set({ [`visit:${id}`]: log, [`visits:${site}`]: { site, visits: [meta, ...index.visits] } });
    return since;
  }, [tabId, await readLog()]);
  await panel.locator('.runs-item').nth(2).waitFor({ timeout: 10000 }).catch(() => undefined);
  check((await panel.locator('.runs-item').count()) === 3, `QA: a run whose tab closed before End joins the saved runs (${await panel.locator('.runs-item').count()} runs)`);
  await panel.locator('.runs-item').first().click();
  await wait(300);
  const closedCard = (await panel.locator('.qa-saved').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(closedCard.startsWith('Run saved') && closedCard.includes('Its tab closed at') && pendingSince > 0, `QA: the kept run says its tab closed (${closedCard.slice(0, 160)})`);
  // Delete asks first on the run's row; deleted, a run doesn't come back from its closed tab's visit.
  await panel.locator('.runs-row').first().locator('.runs-delete').click();
  const asking = (await panel.locator('.runs-confirm').innerText().catch(() => '')).replace(/\s+/g, ' ');
  await panel.locator('.runs-confirm').getByRole('button', { name: 'Cancel' }).click();
  const afterCancel = await panel.locator('.runs-item').count();
  await shots('qa-runs');
  await panel.locator('.runs-row').first().locator('.runs-delete').click();
  await shots('qa-runs-delete');
  await panel.locator('.runs-confirm').getByRole('button', { name: 'Delete run' }).click();
  await wait(500);
  // The visit index changes as tabs come and go: the deleted run must stay deleted.
  await sw.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    const key = Object.keys(all).find((k) => k.startsWith('visits:'));
    await chrome.storage.local.set({ [key]: { ...all[key], touched: Date.now() } });
  });
  await wait(1500);
  const left = await panel.locator('.runs-item').count();
  check(asking.startsWith('Delete this run?') && afterCancel === 3 && left === 2 && (await panel.locator('.qa-saved').count()) === 1,
    `QA: a saved run is deleted only once confirmed, and stays deleted (${asking.slice(0, 60)} | ${afterCancel} then ${left} runs)`);

  // Open: a log saved from this tab replaces the live view until Close brings the tab back.


  const savedLog = join(out, 'saved-log.json');
  writeFileSync(savedLog, JSON.stringify({ tool: 'Implementation Atomiser', version: 'smoke', exportedAt: new Date().toISOString(), url: null, entries: await readLog() }));
  await panel.locator('input[type=file]').setInputFiles(savedLog);
  await panel.locator('.file-banner').waitFor({ timeout: 10000 });
  const fileRail = await panel.locator('nav.rail').innerText();
  check(/Log\s+Open\s+Wrong\?\s*$/.test(fileRail) && (await panel.locator('.logo-file').count()) === 1 && (await panel.locator('.live-dot').count()) === 0 && (await panel.locator('.file-pill').innerText()).trim() === 'Log',
    'Open: a saved log replaces the live view, marked Log');
  check((await panel.locator('.file-banner').innerText()).includes('saved-log.json'), 'Open: the banner names the file');
  await panel.locator('.file-banner').getByRole('button', { name: 'Close' }).click();
  await wait(300);
  check((await panel.locator('.live-dot').count()) === 1 && (await panel.locator('.file-banner').count()) === 0,
    'Close: back to the live view, with the live dot');

  // Purchase without a test order (0.7.24): say why on the Confirmation step, then fill it from a file a developer recorded.
  await openPage('QA');
  await tap(panel.getByRole('tab', { name: /^Steps/ }));
  await tap(panel.getByRole('button', { name: 'Start the next run by hand' }));
  await wait(800);
  if (!(await qaStep('Confirmation').locator('.qa-step-chevron--open').count())) await tap(qaStep('Confirmation').locator('.qa-step-head'));
  await wait(200);
  const reasonChips = await qaStep('Confirmation').locator('.chip--reason').allInnerTexts();
  await tap(qaStep('Confirmation').locator('.chip--reason', { hasText: 'No test card' }));
  await wait(300);
  const reasoned = flat1(await qaStep('Confirmation').locator('.qa-step-head').innerText().catch(() => ''));
  const outcomeReason = flat1(await panel.locator('.qa-outcome').innerText().catch(() => ''));
  check(reasonChips.join(' | ') === 'No test card | Live site only | Customer will send a HAR' && /Not tested/.test(reasoned) && /no test card/i.test(reasoned) && /1 not tested/.test(outcomeReason),
    `QA: a Confirmation that can't be tested says why (${reasonChips.join(' | ')} | ${reasoned} | ${outcomeReason})`);
  await qaStep('Confirmation').locator('input[type=file]').setInputFiles(savedLog).catch((e) => check(false, `attach: ${String(e).slice(0, 200)}`));
  await wait(1500);
  const attached = flat1(await qaStep('Confirmation').innerText().catch(() => ''));
  const attachedState = stepState(await qaSteps(), 'Confirmation');
  check((attachedState === 'ok' || attachedState === 'differs') && attached.includes('Filled from saved-log.json') && !/Not tested/.test(attached),
    `QA: a developer's file fills the Confirmation step (${attachedState} | ${attached.slice(0, 240)})`);
  await shots('qa-attached');
  await tap(panel.getByRole('button', { name: 'End and review' }));
  await wait(800);
  await tap(panel.getByRole('tab', { name: /^Steps/ }));
  await wait(200);
  const attachedHead = flat1(await qaStep('Confirmation').locator('.qa-step-head').innerText().catch(() => ''));
  if (!(await qaStep('Confirmation').locator('.qa-step-chevron--open').count())) await tap(qaStep('Confirmation').locator('.qa-step-head'));
  await wait(200);
  const attachedSaved = flat1(await qaStep('Confirmation').innerText().catch(() => ''));
  check(attachedHead.includes('From a file') && attachedSaved.includes('Filled from saved-log.json'), `QA: the saved run keeps the step and the file it came from (${attachedSaved.slice(0, 160)})`);

  writeFileSync(join(out, 'log.json'), JSON.stringify(log, null, 2));
  if (process.env.SMOKE_HAR) writeFileSync(`${process.env.SMOKE_HAR}.live.json`, JSON.stringify({ shop: `http://localhost:${port}`, log: await readLog() }));
  // The scrollbar keeps its room while the page fits, so content growing past the window doesn't
  // narrow the page (Oscar saw the panel jump sideways when something opened).
  await openPage('Home');
  const widthAt = async (height) => {
    await panel.setViewportSize({ width: 440, height });
    await wait(200);
    return panel.evaluate(() => ({ main: document.querySelector('main').getBoundingClientRect().width, scrolls: document.documentElement.scrollHeight > innerHeight }));
  };
  const tall = await widthAt(4000);
  const short = await widthAt(400);
  check(!tall.scrolls && short.scrolls && tall.main === short.main, `the page keeps its width when it starts to scroll (${tall.main}px fitting, ${short.main}px scrolling)`);
  check((await panel.locator('.dash-head .facts .dsi-fact').count()) === 4, 'Home keeps all four facts in place, with a dash until each is known');
  await panel.setViewportSize({ width: 440, height: 1100 });
  check(errors.length === 0, `no errors in the panel${errors.length ? `: ${errors.join('; ')}` : ''}`);
} finally {
  // Leave every page while DY's hosts are still answered here, so beacons sent on the way out
  // (like the shop's 'Leaving' one) never go further.
  for (const pg of context.pages()) await pg.goto('about:blank').catch(() => undefined);
  await wait(500);
  await context.close();
  server.close();
  rmSync(ext, { recursive: true, force: true });
}

console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll smoke checks passed');
process.exit(failures.length ? 1 : 0);
