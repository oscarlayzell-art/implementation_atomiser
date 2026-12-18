// QA replay smoke test (0.7.8, Re-check folded into Go-live QA): on a stand-in shop on localhost,
// starts a Go-live QA run as a new visitor and browses it as a TAM would (cookie banner, a size then
// Add to bag, the cart, a test order, a sign-in, then withdrawing consent), ends it, and checks the
// journey kept with the run. Then the site's developers change Add to Cart and move its button, and
// "Replay this run" repeats the journey in a window of its own: it pauses for the moved button and
// learns it, hands the test order to the TAM (who places it), withdraws consent, and is saved as the
// next run with the re-test compare filled in. A second replay skips the order. Then New visitor on
// its own, from Home. DY's hosts are answered here, so nothing is sent to DY.
// Usage: npm run build && npm run smoke:replay

import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onScreen } from './on-screen.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(here, 'out');
const playwrightDir = process.env.PLAYWRIGHT_DIR ?? execSync('npm root -g').toString().trim();
const { chromium } = createRequire(join(playwrightDir, 'noop.js'))('playwright');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A made-up test account for the stand-in shop: the TAM types it, the Atomiser never keeps it.
const TEST_USER = 'tester@shop.test';
const TEST_PASSWORD = 'smoke-only-pass-7';

// ---- A test build: the shop on localhost counts as allowed, as if the TAM had clicked Allow.
const ext = mkdtempSync(join(tmpdir(), 'atomiser-ext-'));
cpSync(join(root, 'dist'), ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('http://localhost/*', 'https://localhost/*');
writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));

// ---- The stand-in shop. Switches for what the site's developers change between runs.
const shop = { valueAsText: false, movedButton: false, soldOut: false };
const PRODUCTS = {
  'linen-shirt': { title: 'Linen shirt', sku: 'SKU-101', cat: 'shirts' },
  'oxford-shirt': { title: 'Oxford shirt', sku: 'SKU-102', cat: 'shirts' },
  'flannel-shirt': { title: 'Flannel shirt', sku: 'SKU-103', cat: 'shirts' },
  'trail-boot': { title: 'Trail boot', sku: 'SKU-201', cat: 'boots' },
};
const CATS = { shirts: ['Men', 'Shirts'], boots: ['Men', 'Boots'] };

const shopPage = (title, ctx, body) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>${title}</title>
<script>window.DY = window.DY || {}; DY.recommendationContext = ${ctx}; DY.userActiveConsent = { accepted: localStorage.getItem('consent') === 'yes' };</script>
<script src="https://cdn.dynamicyield.com/api/8765432/api_dynamic.js"></script>
<script src="https://cdn.dynamicyield.com/api/8765432/api_static.js"></script>
</head><body>
<header><a href="/">Outdoor shop</a> <a href="/c/shirts">Shirts</a> <a href="/c/boots">Boots</a> <a id="to-cart" href="/cart">Cart</a> <a href="/login">Sign in</a></header>
<main>${body}</main>
<div id="cookie-banner" role="dialog" aria-label="Cookies"><p>We use cookies.</p><button id="accept-cookies">Accept all</button></div>
<footer><button id="cookie-settings">Cookie settings</button><div id="prefs" hidden><button id="reject-all">Reject all</button></div></footer>
<script>
const banner = document.getElementById('cookie-banner');
if (localStorage.getItem('consent')) banner.remove();
document.getElementById('accept-cookies')?.addEventListener('click', () => { localStorage.setItem('consent', 'yes'); DY.userActiveConsent.accepted = true; banner.remove(); });
document.getElementById('cookie-settings').addEventListener('click', () => { document.getElementById('prefs').hidden = false; });
document.getElementById('reject-all').addEventListener('click', () => { localStorage.setItem('consent', 'no'); DY.userActiveConsent.accepted = false; document.cookie = '_dyid_server=; Max-Age=0; Path=/'; document.getElementById('prefs').hidden = true; });
function dpx(name, props) { return fetch('https://async-px.dynamicyield.com/dpx?cnst=1', { method: 'POST', body: JSON.stringify({ name, url: location.href, props: JSON.stringify(props) }) }); }
function cart() { return JSON.parse(localStorage.getItem('shop-cart') || '[]'); }
</script>
</body></html>`;

function productPage(slug) {
  const p = PRODUCTS[slug];
  const soldOut = shop.soldOut && slug === 'linen-shirt';
  // After the redesign: another label, no ID, a test ID instead.
  const button = shop.movedButton
    ? `<div class="buy"><button class="atc-v2" data-testid="basket-add"${soldOut ? ' disabled' : ''}>Add to basket</button></div>`
    : `<button id="add-to-bag"${soldOut ? ' disabled' : ''}>Add to bag</button>`;
  return shopPage(p.title, JSON.stringify({ type: 'PRODUCT', data: [p.sku] }), `<h1>${p.title}</h1>
