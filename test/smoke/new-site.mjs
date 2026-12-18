// New site smoke test: with the panel already open, going to a site the Atomiser isn't allowed on
// shows "Allow on <site>?" at once, without closing and reopening the panel. The test build allows
// no extra hosts, so localhost and 127.0.0.1 are two sites it has never been allowed on.
// SMOKE_NO_TABS=1 drops the "tabs" permission, to see the bug in builds before 0.7.21.
// DY's hosts are answered here, so nothing is sent to DY. Usage: npm run build && npm run smoke:new-site

import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { notKept } from './on-screen.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(here, 'out');
const playwrightDir = process.env.PLAYWRIGHT_DIR ?? execSync('npm root -g').toString().trim();
const { chromium } = createRequire(join(playwrightDir, 'noop.js'))('playwright');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const ext = mkdtempSync(join(tmpdir(), 'atomiser-ext-'));
cpSync(join(root, 'dist'), ext, { recursive: true });
if (process.env.SMOKE_NO_TABS) {
  const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
  manifest.permissions = manifest.permissions.filter((p) => p !== 'tabs');
  writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

const server = createServer((req, res) => {
  if (req.url === '/favicon.ico') return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Shop</title>
<script src="https://cdn.dynamicyield.com/api/8765432/api_dynamic.js"></script></head><body><h1>${req.url}</h1></body></html>`);
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const A = `http://localhost:${port}`;
const B = `http://127.0.0.1:${port}`;

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'atomiser-profile-')), {
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
  deviceScaleFactor: 1,
  args: [
    `--disable-extensions-except=${ext}`,
    `--load-extension=${ext}`,
    '--no-first-run',
    // The side panel is always drawn while open; here it sits in a background tab, so keep it drawn
    // (0.7.40: folds and live updates move with transitions that only run while drawn).
    '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--no-proxy-server',
    '--host-rules=MAP *.dynamicyield.com 127.0.0.1:9, MAP *.dy-api.com 127.0.0.1:9, MAP *.dy-api.eu 127.0.0.1:9',
  ],
});
await context.route(/^https:\/\/[^/]*(dynamicyield\.com|dy-api\.com|dy-api\.eu)\//, (route) =>
  route.fulfill({ contentType: 'application/javascript', body: 'window.DY = window.DY || {};' }),
);
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(sw.url()).host;
  await wait(1000);

  const shop = await context.newPage();
  await shop.goto('about:blank');
  const shopWindow = await sw.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.windowId);

  // The panel, open before any site, following the shop's window (as the side panel would).
  const panel = await context.newPage();
  const errors = [];
  panel.on('pageerror', (e) => errors.push(String(e)));
  await panel.addInitScript((w) => {
    chrome.windows.getCurrent = () => Promise.resolve({ id: w });
  }, shopWindow);
  await panel.setViewportSize({ width: 440, height: 700 });
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  await sw.evaluate(async (u) => {
    const [t] = await chrome.tabs.query({ url: u });
    await chrome.windows.create({ tabId: t.id, focused: true, width: 440, height: 700 });
  }, `chrome-extension://${extId}/panel.html`);
  await sw.evaluate((w) => chrome.windows.update(w, { focused: true }), shopWindow);
  const card = notKept('.state h2');
  const title = async () => ((await panel.locator(card).first().textContent({ timeout: 3000 }).catch(() => '')) ?? '').trim();

  await wait(1000);
  check((await title()) === 'Open a customer site', `no site yet: "Open a customer site" (${await title()})`);

  /** Go to a URL in the shop's tab, and how long the panel took to ask for that site. */
  const arrive = async (url, site) => {
    const t0 = Date.now();
    await shop.goto(url);
    const want = `Allow on ${site}?`;
    while (Date.now() - t0 < 4000 && (await title()) !== want) await wait(50);
    const got = await title();
    check(got === want, `arriving on ${site}, the panel asks "${want}" without reopening (${got || 'nothing'}, ${Date.now() - t0} ms)`);
  };
  await arrive(`${A}/home`, 'localhost');
  mkdirSync(out, { recursive: true });
  await panel.screenshot({ path: join(out, 'new-site-440.png') });
  await arrive(`${B}/home`, '127.0.0.1');
  // Back to no site, then a site again in the same tab.
  await shop.goto('about:blank');
  await wait(800);
  check((await title()) === 'Open a customer site', `a page with no site: "Open a customer site" again (${await title()})`);
  await arrive(`${A}/again`, 'localhost');

  // A new tab on a new site, switched to while the panel is open.
  const t0 = Date.now();
  await sw.evaluate(([w, url]) => chrome.tabs.create({ windowId: w, url, active: true }), [shopWindow, `${B}/other`]);
  while (Date.now() - t0 < 4000 && (await title()) !== 'Allow on 127.0.0.1?') await wait(50);
  check((await title()) === 'Allow on 127.0.0.1?', `a new tab on another site: the panel asks for it (${await title()})`);
  check(errors.length === 0, `no page errors (${errors.join('; ')})`);
} finally {
  await context.close();
  server.close();
}
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log('\nall passed');
