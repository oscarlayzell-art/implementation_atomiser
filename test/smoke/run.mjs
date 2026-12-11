// Smoke test: loads the built extension in Chrome for Testing, opens a stand-in shop on
// localhost, and checks the log and the panel. DY's hosts are answered here, so nothing is sent
// to DY. Usage: npm run build && npm run smoke
// Needs Playwright and a Chrome that still accepts --load-extension (Chrome for Testing does).
// PLAYWRIGHT_DIR: folder holding the playwright package (default: global npm folder).
// CHROME_PATH: the Chrome binary (default /usr/bin/google-chrome).

import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { groupByPage } from '../../src/shared/log.ts';
import { decisionIdFor, slotIdFor } from '../fixtures.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(here, 'out');
const playwrightDir = process.env.PLAYWRIGHT_DIR ?? execSync('npm root -g').toString().trim();
const { chromium } = createRequire(join(playwrightDir, 'noop.js'))('playwright');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- A test build: the shop on localhost counts as allowed, as if the TAM had clicked Allow.
const ext = mkdtempSync(join(tmpdir(), 'atomiser-ext-'));
cpSync(join(root, 'dist'), ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('http://localhost/*', 'https://localhost/*');
writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));

// ---- The stand-in shop: a category page and two product pages. Its server sets _dyid_server
// and redirects /go/* to /product/*; each page sets the context, and consent to false until its
// consent tool (consent.js, at the end of the body) changes it in place, as some sites do; it sends
// a dpx beacon as it's left (as DY's script does). The category page has a JSON-LD breadcrumb, the
// product pages a breadcrumb nav, both for reference only. Add to cart keeps a cart in local
// storage and sends it with each Add to Cart; the stub below sends Sync Cart from it on each load.
const crumbsLd = `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: ['Home', 'Clothing', 'Socks'].map((name, i) => ({ '@type': 'ListItem', position: i + 1, name })) })}</script>`;
const shopPage = (title, ctx, body) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>${title}</title>
<link rel="preconnect" href="https://cdn.dynamicyield.com"><link rel="preconnect" href="https://st.dynamicyield.com"><link rel="preconnect" href="https://rcom.dynamicyield.com">
<script>window.DY = window.DY || {}; DY.recommendationContext = ${JSON.stringify(ctx)}; DY.userActiveConsent = { accepted: false };</script>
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
const productBody = (title, extra = '') => `<nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/category/socks">Socks</a></li><li>${title}</li></ol></nav>
<h1>${title}</h1><button id="atc" onclick="addToCart('SKU-123')">Add to cart</button>
<ul class="grid"><li><button class="add" onclick="addToCart('SKU-1')">Add</button></li><li><button class="add" onclick="addToCart('SKU-2')">Add</button></li></ul>
${extra}<a id="next" href="/product/hat">Next product</a>`;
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
    body: JSON.stringify({ user: { dyid: '-4242', dyid_server: '-4242' }, session: { dy: 'abc123' }, engagements: [{ type: 'SLOT_CLICK', slotId }] }) })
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
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': '_dyid_server=-4242; Max-Age=31536000; Path=/' });
  if (req.url.startsWith('/category/')) {
    return void res.end(shopPage('Socks', { type: 'CATEGORY', data: ['Clothing', 'Socks'] }, `${crumbsLd}<h1>Socks</h1><a id="to-socks" href="/go/socks">Merino socks</a>`));
  }
  const hat = req.url.includes('hat');
  if (req.url.includes('scarf')) return void res.end(shopPage('Wool scarf', { type: 'PRODUCT', data: ['SKU-888'] }, productBody('Wool scarf')));
  res.end(shopPage(hat ? 'Wool hat' : 'Merino socks', { type: 'PRODUCT', data: [hat ? 'SKU-777' : 'SKU-123'] }, productBody(hat ? 'Wool hat' : 'Merino socks', hat ? serverRecs : '')));
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