${soldOut ? '<p class="stock">Sold out</p>' : ''}
<div class="sizes" role="group" aria-label="Size"><button class="size" data-size="M" aria-pressed="false">M</button> <button class="size" data-size="L" aria-pressed="false">L</button></div>
${button}<p id="msg"></p>
<script>
let size = null;
for (const b of document.querySelectorAll('.size')) b.addEventListener('click', () => { size = b.dataset.size; for (const x of document.querySelectorAll('.size')) x.setAttribute('aria-pressed', String(x === b)); });
document.querySelector('${shop.movedButton ? '.atc-v2' : '#add-to-bag'}').addEventListener('click', () => {
  if (!size) { document.getElementById('msg').textContent = 'Pick a size first'; return; }
  const c = cart();
  c.push({ productId: '${p.sku}', quantity: 1, itemPrice: 49.99 });
  localStorage.setItem('shop-cart', JSON.stringify(c));
  dpx('Add to Cart', { dyType: 'add-to-cart-v1', value: ${shop.valueAsText ? "'49.99'" : '49.99'}, currency: 'GBP', productId: '${p.sku}', quantity: 1, cart: c });
  document.getElementById('msg').textContent = 'Added';
});
</script>`);
}

const cartCtx = "{ type: 'CART', data: JSON.parse(localStorage.getItem('shop-cart') || '[]').map((x) => x.productId) }";

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/favicon.ico') return void res.writeHead(404).end();
  // The server writes _dyid_server from the visitor's _dyid, as DY's server-side guidance says.
  const dyid = /(?:^|;\s*)_dyid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(dyid ? { 'set-cookie': `_dyid_server=${dyid}; Max-Age=31536000; Path=/` } : {}) });
  const path = url.pathname;
  if (path === '/') {
    return void res.end(shopPage('Outdoor shop', "{ type: 'HOMEPAGE' }", `<h1>Outdoor shop</h1><a id="shirts" href="/c/shirts">Shirts</a> <a id="boots" href="/c/boots">Boots</a>
