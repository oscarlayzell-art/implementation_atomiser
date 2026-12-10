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

// ---- The stand-in shop. Its server sets _dyid_server; its page sets the context and consent.
const page = `<!doctype html><html><head><meta charset="utf-8"><title>Test shop</title>
<script>window.DY = window.DY || {}; DY.recommendationContext = { type: 'PRODUCT', data: ['SKU-123'] }; DY.userActiveConsent = { accepted: true };</script>
<script src="https://cdn.dynamicyield.com/api/8765432/api_dynamic.js"></script>
<script src="https://cdn.dynamicyield.com/api/8765432/api_static.js"></script>
</head><body><h1>Merino socks</h1><button id="atc" onclick="addToCart()">Add to cart</button>
<script>function addToCart() { fetch('https://async-px.dynamicyield.com/dpx?cnst=1', { method: 'POST', body: JSON.stringify({
  name: 'Add to Cart', properties: { dyType: 'add-to-cart-v1', value: 49.99, currency: 'GBP', productId: 'SKU-123', quantity: 1 } }) }); }</script>
</body></html>`;
const server = createServer((req, res) => {
  if (req.url === '/favicon.ico') return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': '_dyid_server=-4242; Max-Age=31536000; Path=/' });
  res.end(page);
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

// What DY's script does, in miniature: cookies, a uia page view by beacon, a Choose call.
const staticJs = `
  document.cookie = '_dyid=-4242; path=/; max-age=31536000';
  document.cookie = '_dyjsession=abc123; path=/; max-age=1800';
  navigator.sendBeacon('https://async-px.dynamicyield.com/uia?cnst=1&sec=8765432', JSON.stringify({ url: location.href }));
  fetch('https://direct.dy-api.com/v2/serve/user/choose', { method: 'POST', body: JSON.stringify({
    user: { dyid: '-4242', dyid_server: '-4242' }, session: { dy: 'abc123' }, selector: { names: ['PDP Recs'] },
    context: { page: { type: 'PRODUCT', data: ['SKU-123'], location: location.href } } }) });`;

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'atomiser-profile-')), {
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-first-run'],
});
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

try {
  await context.route(/^https:\/\/[^/]*(dynamicyield\.com|dy-api\.com|dy-api\.eu)\//, (route) => {
    const url = route.request().url();
    const cors = { 'access-control-allow-origin': '*' };
    if (url.endsWith('api_dynamic.js')) return route.fulfill({ contentType: 'application/javascript', body: 'window.DY = window.DY || {};' });
    if (url.endsWith('api_static.js')) return route.fulfill({ contentType: 'application/javascript', body: staticJs });
    if (url.includes('/choose')) {
      return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ choices: [{ name: 'PDP Recs', decisionId: 'd1', variations: [] }], cookies: [{ name: '_dyid_server', value: '-4242', maxAge: '31536000' }] }) });
    }
    return route.fulfill({ headers: cors, body: '' });
  });

  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(sw.url()).host;
  await wait(1500);
  const scripts = await sw.evaluate(() => chrome.scripting.getRegisteredContentScripts().then((s) => s.map((x) => x.id)));
  check(scripts.includes('ia-watcher') && scripts.includes('ia-bridge'), 'watcher and bridge registered for the allowed site');

  const shop = await context.newPage();
  await shop.goto(`http://localhost:${port}/product/socks`);
  await wait(1500);
  await shop.click('#atc');
  await wait(4500);
  const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: `${u}/*` }))[0]?.id, `http://localhost:${port}`);

  // The panel as a tab in the shop's window, then the shop made active so the panel follows it.
  const panel = await context.newPage();
  const errors = [];
  panel.on('pageerror', (e) => errors.push(String(e)));
  await panel.setViewportSize({ width: 440, height: 1400 });
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  const windowId = await panel.evaluate(() => chrome.windows.getCurrent().then((w) => w.id));
  await sw.evaluate(async ([id, win]) => {
    if ((await chrome.tabs.get(id)).windowId !== win) await chrome.tabs.move(id, { windowId: win, index: -1 });
    await chrome.tabs.update(id, { active: true });
  }, [tabId, windowId]);
  await wait(1000);
  const click = await panel.evaluate((id) => chrome.runtime.sendMessage({ type: 'click-test', tabId: id, selector: '#atc' }), tabId);
  check(click?.found === true, 'scripted click found the Add to cart button');
  await wait(2500);

  const log = (await sw.evaluate(() => chrome.storage.session.get(null)))[`log:${tabId}`] ?? [];
  const has = (pred) => log.filter(pred).length;
  check(has((e) => e.k === 'page') === 1, 'one page load');
  check(has((e) => e.k === 'site-set-cookie' && e.cookies[0]?.name === '_dyid_server') === 1, "site's server set _dyid_server");
  check(has((e) => e.k === 'dy' && e.kind === 'script-dynamic' && e.status === 200) === 1, 'api_dynamic.js loaded');
  check(has((e) => e.k === 'dy' && e.kind === 'script-static' && e.status === 200) === 1, 'api_static.js loaded');
  check(has((e) => e.k === 'dy' && e.kind === 'pageview' && e.body?.format === 'json') === 1, 'uia page view with its body');
  check(has((e) => e.k === 'dy' && e.kind === 'choose' && e.body?.value?.user?.dyid === '-4242') === 1, 'Choose with its body');
  check(has((e) => e.k === 'dy' && e.kind === 'event' && e.body?.value?.name === 'Add to Cart') === 2, 'two dpx Add to Cart events (real and scripted click)');
  check(has((e) => e.k === 'cookie-change' && !e.removed) >= 3, 'cookie changes for _dyid_server, _dyid, _dyjsession');
  check(has((e) => e.k === 'cookies' && e.cookies.length === 3) >= 1, 'cookie snapshot holds the three DY cookies');
  for (const kind of ['start', 'context', 'consent', 'script-tag', 'cookie-write', 'fetch-response', 'load', 'click-test']) {
    check(has((e) => e.k === 'note' && e.kind === kind) >= 1, `page note: ${kind}`);
  }
  const startT = log.find((e) => e.k === 'note' && e.kind === 'start')?.t ?? Infinity;
  const tagT = log.find((e) => e.k === 'note' && e.kind === 'script-tag')?.t ?? -Infinity;
  check(startT < tagT, 'watcher started before the DY script tag');

  const text = await panel.locator('body').innerText();
  check(text.includes('Watching') && text.includes('8765432') && text.includes('Event Add to Cart'), 'panel shows the live log');
  mkdirSync(out, { recursive: true });
  await panel.screenshot({ path: join(out, 'panel.png'), fullPage: true });
  writeFileSync(join(out, 'log.json'), JSON.stringify(log, null, 2));
  check(errors.length === 0, `no errors in the panel${errors.length ? `: ${errors.join('; ')}` : ''}`);
} finally {
  await context.close();
  server.close();
  rmSync(ext, { recursive: true, force: true });
}

console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll smoke checks passed');
process.exit(failures.length ? 1 : 0);
