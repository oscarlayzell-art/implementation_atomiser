// Re-check smoke test: browses a stand-in shop on localhost as a TAM would (cookie banner, a size
// then Add to bag, a search, the cart, a test order, a sign-in), then from the panel: saves a test
// login, runs a full check (the good run), plants a change and moves the Add to bag button and runs
// again (only the change is reported; the run pauses for the button and learns it), runs with the
// product sold out (another product stands in), runs a quick check, lights the Re-check dot while
// browsing by hand, and starts again as a new visitor. DY's hosts are answered here, so nothing is
// sent to DY. Usage: npm run build && npm run smoke:recheck

import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(here, 'out');
const playwrightDir = process.env.PLAYWRIGHT_DIR ?? execSync('npm root -g').toString().trim();
const { chromium } = createRequire(join(playwrightDir, 'noop.js'))('playwright');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A made-up test login for the stand-in shop.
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
<script>
const banner = document.getElementById('cookie-banner');
if (localStorage.getItem('consent') === 'yes') banner.remove();
document.getElementById('accept-cookies')?.addEventListener('click', () => { localStorage.setItem('consent', 'yes'); DY.userActiveConsent.accepted = true; banner.remove(); });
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
  const recKey = 'rec:localhost';
  const runsKey = 'runs:localhost';
  const local = (key) => sw.evaluate((k) => chrome.storage.local.get(k).then((r) => r[k] ?? null), key);

  // ---- 1. Browsing as the TAM: every click here is a person's (trusted) click.
  const tam = await context.newPage();
  await tam.goto(`${SITE}/`);
  await wait(1200);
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
  for (const slug of ['oxford-shirt', 'flannel-shirt']) {
    await tam.goto(`${SITE}/c/shirts`);
    await wait(1000);
    await tam.click(`#to-${slug}`);
    await tam.waitForURL(new RegExp(`${slug}$`));
    await wait(1200);
  }
  await tam.goto(`${SITE}/c/boots`);
  await wait(1000);
  await tam.click('#to-trail-boot');
  await tam.waitForURL(/trail-boot$/);
  await wait(1200);
  await tam.goto(`${SITE}/search?q=linen&utm_source=newsletter`);
  await wait(1200);
  await tam.goto(`${SITE}/cart`);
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
  await wait(4000);

  const rec = await local(recKey);
  const paths = (rec?.pages ?? []).map((p) => new URL(p.url).pathname + new URL(p.url).search).sort();
  check(paths.join(' ') === '/ /account /c/boots /c/shirts /cart /checkout /login /order-confirmation /products/flannel-shirt /products/linen-shirt /products/oxford-shirt /products/trail-boot /search?q=linen',
    `recording: every page opened, the search kept without its tracking parameter (${paths.join(' ')})`);
  const never = (rec?.pages ?? []).filter((p) => p.never).map((p) => new URL(p.url).pathname).sort();
  check(never.join(' ') === '/checkout /order-confirmation', `recording: the checkout and the order confirmation never run (${never.join(' ')})`);
  const acts = Object.fromEntries((rec?.actions ?? []).map((a) => [a.kind, a]));
  check(Object.keys(acts).sort().join(' ') === 'cart consent login order', `recording: the cookie banner, Add to bag, the test order and the sign-in (${Object.keys(acts).sort().join(' ')})`);
  check(acts.cart?.target.text === 'Add to bag' && acts.cart?.before.map((b) => b.text).join() === 'M', `recording: Add to bag with the size picked before it (${acts.cart?.target.text}, ${acts.cart?.before.map((b) => b.text)})`);
  check(acts.order?.never === 'order', 'recording: the order is kept as a reminder, never run');
  const stored = JSON.stringify(await sw.evaluate(() => chrome.storage.local.get(null)));
  check(!stored.includes(TEST_PASSWORD) && !stored.includes(TEST_USER), 'recording: nothing typed into the sign-in form was kept');
  const recUpdated = rec?.updated;
  heard.purchases = 0;

  // ---- 2. The panel, following the TAM's tab.
  const panel = await context.newPage();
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

  const rail = await panel.locator('nav.rail').innerText();
  check(/Errors[\s\S]*Re-check[\s\S]*Log/.test(rail), 'rail: Re-check after Errors, before Log');
  await panel.locator('nav.rail').getByRole('button', { name: /^Re-check/ }).click();
  await wait(500);
  const main = async () => (await panel.locator('main').innerText()).replace(/\s+/g, ' ');
  let text = await main();
  check(/Recording as you browse 13 pages, 4 actions since \d\d:\d\d/.test(text), `Re-check: the recording card (${/Recording as you browse.{0,60}/.exec(text)?.[0] ?? text.slice(0, 160)})`);
  const kinds = await panel.locator('table.rc-kinds tbody tr').allInnerTexts();
  check(kinds.map((r) => r.replace(/\s+/g, ' ').trim()).join(' | ') === 'Home 1 of 1 / | Category 2 of 2 /c/* | Product 4 of 4 /products/* | Search 1 of 1 /search | Cart 1 of 1 /cart | Other 1 of 1 /login | Account 1 of 1 /account full only',
    `Re-check: the replay set by page type (${kinds.map((r) => r.replace(/\s+/g, ' ').trim()).join(' | ')})`);
  const actRows = (await panel.locator('ul.rc-actions li').allInnerTexts()).map((r) => r.replace(/\s+/g, ' ').trim());
  check(actRows.join(' | ') === 'Accept the cookie banner every run | Choose an option, then Add to Cart 1 product · full | Sign in with the test login full | Place the order kept as a reminder, never run',
    `Re-check: recorded actions, the order never run (${actRows.join(' | ')})`);
  check(text.includes('Opens 10 pages (1 search), adds to cart on 1 product and signs in with the test login. Stops before the order. 13 steps.'), `Re-check: what a full check does (${/Opens[^.]*\.[^.]*\.[^.]*\./.exec(text)?.[0]})`);

  // The test login notepad.
  await panel.getByLabel('User or email').fill(TEST_USER);
  await panel.locator('#rc-test-password').fill(TEST_PASSWORD);
  check(await panel.locator('#rc-test-password').evaluate((el) => getComputedStyle(el).webkitTextSecurity === 'disc'), 'test login: the password is masked as it is typed');
  await panel.getByRole('button', { name: 'Save test login' }).click();
  await wait(400);
  text = await main();
  // Labels are set in capitals by the stylesheet, which innerText follows.
  check(/user tester@shop\.test/i.test(text) && /password ••••••••/i.test(text) && !text.includes(TEST_PASSWORD), 'test login: saved, the password shown masked');
  const login = await local('login:localhost');
  check(login?.user === TEST_USER && login?.password === TEST_PASSWORD, 'test login: kept in this browser’s local storage');
  check((await sw.evaluate(() => chrome.storage.sync.get(null).then((r) => Object.keys(r).length))) === 0, 'test login: nothing in synced storage');
  await panel.locator('.rc-login-row', { hasText: 'Password' }).getByRole('button', { name: 'Copy' }).click();
  check((await panel.evaluate(() => window.copied.at(-1))) === TEST_PASSWORD, 'test login: Copy puts the password on the clipboard');
  await shots('recheck');

  // ---- 3. Runs, each in a window of its own.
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
    throw new Error(`run didn't reach the expected state: ${JSON.stringify(s)?.slice(0, 400)}`);
  }
  const runsNow = async () => (await local(runsKey)) ?? { runs: [], good: {} };
  const lastRunText = async () => (await panel.locator('section[aria-label="Last run"]').innerText().catch(() => '')).replace(/\s+/g, ' ');

  // Run 1: a full check, as a new visitor. The first complete one is the good run.
  await panel.getByRole('button', { name: 'Run full check' }).click();
  await runUntil((s) => s.phase === 'running');
  await wait(1500);
  const firstState = await runState();
  check(firstState?.tabId !== tamTab && firstState?.windowId !== windowId, 'run 1: opens a window of its own; the TAM’s tab stays put');
  const tamUrl = await sw.evaluate((id) => chrome.tabs.get(id).then((t) => t.url), tamTab);
  const runningText = await main();
  check(/Full check: step \d+ of 13/.test(runningText) && runningText.includes('in its own window'), `run 1: the panel shows the step (${/Full check: step \d+ of \d+/.exec(runningText)?.[0]})`);
  let s1 = await runUntil((s) => s.phase === 'done');
  check(!s1.message, `run 1: ran to the end (${s1.message ?? 'no message'})`);
  let runs = await runsNow();
  const r1 = runs.runs[0];
  check(runs.runs.length === 1 && runs.good.full === r1?.id && r1.complete, 'run 1: kept as the good run of the full check');
  const statuses = r1?.steps.map((x) => `${x.kind}:${x.status}`) ?? [];
  check(statuses.length === 13 && statuses.every((x) => x.endsWith(':done')), `run 1: every step done (${statuses.join(' ')})`);
  check(r1?.steps.find((x) => x.kind === 'cart')?.answered === true && r1?.steps.find((x) => x.kind === 'login')?.answered === true, 'run 1: DY answered Add to Cart and the sign-in');
  check(r1?.newVisitor === true && !(r1?.notes ?? []).length, 'run 1: started as a new visitor (its first page sent no _dyid)');
  check(heard.purchases === 0, 'run 1: never placed an order');
  check(heard.logins >= 2, 'run 1: signed in with the test login');
  check((await sw.evaluate((id) => chrome.tabs.get(id).then((t) => t.url), tamTab)) === tamUrl, 'run 1: the TAM’s tab didn’t move');
  const recAfter = await local(recKey);
  // The run's window is marked before its first page, so nothing it does is recorded: not even
  // a write that changes nothing but the recording's time.
  const changed = [...(recAfter?.pages ?? []), ...(recAfter?.actions ?? [])].filter((x) => JSON.stringify(x) !== JSON.stringify([...rec.pages, ...rec.actions].find((y) => y.key === x.key))).map((x) => x.key);
  check(recAfter?.updated === recUpdated, `run 1: the run’s own browsing wasn’t recorded${changed.length ? ` (changed: ${changed.join(', ')})` : recAfter?.updated !== recUpdated ? ' (rewritten with nothing changed)' : ''}`);
  check((await sw.evaluate((id) => chrome.windows.get(id).then(() => true, () => false), s1.windowId)) === false, 'run 1: its window closed at the end');
  text = await lastRunText();
  check(text.includes('The good run') && text.includes('Full · today'), `run 1: Last run shows the good run (${text.slice(0, 120)})`);

  // Run 2: the site's developers changed Add to Cart's value to text and moved the button.
  shop.valueAsText = true;
  shop.movedButton = true;
  heard.carts.length = 0;
  await panel.getByRole('button', { name: 'Run full check' }).click();
  const paused = await runUntil((s) => s.phase === 'paused' || s.phase === 'done');
  check(paused.phase === 'paused' && paused.pause?.reason === 'missing', `run 2: pauses when Add to bag has moved (${paused.phase} ${paused.pause?.reason})`);
  const pauseText = await main();
  check(/paused for you/i.test(pauseText) && pauseText.includes('Can’t find “Add to bag” on this page'), `run 2: the panel asks the TAM to click (${/Can’t find[^.]*\./.exec(pauseText)?.[0]})`);
  check((await sw.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), paused.tabId)) === '!', 'run 2: the run’s tab shows ! on the toolbar while paused');
  await panel.screenshot({ path: join(out, 'recheck-paused-440.png'), fullPage: true });
  const runPage = runPages.find((p) => !p.isClosed() && p.url().includes('/products/linen-shirt'));
  check(!!runPage, 'run 2: the run’s window is on the product page');
  // The TAM clicks the moved button in the run's window (a person's click).
  await runPage?.click('[data-testid="basket-add"]');
  const s2 = await runUntil((s) => s.phase === 'done');
  check(!s2.message, `run 2: carried on to the end after the click (${s2.message ?? 'no message'})`);
  runs = await runsNow();
  const r2 = runs.runs[0];
  check(r2?.steps.find((x) => x.kind === 'cart')?.status === 'learned', 'run 2: the cart step learned the new button');
  const learned = (await local(recKey))?.actions.find((a) => a.kind === 'cart');
  check(learned?.target.text === 'Add to basket' && !!learned?.learned, `run 2: the recording now has the new button (${learned?.target.text})`);
  text = await lastRunText();
  const changes = await panel.locator('.rc-last .rc-change').allInnerTexts();
  check(changes.length === 1 && /Events · Product/i.test(changes[0]) && changes[0].replace(/\s+/g, ' ').includes('Add to Cart: value was sent as text holding a number on /products/*') && changes[0].includes('A number in the good run'),
    `run 2: the planted change is the only change (${changes.map((c) => c.replace(/\s+/g, ' ')).join(' || ')})`);
  check(/1 change\s*since the good run at \d\d:\d\d/.test(text), `run 2: headline (${text.slice(0, 100)})`);
  check(text.includes('Paused: “Add to bag” wasn’t found on /products/linen-shirt. You clicked “Add to basket”, and the run learned the new button.'), `run 2: the pause is told (${/Paused[^.]*\.[^.]*\./.exec(text)?.[0]})`);
  check(heard.carts.length === 1 && heard.carts[0] === 'string' && heard.purchases === 0, `run 2: one Add to Cart, sent as text; no order (${heard.carts.join()})`);
  await panel.locator('.rc-last').getByRole('button', { name: 'Copy changes' }).click();
  const note = await panel.evaluate(() => window.copied.at(-1) ?? '');
  check(note.startsWith('Re-check on localhost: full check') && note.includes('- Events · Product (1 of 1): Add to Cart: value was sent as text holding a number') && note.endsWith(`Implementation Atomiser ${manifest.version}`),
    `run 2: Copy changes (${note.split('\n').slice(0, 5).join(' / ')})`);
  await shots('recheck-changes');

  // Run 3: the product is sold out; another in its category stands in. Value back to a number.
  shop.valueAsText = false;
  shop.soldOut = true;
  await panel.getByRole('button', { name: 'Run full check' }).click();
  const s3 = await runUntil((s) => s.phase === 'done' || s.phase === 'paused');
  check(s3.phase === 'done' && !s3.message, `run 3: no pause when the product is sold out (${s3.phase} ${s3.pause?.text ?? s3.message ?? ''})`);
  runs = await runsNow();
  const r3 = runs.runs[0];
  const cartStep = r3?.steps.find((x) => x.kind === 'cart');
  check(cartStep?.status === 'swapped' && /so \/products\/(oxford|flannel)-shirt stood in/.test(cartStep?.note ?? ''), `run 3: another shirt stood in (${cartStep?.status} ${cartStep?.note})`);
  text = await lastRunText();
  check(text.includes('No changes') && /\/products\/linen-shirt was sold out, so \/products\/(oxford|flannel)-shirt stood in for the Add to Cart\./.test(text), `run 3: no changes, and the swap told (${text.slice(0, 260)})`);
  shop.soldOut = false;

  // Run 4: a quick check: pages and the cookie banner only. Its first complete run is its good run.
  await panel.getByRole('button', { name: 'Quick', exact: true }).click();
  text = await main();
  check(text.includes('Accepts the cookie banner, then opens 10 pages (1 search). 11 steps.'), `run 4: what a quick check does (${/Accepts[^.]*\.[^.]*\./.exec(text)?.[0]})`);
  heard.carts.length = 0;
  const loginsBefore = heard.logins;
  await panel.getByRole('button', { name: 'Run quick check' }).click();
  const s4 = await runUntil((s) => s.phase === 'done' && s.mode === 'quick');
  runs = await runsNow();
  check(!s4.message && runs.good.quick === runs.runs[0].id && runs.runs[0].steps.every((x) => x.kind === 'page' || x.kind === 'consent'), 'run 4: quick check ran pages only and became the quick good run');
  check(heard.carts.length === 0 && heard.logins === loginsBefore, 'run 4: no Add to Cart, no sign-in');
  check(runs.good.full === r1.id, 'the full good run is still the first one');

  // ---- 4. Browsing by hand: the Re-check dot lights when an event's property type changes. (A page
  // on screen counts its findings as opened, so the panel shows Home meanwhile.)
  await panel.locator('nav.rail').getByRole('button', { name: /^Home/ }).click();
  shop.valueAsText = true;
  await tam.goto(`${SITE}/products/oxford-shirt`);
  await wait(1200);
  await tam.click('.size[data-size="L"]');
  await tam.click('[data-testid="basket-add"]');
  await wait(3000);
  const recheckLabel = await panel.locator('nav.rail').getByRole('button', { name: /^Re-check/ }).getAttribute('aria-label');
  check(recheckLabel === 'Re-check, 1 new difference from the good run', `browsing by hand: the Re-check dot (${recheckLabel})`);
  await panel.locator('nav.rail').getByRole('button', { name: /^Re-check/ }).click();
  await wait(500);
  const liveText = (await panel.locator('section[aria-label="This page against the good run"]').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(liveText.includes('Add to Cart: value sent as text holding a number') && liveText.includes('It was a number in the good run'), `browsing by hand: what differs (${liveText.slice(0, 200)})`);

  // ---- 5. New visitor, on its own.
  await panel.getByRole('button', { name: /^New visitor/ }).click();
  await wait(300);
  text = await main();
  check(text.includes('Start as a new visitor on localhost?'), 'new visitor: asks first');
  await panel.getByRole('button', { name: 'Clear and reload' }).click();
  for (let i = 0; i < 30 && !/The page (sent no|still sent)/.test(text); i++) {
    await wait(500);
    text = await main();
  }
  await wait(1000);
  check(text.includes('The page sent no _dyid: DY sees a new visitor.'), `new visitor: the page that followed sent no _dyid (${/Cleared[^.]*\.[^.]*\.|The page still[^.]*\./.exec(text)?.[0] ?? text.slice(0, 200)})`);
  const after = await tam.evaluate(() => ({ cookie: document.cookie, banner: !!document.getElementById('cookie-banner'), consent: localStorage.getItem('consent'), url: location.pathname }));
  check(!after.cookie.includes('_dyid') && after.banner && after.consent === null && after.url === '/products/oxford-shirt', `new visitor: no DY cookies, the cookie banner back, the same page (${JSON.stringify(after)})`);
  check((await local(recKey))?.pages.length === 13 && (await local('login:localhost'))?.user === TEST_USER, 'new visitor: the recording and the test login stay');
  check(errors.length === 0, `panel: no errors (${errors.join(' | ')})`);
  await shots('recheck-after');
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
console.log('\nall re-check checks passed');