<form action="/search"><input name="q" aria-label="Search"><button>Search</button></form>`));
  }
  const cat = /^\/c\/(\w+)$/.exec(path)?.[1];
  if (cat && CATS[cat]) {
    const links = Object.entries(PRODUCTS).filter(([, p]) => p.cat === cat).map(([slug, p]) => `<li><a id="to-${slug}" href="/products/${slug}">${p.title}</a></li>`).join('');
    return void res.end(shopPage(CATS[cat][1], JSON.stringify({ type: 'CATEGORY', data: CATS[cat] }), `<h1>${CATS[cat][1]}</h1><ul>${links}</ul>`));
  }
  const slug = /^\/products\/([\w-]+)$/.exec(path)?.[1];
  if (slug && PRODUCTS[slug]) return void res.end(productPage(slug));
  if (path === '/search') return void res.end(shopPage('Search', "{ type: 'OTHER' }", `<h1>Results for ${String(url.searchParams.get('q') ?? '').replace(/[<>&"]/g, '')}</h1>`));
  if (path === '/cart') return void res.end(shopPage('Your cart', cartCtx, '<h1>Your cart</h1><a id="checkout" href="/checkout">Checkout</a>'));
  if (path === '/checkout') {
    return void res.end(shopPage('Checkout', "{ type: 'OTHER' }", `<h1>Checkout</h1><button id="place-order">Place order</button>
<script>document.getElementById('place-order').addEventListener('click', () => {
  const c = cart();
  dpx('Purchase', { dyType: 'purchase-v1', value: 49.99 * c.length, currency: 'GBP', uniqueTransactionId: 'TEST-ORDER-1', cart: c }).finally(() => { localStorage.removeItem('shop-cart'); location.href = '/order-confirmation'; });
});</script>`));
  }
  if (path === '/order-confirmation') return void res.end(shopPage('Thank you', "{ type: 'OTHER' }", '<h1>Thank you for your order</h1>'));
  if (path === '/login') {
    return void res.end(shopPage('Sign in', "{ type: 'OTHER' }", `<h1>Sign in</h1>
<form id="login-form"><label>Email <input type="email" id="email" name="email" autocomplete="username"></label>
<label>Password <input type="password" id="password" name="password" autocomplete="current-password"></label>
<button type="submit" id="sign-in">Sign in</button></form>
<script>document.getElementById('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!document.getElementById('email').value || !document.getElementById('password').value) return;
  dpx('Login', { dyType: 'login-v1', cuid: 'test-customer-1', cuidType: 'id' }).finally(() => { location.href = '/account'; });
});</script>`));
  }
  if (path === '/account') return void res.end(shopPage('Your account', "{ type: 'OTHER' }", '<h1>Your account</h1>'));
  res.end(shopPage('Not found', "{ type: 'OTHER' }", '<h1>Not found</h1>'));
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const SITE = `http://localhost:${port}`;

// DY's script in miniature: once the visitor has consented, its ID (kept in a cookie and local
// storage, new for a new visitor), a uia page view with the context, and the site's Sync Cart.
const staticJs = `
  const go = () => {
    if (!(window.DY && DY.userActiveConsent && DY.userActiveConsent.accepted)) return void setTimeout(go, 50);
    let id = (document.cookie.match(/(?:^|; )_dyid=([^;]+)/) || [])[1] || localStorage.getItem('_dyid');
    if (!id) id = '-' + String(Math.floor(1e15 + Math.random() * 8e15)) + '421';
    document.cookie = '_dyid=' + id + '; path=/; max-age=31536000';
    localStorage.setItem('_dyid', id);
    navigator.sendBeacon('https://async-px.dynamicyield.com/uia?cnst=1&sec=8765432', JSON.stringify({ url: location.href, ctx: DY.recommendationContext }));
    const c = JSON.parse(localStorage.getItem('shop-cart') || '[]');
    navigator.sendBeacon('https://async-px.dynamicyield.com/dpx?cnst=1', JSON.stringify({ name: 'Sync Cart', url: location.href, props: JSON.stringify({ dyType: 'sync-cart-v1', value: Math.round(c.length * 4999) / 100, currency: 'GBP', cart: c }) }));
  };
  go();`;

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'atomiser-profile-')), {
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
  deviceScaleFactor: 2,
  viewport: { width: 1280, height: 900 },
  args: [
    `--disable-extensions-except=${ext}`,
    `--load-extension=${ext}`,
    '--no-first-run',
    '--no-proxy-server',
    '--host-rules=MAP *.dynamicyield.com 127.0.0.1:9, MAP *.dy-api.com 127.0.0.1:9, MAP *.dy-api.eu 127.0.0.1:9',
    // The panel drives the run from a tab behind the shop here (in Chrome it is the side panel, in view).
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ],
});
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