// What DY's script does, in miniature, once the visitor has consented: cookies (one rewritten 50 times, as DY does with
// _dy_soct), the DY object set again and again, a uia page view, impressions (/var and /batch), the
// site's Sync Cart by beacon, and DY's experiment selections in local storage. Then the site's own
// API code, script first: a Choose call whose JSON header makes the browser send a CORS preflight
// first, the cookies it returns written back, and an Engagement for a click on each campaign.
const staticJs = `
  for (let i = 0; i < 100; i++) window.DY = window.DY;
  const go = () => {
  if (!(window.DY && DY.userActiveConsent && DY.userActiveConsent.accepted)) return void setTimeout(go, 10);
  document.cookie = '_dyid=-4242; path=/; max-age=31536000';
  localStorage.setItem('_dyid', '-4242');
  document.cookie = '_dyjsession=abc123; path=/; max-age=1800';
  for (let i = 0; i < 50; i++) document.cookie = '_dy_soct=' + Date.now() + '.' + i + '; path=/; max-age=31536000';
  navigator.sendBeacon('https://async-px.dynamicyield.com/uia?cnst=1&sec=8765432', JSON.stringify({ url: location.href, ctx: DY.recommendationContext }));
  navigator.sendBeacon('https://async-px.dynamicyield.com/var?cnst=1', JSON.stringify({ t: 'ri', e: 1, ve: '101', va: '[11]' }));
  navigator.sendBeacon('https://async-px.dynamicyield.com/batch?cnst=1', JSON.stringify({ md: { rurl: location.href }, data: [{ type: 'imp', expId: 1, verId: '101', varIds: [11] }, { type: 'imp', expId: 2, verId: '102', varIds: [22] }] }));
  const now = Date.now();
  localStorage.setItem('_dyexps', '1|101::0:' + now + ':11111:22222:1:0:0.25:0.75|11:1011|1|22222:' + now + '##2|102::0:' + now + ':11111:22222:1:0:0.5:0.5|22:2022|1|22222:' + now);
  const cart = JSON.parse(localStorage.getItem('shop-cart') || '[]');
  const value = Math.round(cart.reduce((sum, x) => sum + x.itemPrice * x.quantity, 0) * 100) / 100;
  navigator.sendBeacon('https://async-px.dynamicyield.com/dpx?cnst=1', JSON.stringify({ name: 'Sync Cart', url: location.href, props: JSON.stringify({ dyType: 'sync-cart-v1', value, currency: 'GBP', cart }) }));
  const ids = { user: { dyid: '-4242', dyid_server: '-4242' }, session: { dy: 'abc123' } };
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
    { id: 1001, name: 'PDP Hero', type: 'DECISION', decisionId: 'dec-hero', groups: [], variations: [{ id: 2001, payload: { type: 'CUSTOM_JSON', data: { title: 'Hello' } }, analyticsMetadata: { campaignName: 'PDP Hero', variationName: 'Variation B' } }] },
    { id: 1002, name: 'PDP Recs', type: 'RECS_DECISION', decisionId: 'dec-recs', groups: [], variations: [{ id: 2002, payload: { type: 'RECS', data: { custom: {}, slots: [{ sku: 'SKU-1', slotId: 'slot-one', productData: {} }, { sku: 'SKU-2', slotId: 'slot-two', productData: {} }] } } }] },
    { id: 1003, name: 'Free delivery bar', type: 'NO_DECISION', groups: [], variations: [] },
  ],
  cookies: [{ name: '_dyid_server', value: '-4242', maxAge: 31536000 }, { name: '_dyjsession', value: 'abc123', maxAge: 1800 }],
};

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'atomiser-profile-')), {
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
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
  let preflights = 0;
  await context.route(/^https:\/\/[^/]*(dynamicyield\.com|dy-api\.com|dy-api\.eu)\//, (route) => {
    const req = route.request();
    const url = req.url();
    const cors = { 'access-control-allow-origin': '*' };
    if (req.method() === 'OPTIONS') {
      preflights++;
      return route.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' } });
    }
    if (url.endsWith('api_dynamic.js')) return route.fulfill({ contentType: 'application/javascript', body: 'window.DY = window.DY || {}; window.DYO = window.DYO || {};' });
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
  const panel = await context.newPage();
  const errors = [];
  panel.on('pageerror', (e) => errors.push(String(e)));
  await panel.setViewportSize({ width: 440, height: 1100 });
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  const windowId = await panel.evaluate(() => chrome.windows.getCurrent().then((w) => w.id));
  await sw.evaluate(async ([id, win]) => {
    if ((await chrome.tabs.get(id)).windowId !== win) await chrome.tabs.move(id, { windowId: win, index: -1 });
    await chrome.tabs.update(id, { active: true });
  }, [tabId, windowId]);
  await wait(1000);
  mkdirSync(out, { recursive: true });

  // Watching: the rail, with Setup first.
  const rail = await panel.locator('nav.rail').innerText().catch(() => '');
  check(/Setup[\s\S]*Context[\s\S]*Events[\s\S]*API[\s\S]*Experiences[\s\S]*Identity[\s\S]*Log/.test(rail) && (await panel.locator('.live-dot').count()) === 1, 'rail shows Setup, Context, Events, API, Experiences, Identity and Log, with the live dot');
  let text = await panel.locator('main').innerText();
  check(text.includes('Installed') && text.includes('8765432') && text.includes('Open in admin'), 'Setup shows Installed and the section with its admin link');
  check(text.includes('Match the US data centre') && /High in the head|Middle of the head|Low in the head/.test(text), 'Setup shows the data centre and the snippet position');
  const setupStates = await panel.locator('.checks .check').evaluateAll((els) => els.map((el) => el.className));
  check(setupStates.length === 9 && setupStates.every((c) => c.includes('check--ok')), `every How it loads check passes on the shop (${setupStates.map((c) => c.replace('check check--', '')).join(', ')})`);
  check(text.includes('api_dynamic.js') && /load timeline/i.test(text), 'Setup shows the timeline and the scripts');
  const shots = async (name) => {
    for (const width of [440, 360]) {
      await panel.setViewportSize({ width, height: 1100 });
      await wait(200);
      const overflow = await panel.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(overflow <= 0, `${name} fits ${width}px without sideways scrolling${overflow > 0 ? ` (${overflow}px too wide)` : ''}`);
      await panel.screenshot({ path: join(out, `${name}-${width}.png`), fullPage: true });
    }
    await panel.setViewportSize({ width: 440, height: 1100 });
  };
  await shots('setup');

  // Context: the product page's context, its timing, the SKU against the Add to Cart events, the
  // category map from the category page before it, and the page's own facts for reference.
  await panel.getByRole('button', { name: 'Context' }).click();
  await wait(300);
  text = await panel.locator('main').innerText();
  check((await panel.locator('.type-capsule').innerText().catch(() => '')) === 'PRODUCT', 'Context shows the type capsule');
  check(text.includes('Context set: PRODUCT · SKU-123') && text.includes('api_dynamic.js ran') && text.includes('uia page view sent: PRODUCT'), 'Context timeline: set, scripts ran, page view');
  check(/Set at \+\d+ ms, \d+ ms before api_dynamic\.js ran\./.test(text) && text.includes('DY assigned no OTHER.'), `Context set before the scripts, no OTHER (${(/Set at [^\n]*/.exec(text) ?? ['none'])[0]})`);
  check(text.includes('DY.recommendationContext = {') && text.includes('type: "PRODUCT"') && text.includes('by an inline script (line 3)'), 'Context shows the code as set, and who set it');
  const ctxChecks = await panel.locator('.checks .check').evaluateAll((els) => els.map((el) => [el.querySelector('.check-label')?.textContent, el.className.replace('check check--', '')]));
  const ctxState = (label) => ctxChecks.find(([l]) => l === label)?.[1];
  check(ctxState('Same SKU as the Add to Cart on this page') === 'differs' && text.includes('1 of 2 Add to Cart events sent productId SKU-2, but the context said SKU-123.'),
    `Context: the SKU-2 adds differ from the product page's SKU (${ctxChecks.map((c) => c.join('=')).join(', ')})`);
  check(ctxState('DY received the context the page set') === 'ok' && ctxState('type is a DY page type, in capitals') === 'ok' && ctxState('data is an array with one SKU') === 'ok', 'Context format and page view as expected');
  // An ok check keeps its detail folded: read it from the row.
  const orderDetail = await panel.locator('.check', { hasText: 'Reached DY before the next page context' }).first().locator('.check-detail').textContent();
  check(ctxState('Reached DY before the next page context') === 'ok' && /DY got (it|each) while PRODUCT · SKU-123 was the latest page context\./.test(orderDetail ?? ''),
    `Context: the adds reached DY while the product context was the latest (${orderDetail})`);
  check(text.includes('This SKU was opened from Clothing › Socks') && (await panel.locator('.node--current').innerText().catch(() => '')).includes('Socks'), 'Category map: SKU-123 under Clothing › Socks');
  check(text.includes('Home › Socks › Merino socks') && text.includes('en-GB'), "Reference: the page's breadcrumb and html lang");
  check(/CATEGORY\s+Clothing › Socks/.test(text) && /PRODUCT\s+SKU-123/.test(text), 'Context changes list the category page and the product page');
  await shots('context');

  // Events: every dpx and uia on both pages, checked.
  await panel.getByRole('button', { name: 'Events' }).click();
  await wait(300);
  text = await panel.locator('main').innerText();
  const chips = await panel.locator('.filters .dsi-filter').allInnerTexts();
  check(chips.length === 4 && /^Differs\s+[1-9]/.test(chips[3]), `Events filters with counts (${chips.join(' | ')})`);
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

  // API calls: script first, each Choose with its identity and campaigns, the Engagement IDs found in
  // Choose's answers, and the checks across the visit.
  await panel.getByRole('button', { name: 'API', exact: true }).click();
  await wait(300);
  text = await panel.locator('main').innerText();
  const facts = (await panel.locator('.facts .dsi-fact').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  check(facts.join('|') === 'choose 2|engagement 2|failed 0', `API calls counts (${facts.join(' | ')})`);
  check((await panel.locator('.setup-row .dsi-tag').innerText()) === 'script + API · script first' && text.includes('On both page loads with Choose, the first Choose went out after DY\u2019s script ran. See the identity flow'), 'API calls: setup found, script first');
  const apiChecks = await panel.locator('.checks .check').evaluateAll((els) => els.map((el) => [el.querySelector('.check-label')?.textContent, el.className.replace('check check--', '')]));
  const apiState = (label) => apiChecks.find(([l]) => l === label)?.[1];
  check(['Calls send the IDs whenever the cookies exist', 'IDs sent match the DY cookies on the page', 'Every call sends the same device identification', 'Cookies returned by Choose are set on the page', 'Engagements report a decision or slot Choose returned', 'Every API call gets a successful answer'].every((l) => apiState(l) === 'ok'),
    `API calls: identity, cookies and engagement checks pass (${apiChecks.map((c) => c.join('=')).join(', ')})`);
  // The shop's server sets _dyid_server on a first visit, which only a Choose on the server could give it.
  // A check that isn't ok or differs keeps its detail folded: read it from the row.
  const signs = await panel.locator('.check', { hasText: 'Signs that Choose runs on the customer' }).first().locator('.check-detail').textContent();
  check(apiState('Signs that Choose runs on the customer\u2019s server') === 'unknown' && (signs ?? '').includes('On a first visit (no DY cookies sent), the page response set _dyid_server'), `API calls: the shop's first-visit _dyid_server shows as a sign of Choose on the server (${signs})`);
  const card = await panel.locator('.api-card', { hasText: 'Identity sent' }).first().innerText();
  check(/user\.dyid[\s\S]*Same as _dyid[\s\S]*user\.dyid_server[\s\S]*Same as _dyid_server[\s\S]*session\.dy[\s\S]*Same as _dyjsession/.test(card), 'Choose card: every ID the same as the page\'s cookie');
  check(/PDP Hero[\s\S]*DECISION[\s\S]*Variation B/.test(card) && /PDP Recs[\s\S]*RECS_DECISION[\s\S]*2 products/.test(card) && /Free delivery bar[\s\S]*NO_DECISION[\s\S]*nothing/.test(card), 'Choose card: the campaigns returned');
  check(/_dyid_server[\s\S]*Set on the page, with its maxAge[\s\S]*_dyjsession[\s\S]*Set on the page, with its maxAge/.test(card), `Choose card: both cookies written back (${(/Cookies returned[\s\S]*/.exec(card) ?? [''])[0].replace(/\s+/g, ' ').slice(0, 200)})`);
  const eng = await panel.locator('.api-card', { hasText: 'Engagement' }).first().innerText();
  check(eng.includes('decisionId matches the Choose response for PDP Hero') && eng.includes('slotId matches the Choose response for PDP Recs, slot 2 (SKU SKU-2)'), 'Engagement: the click and the slot click match Choose');
  await panel.locator('.api-foot .link').first().click();
  await wait(200);
  const raw = await panel.locator('.api-raw').first().innerText();
  check(raw.includes('"selector"') && raw.includes('"decisionId": "dec-hero"'), 'Choose card opens to its request and response');
  await shots('api');

  // Experiences: what DY's script and Choose served on the product page, the bucket, and dyexps.
  await panel.getByRole('button', { name: 'Experiences' }).click();
  await wait(300);
  text = await panel.locator('main').innerText();
  check(text.includes('Bucket 95: DY Experiences'), `Experiences: the global control group bucket from _dyid (${(/Bucket[^\n]*/.exec(text) ?? ['none'])[0]})`);
  const firstLoad = await panel.locator('.api-load').first().innerText();
  check(/From DY\u2019s script[\s\S]*1\s+11\s+Impression[\s\S]*2\s+22\s+Impression/.test(firstLoad) && /From Choose[\s\S]*PDP Hero[\s\S]*Variation B/.test(firstLoad), `Experiences: the product page's campaigns from the script and from Choose (${firstLoad.replace(/\s+/g, ' ').slice(0, 160)})`);
  const stored = await panel.locator('.stored').innerText();
  check(/_dyexps[\s\S]*\b1\s*version 101\s+11\b[\s\S]*\b2\s*version 102\s+22\b/.test(stored) && stored.includes('2 of 2 match'), `Experiences: dyexps read as a table and matched with the beacons (${stored.replace(/\s+/g, ' ').slice(0, 140)})`);
  await shots('experiences');

  await panel.getByRole('button', { name: 'Identity' }).click();
  await wait(300);
  text = await panel.locator('main').innerText();
  check(text.includes('Values match') && text.includes('-4242'), 'Identity shows both IDs and Values match');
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
  await panel.getByRole('button', { name: 'Mask IDs for screen sharing' }).click();
  await wait(200);
  text = await panel.locator('main').innerText();
  check(!text.includes('-4242') && text.includes('Show IDs'), 'Mask IDs hides both IDs');
  await panel.getByRole('button', { name: 'Show IDs' }).click();

  await panel.getByRole('button', { name: 'Log' }).click();
  await wait(300);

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
  check(has((e) => e.k === 'dy' && e.kind === 'choose' && e.body?.value?.user?.dyid === '-4242' && e.status === 200) === 1, 'Choose with its body and status');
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
  check(has((e) => e.k === 'note' && (e.kind === 'load' || e.kind === 'storage') && e.data.storage?.ids?._dyid === '-4242') >= 1, "storage look keeps DY's local _dyid");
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
  check(keys.some((k) => /^props \{ dyType: "add-to-cart-v1"/.test(k)) && keys.some((k) => /^ctx \{ type: "PRODUCT", data: \["SKU-123"\] \}/.test(k)),
    `Log rows lead with props for dpx and ctx for uia (${keys.slice(0, 2).join(' | ')})`);
  check(text.includes('Event Add to Cart') && text.includes('You clicked button "Add"') && !text.includes('_dy_soct'), 'Log opens on Events');
  await panel.screenshot({ path: join(out, 'log-440.png'), fullPage: true });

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

  await panel.getByRole('button', { name: 'API', exact: true }).click();
  await wait(300);
  text = await panel.locator('main').innerText();
  const facts2 = (await panel.locator('.facts .dsi-fact').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  check(facts2.includes('chosen on the server 2') && (await panel.locator('.setup-row .dsi-tag').innerText()) === 'script + API · script first · server too', `API calls: two decisions chosen on the server, and the setup says so (${facts2.join(' | ')})`);
  const serverCard = await panel.locator('.api-card', { hasText: 'Chosen on the server' }).first().innerText();
  check(/Variation 3003[\s\S]*3 products: SKU-31, SKU-32, SKU-888[\s\S]*#recs … div\.tile/.test(serverCard) && /Variation 4004[\s\S]*answer \/api\/banner/.test(serverCard), `API calls: the server card names the variations, SKUs and places (${serverCard.replace(/\s+/g, ' ').slice(0, 200)})`);
  const clicksCard = await panel.locator('.api-card', { hasText: 'Your clicks on it' }).first().innerText();
  check(clicksCard.includes('No CLICK or SLOT_CLICK from the browser: the customer\u2019s server may report it'), `API calls: the click on a recommendation, with no Engagement from the browser (${clicksCard.replace(/\s+/g, ' ').slice(0, 160)})`);
  const signs2 = await panel.locator('.check', { hasText: 'Signs that Choose runs on the customer' }).first().locator('.check-detail').textContent();
  check((signs2 ?? '').startsWith('The page held IDs of 2 Choose decisions (3 products) that no Choose in the browser returned, in #recs … div.tile and #page-data and in the site\u2019s own answer from /api/banner'), `API calls: the page's IDs are the first sign of Choose on the server (${signs2})`);
  const clickCheck = await panel.locator('.check', { hasText: 'Clicks on content Choose picked are reported' }).first().locator('.check-detail').textContent();
  check(/^No CLICK or SLOT_CLICK naming it left the browser after your click on content Choose picked \(\u201cAdd\u201d in #recs … div\.tile\)/.test(clickCheck ?? ''), `API calls: the click check (${clickCheck})`);
  await shots('api-server');

  // The Log shows Chrome's prefetch as a row of the page that asked for it.
  await panel.getByRole('button', { name: 'Log', exact: true }).click();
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
  await panel.getByRole('button', { name: 'API', exact: true }).click();
  await wait(300);
  const opened = (await panel.locator('.api-card', { hasText: 'Your clicks on it' }).allInnerTexts()).join(' ').replace(/\s+/g, ' ');
  check(/Opened SKU-888 .*SLOT_CLICK went out from the browser \d+ ms later/.test(opened), `API calls: the tile click counts by the product it opened (${opened.slice(0, 220)})`);
  const clickCheck2 = await panel.locator('.check', { hasText: 'Clicks on content Choose picked are reported' }).first().locator('.check-detail').textContent();
  check((clickCheck2 ?? '').includes('after 1 of the 2 clicks on content Choose picked (\u201cAdd\u201d in #recs … div.tile)') && (clickCheck2 ?? '').includes('The click that opened SKU-888 counts by that product'),
    `API calls: the click check names how the tile click was placed (${clickCheck2})`);
  await shots('api-opened');

  writeFileSync(join(out, 'log.json'), JSON.stringify(log, null, 2));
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