// What DY's stand-in heard: Add to Cart and Purchase events, by value type.
const heard = { carts: [], purchases: 0, logins: 0 };
try {
  await context.route(/^https:\/\/[^/]*(dynamicyield\.com|dy-api\.com|dy-api\.eu)\//, (route) => {
    const req = route.request();
    const url = req.url();
    const cors = { 'access-control-allow-origin': '*' };
    if (url.endsWith('api_dynamic.js')) return route.fulfill({ contentType: 'application/javascript', body: 'window.DY = window.DY || {}; window.DYO = window.DYO || {};' });
    if (url.endsWith('api_static.js')) return route.fulfill({ contentType: 'application/javascript', body: staticJs });
    if (url.includes('/dpx')) {
      try {
        const body = JSON.parse(req.postData() ?? '{}');
        const props = JSON.parse(body.props ?? '{}');
        if (props.dyType === 'add-to-cart-v1') heard.carts.push(typeof props.value);
        if (props.dyType === 'purchase-v1') heard.purchases++;
        if (props.dyType === 'login-v1') heard.logins++;
      } catch {
        // not an event body
      }
    }
    return route.fulfill({ headers: cors, body: '' });
  });

  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(sw.url()).host;
  await wait(1500);
  const runsKey = 'qaRuns:localhost';
  const local = (key) => sw.evaluate((k) => chrome.storage.local.get(k).then((r) => r[k] ?? null), key);

  // ---- 1. The panel, following the TAM's tab on the shop's home page.
  const tam = await context.newPage();
  await tam.goto(`${SITE}/`);
  await wait(800);
  const panel = onScreen(await context.newPage());
  const errors = [];
  panel.on('pageerror', (e) => errors.push(String(e)));
  await panel.addInitScript(() => {
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'visible', configurable: true });
    Object.defineProperty(Document.prototype, 'hidden', { get: () => false, configurable: true });
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => void window.copied.push(t) }, configurable: true });
  });
  await panel.setViewportSize({ width: 440, height: 1100 });
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  const tamTab = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: `${u}/*` }))[0]?.id, SITE);
  const windowId = await panel.evaluate(() => chrome.windows.getCurrent().then((w) => w.id));
  await sw.evaluate(async ([id, win]) => {
    if ((await chrome.tabs.get(id)).windowId !== win) await chrome.tabs.move(id, { windowId: win, index: -1 });
    await chrome.tabs.update(id, { active: true });
  }, [tamTab, windowId]);
  await wait(1200);
  mkdirSync(out, { recursive: true });
  const shots = async (name) => {
    for (const width of [440, 360]) {
      await panel.setViewportSize({ width, height: 1100 });
      await panel.evaluate(() => { window.scrollTo(0, 0); for (const el of document.querySelectorAll('main')) el.scrollTop = 0; });
      await wait(200);
      const overflow = await panel.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(overflow <= 0, `${name} fits ${width}px without sideways scrolling${overflow > 0 ? ` (${overflow}px too wide)` : ''}`);
      await panel.screenshot({ path: join(out, `${name}-${width}.png`), fullPage: true });
    }
    await panel.setViewportSize({ width: 440, height: 1100 });
  };
  const main = async () => (await panel.locator('main').innerText()).replace(/\s+/g, ' ');
  const rail = await panel.locator('nav.rail').innerText();
  check(!rail.includes('Re-check') && /Errors[\s\S]*Log/.test(rail), `rail: no Re-check page (${rail.replace(/\s+/g, ' ')})`);

  // ---- 2. A QA run by hand, as a new visitor. The shop already has a visitor from the first page.
  await tam.click('#accept-cookies');
  await wait(1500);
  check((await tam.evaluate(() => document.cookie)).includes('_dyid'), 'before the run: the shop has a visitor');
  await panel.locator('nav.rail').getByRole('button', { name: /^QA/ }).click();
  await wait(400);
  let text = await main();
  check(text.includes('Start as a new visitor') && text.includes('Start as I am') && text.includes('No need to clear cookies in Chrome first'), 'QA start: new visitor built in');
  await shots('replay-start');
  await panel.getByRole('button', { name: 'Start as a new visitor' }).click();
  for (let i = 0; i < 20; i++) {
    await wait(500);
    if (await tam.locator('#cookie-banner').count()) break;
  }
  await wait(1500);
  const fresh = await tam.evaluate(() => ({ cookie: document.cookie, banner: !!document.getElementById('cookie-banner') }));
  check(!fresh.cookie.includes('_dyid') && fresh.banner, `QA start: the site was cleared and the page opened again (${JSON.stringify(fresh)})`);
  check((await panel.locator('nav.rail .rail-qa').count()) === 1, 'QA start: the run is going');

  // The journey: every click here is a person's (trusted) click.
  await tam.click('#accept-cookies');
  await wait(2000);
  await tam.click('#shirts');
  await tam.waitForURL(/\/c\/shirts$/);
  await wait(1200);
  await tam.click('#to-linen-shirt');
  await tam.waitForURL(/linen-shirt$/);
  await wait(1200);
  await tam.click('.size[data-size="M"]');
  await wait(600);
  await tam.click('#add-to-bag');
  await wait(2500);
  await tam.click('#to-cart');
  await tam.waitForURL(/\/cart$/);
  await wait(1200);
  await tam.click('#checkout');
  await tam.waitForURL(/\/checkout$/);
  await wait(1000);
  await tam.click('#place-order');
  await tam.waitForURL(/order-confirmation$/);
  await wait(1500);
  await tam.goto(`${SITE}/login`);
  await wait(1000);
  await tam.fill('#email', TEST_USER);
  await tam.fill('#password', TEST_PASSWORD);
  await tam.click('#sign-in');
  await tam.waitForURL(/\/account$/);
  await wait(1500);
  await tam.click('#cookie-settings');
  await wait(800);
  await tam.click('#reject-all');
  await wait(2500);
  check(heard.purchases === 1 && heard.logins === 1, `by hand: one test order and one sign-in (${heard.purchases}, ${heard.logins})`);
  await panel.getByRole('button', { name: 'End the journey' }).click();
  await wait(1500);
  let runs = (await local(runsKey)) ?? [];
  const r1 = runs[0];
  const kinds = (r1?.journey ?? []).map((s) => (s.kind === 'page' ? new URL(s.url).pathname : s.kind));
  check(kinds.join(' ') === '/ consent /c/shirts /products/linen-shirt cart /cart order /account login optout' || kinds.join(' ') === '/ consent /c/shirts /products/linen-shirt cart /cart order login /account optout',
    `the run kept its journey, in order, the order handed back (${kinds.join(' ')})`);
  check(!(r1?.journey ?? []).some((s) => /checkout|confirmation/.test(s.url)), 'the journey never opens checkout or the confirmation page');
  const stored = JSON.stringify(await sw.evaluate(() => chrome.storage.local.get(null)));
  check(!stored.includes(TEST_PASSWORD) && !stored.includes(TEST_USER), 'nothing typed into the sign-in form was kept');
  const optout = (r1?.journey ?? []).find((s) => s.kind === 'optout');
  check(optout?.action?.target.text === 'Reject all' && optout?.action?.before.map((b) => b.text).join() === 'Cookie settings', `opt-out kept with the click on the way (${JSON.stringify(optout?.action?.before?.map((b) => b.text))} then ${optout?.action?.target.text})`);
  text = await main();
  check(text.includes('Run saved') && text.includes('Replay this run') && /what the replay repeats/i.test(text), `saved run: Replay this run, with the steps it repeats (${text.slice(0, 300)})`);
  const listed = await panel.locator('.qa-journey-title').allInnerTexts();
  check(listed.join(' | ').startsWith('Home | Cookie banner | Category | Product | Add to Cart | Cart | Test order: your turn'), `saved run: the replay's steps (${listed.join(' | ')})`);
  await shots('replay-offer');

  // ---- 3. The site's developers changed Add to Cart's value to text and moved its button. Replay.
  shop.valueAsText = true;
  shop.movedButton = true;
  heard.carts.length = 0;
  heard.purchases = 0;
  heard.logins = 0;
  const runPages = [];
  context.on('page', (p) => runPages.push(p));
  const runState = () => panel.evaluate(() => chrome.storage.session.get('run').then((r) => r.run ?? null));
  async function runUntil(stop, ms = 240_000) {
    const until = Date.now() + ms;
    let s = null;
    while (Date.now() < until) {
      s = await runState();
      if (s && stop(s)) return s;
      await wait(400);
    }
    throw new Error(`replay didn't reach the expected state: ${JSON.stringify(s)?.slice(0, 400)}`);
  }
  const tamUrl = tam.url();
  await panel.getByRole('button', { name: 'Replay this run' }).click();
  await runUntil((s) => s.phase === 'running' && s.tabId);
  await wait(1500);
  const first = await runState();
  check(first?.tabId !== tamTab && first?.windowId !== windowId && first?.newVisitor === true, 'replay: its own window, as a new visitor; the TAM’s tab stays put');
  text = await main();
  check(/Replay of the \d\d:\d\d run · step \d+ of \d+/.test(text) && text.includes('Replay window · new visitor'), `replay: the QA page follows the replay (${/Replay of[^·]*· step \d+ of \d+/.exec(text)?.[0]})`);
  const paused = await runUntil((s) => s.phase === 'paused' || s.phase === 'done');
  check(paused.phase === 'paused' && paused.pause?.reason === 'missing', `replay: pauses when Add to bag has moved (${paused.phase} ${paused.pause?.reason})`);
  text = await main();
  check(text.includes('Your turn') && text.includes('Can’t find “Add to bag” on this page'), `replay: asks the TAM to click (${/Can’t find[^.]*\./.exec(text)?.[0]})`);
  const runPage = runPages.find((p) => !p.isClosed() && p.url().includes('/products/linen-shirt'));
  await runPage?.click('[data-testid="basket-add"]');
  const atOrder = await runUntil((s) => (s.phase === 'paused' && s.pause?.reason === 'order') || s.phase === 'done');
  check(atOrder.pause?.reason === 'order', `replay: hands the test order to the TAM (${atOrder.phase} ${atOrder.pause?.reason})`);
  check(heard.purchases === 0, 'replay: never placed an order itself');
  text = await main();
  check(text.includes('Your turn: the test order') && text.includes('I placed it, carry on') && text.includes('Skip the order') && text.includes('Waiting for you'), 'replay: the hand-over card, and Confirmation waiting for you');
  check(/Since the last run · filling in/.test(text), 'replay: the compare fills in as it goes');
  await shots('replay-order');
  const orderPage = runPages.find((p) => !p.isClosed() && /\/cart$/.test(p.url()));
  check(!!orderPage, `replay: waiting on the cart, not at checkout (${runPages.filter((p) => !p.isClosed()).map((p) => p.url()).join(', ')})`);
  await orderPage?.click('#checkout');
  await orderPage?.waitForURL(/\/checkout$/);
  await wait(800);
  await orderPage?.click('#place-order');
  // The sign-in: the replay opens the login page and waits for the TAM to sign in (0.7.58: no saved login, no autofill).
  const atLogin = await runUntil((s) => (s.phase === 'paused' && s.pause?.reason === 'login') || s.phase === 'done');
  const loginPage = runPages.find((p) => !p.isClosed() && /\/login$/.test(p.url()));
  const loginTyped = loginPage ? await loginPage.evaluate(() => [document.getElementById('email').value, document.getElementById('password').value]) : null;
  check(atLogin.pause?.reason === 'login' && !!loginPage && loginTyped?.join('') === '', `replay: pauses at the sign-in with the form left empty (${atLogin.phase} ${atLogin.pause?.reason}, ${JSON.stringify(loginTyped)})`);
  await loginPage?.fill('#email', TEST_USER);
  await loginPage?.fill('#password', TEST_PASSWORD);
  await loginPage?.click('#sign-in');
  const s1 = await runUntil((s) => s.phase === 'done', 240_000);
  check(!s1.message, `replay: ran to the end (${s1.message ?? 'no message'})`);
  check(heard.purchases === 1 && heard.logins === 1, `replay: the TAM’s order, and the TAM’s sign-in (${heard.purchases}, ${heard.logins})`);
  check(heard.carts.length === 1 && heard.carts[0] === 'string', `replay: one Add to Cart, sent as text (${heard.carts.join()})`);
  check(tam.url() === tamUrl, 'replay: the TAM’s tab didn’t move');
  check((await sw.evaluate((id) => chrome.windows.get(id).then(() => true, () => false), s1.windowId)) === false, 'replay: its window closed at the end');
  runs = (await local(runsKey)) ?? [];
  const r2 = runs[0];
  check(runs.length === 2 && r2?.endedBy === 'replay' && r2?.replay?.of === r1?.since && r2?.replay?.done === r2?.replay?.steps, `replay: saved as the next run (${runs.length} runs, ${r2?.endedBy}, ${r2?.replay?.done}/${r2?.replay?.steps})`);
  check(r2?.replay?.newVisitor === true, 'replay: started as a new visitor (its first page sent no _dyid)');
  check((r2?.journey ?? []).find((s) => s.kind === 'cart')?.action?.target.text === 'Add to basket', 'replay: the journey kept learns the moved button');
  const steps = Object.fromEntries((r2?.steps ?? []).map((x) => [x.id, x.status]));
  check(steps.home === 'ok' && steps.category === 'ok' && steps.confirmation !== 'todo' && steps.login === 'ok', `replay: QA steps from the replay’s window (${JSON.stringify(steps)})`);
  check(steps.product === 'differs', `replay: the planted change shows on Product (${steps.product})`);
  text = await main();
  check(text.includes('Replay saved as a new run') && text.includes('It needed you') && text.includes('Replay again'), `replay: the saved card (${/Replay saved[^]*?Replay again/.exec(text)?.[0]?.slice(0, 220)})`);
  const cmp = (await panel.locator('.cmp').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(/Since the last run .*\d+ Fixed \d+ Still there \d+ Not re-tested \d+ New/.test(cmp), `replay: compared with the run it replayed (${cmp})`);
  check((await panel.locator('.runs-what').first().innerText()).includes('replay of'), 'Runs on this site: marked as a replay');
  await shots('replay-done');

  // ---- 4. Replay again, skipping the order: Confirmation is left out.
  shop.valueAsText = false;
  heard.purchases = 0;
  await panel.getByRole('button', { name: 'Replay again' }).click();
  const atOrder2 = await runUntil((s) => (s.phase === 'paused' && s.pause?.reason === 'order') || s.phase === 'done');
  check(atOrder2.pause?.reason === 'order', `replay 2: the moved button learned, no pause before the order (${atOrder2.phase} ${atOrder2.pause?.reason ?? ''})`);
  await panel.getByRole('button', { name: 'Skip the order' }).click();
  const atLogin2 = await runUntil((s) => (s.phase === 'paused' && s.pause?.reason === 'login') || s.phase === 'done');
  const loginPage2 = runPages.find((p) => !p.isClosed() && /\/login$/.test(p.url()));
  if (atLogin2.phase === 'paused' && loginPage2) {
    await loginPage2.fill('#email', TEST_USER);
    await loginPage2.fill('#password', TEST_PASSWORD);
    await loginPage2.click('#sign-in');
  }
  const s2 = await runUntil((s) => s.phase === 'done');
  runs = (await local(runsKey)) ?? [];
  const r3 = runs[0];
  check(!s2.message && r3?.skipped.includes('confirmation') && heard.purchases === 0, `replay 2: skipped the order, Confirmation left out (${r3?.skipped})`);
  const s3 = Object.fromEntries((r3?.steps ?? []).map((x) => [x.id, x.status]));
  check(s3.product === 'ok', `replay 2: Add to Cart’s value fixed, Product passes (${s3.product})`);

  // ---- 5. New visitor, on its own, from Home's header.
  await tam.goto(`${SITE}/products/oxford-shirt`);
  await wait(1500);
  await tam.evaluate(() => { localStorage.setItem('consent', 'yes'); document.cookie = '_dyid=-1234; path=/'; });
  await panel.locator('nav.rail').getByRole('button', { name: /^Home/ }).click();
  await wait(400);
  await panel.getByRole('button', { name: /^New visitor/ }).click();
  await wait(300);
  text = await main();
  check(text.includes('Start as a new visitor on localhost?'), 'new visitor: asks first');
  await panel.getByRole('button', { name: 'Clear and reload' }).click();
  for (let i = 0; i < 30 && !/The page (sent no|still sent)/.test(text); i++) {
    await wait(500);
    text = await main();
  }
  check(text.includes('The page sent no _dyid: DY sees a new visitor.'), `new visitor: the page that followed sent no _dyid (${/Cleared[^.]*\.[^.]*\.|The page still[^.]*\./.exec(text)?.[0] ?? text.slice(0, 200)})`);
  const after = await tam.evaluate(() => ({ cookie: document.cookie, consent: localStorage.getItem('consent'), url: location.pathname }));
  check(!after.cookie.includes('_dyid') && after.consent === null && after.url === '/products/oxford-shirt', `new visitor: no DY cookies, the same page (${JSON.stringify(after)})`);
  check(((await local(runsKey)) ?? []).length === 3 && !JSON.stringify(await sw.evaluate(() => chrome.storage.local.get(null))).includes(TEST_PASSWORD), 'new visitor: the saved runs stay, and no password anywhere');
  await shots('replay-home');
  check(errors.length === 0, `panel: no errors (${errors.join(' | ')})`);
} catch (e) {
  failures.push(String(e?.stack ?? e));
  console.log(`FAIL ${e?.stack ?? e}`);
} finally {
  await context.close();
  server.close();
}

if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log('\nall QA replay checks passed');
