// Earlier visits smoke test: browses a stand-in shop on localhost in one tab, then checks from the
// panel in another tab that the first tab's journey was kept while it was open, ended when the tab
// closed, opens like a saved log from Home, ends with New visitor (which also removes the cookies
// from the tab's cookie store), ends when the tab moves to another allowed site, is closed as
// "restarted" when Chrome starts again, and can be deleted one by one or all at once.
// Incognito windows can't be opened by Playwright, so the incognito parts (the window's own cookie
// store, a run's incognito window) are covered by the same code paths in a normal window.
// DY's hosts are answered here, so nothing is sent to DY. Usage: npm run build && npm run smoke:visits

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
const SAVE_WAIT = 11_500;

// ---- A test build: the shop on localhost and on 127.0.0.1 count as allowed (two sites).
const ext = mkdtempSync(join(tmpdir(), 'atomiser-ext-'));
cpSync(join(root, 'dist'), ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('http://localhost/*', 'https://localhost/*', 'http://127.0.0.1/*', 'https://127.0.0.1/*');
writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));

const shopPage = (title, ctx) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>${title}</title>
<script>window.DY = window.DY || {}; DY.recommendationContext = ${ctx};</script>
<script src="https://cdn.dynamicyield.com/api/8765432/api_dynamic.js"></script>
<script src="https://cdn.dynamicyield.com/api/8765432/api_static.js"></script>
</head><body><h1>${title}</h1><a id="to-p1" href="/p/1">Product</a></body></html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/favicon.ico') return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (url.pathname === '/p/1') return void res.end(shopPage('Linen shirt', "{ type: 'PRODUCT', data: ['SKU-101'] }"));
  res.end(shopPage('Outdoor shop', "{ type: 'HOMEPAGE' }"));
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const SITE = `http://localhost:${port}`;
const OTHER = `http://127.0.0.1:${port}`;

// DY's script in miniature: the visitor's ID in a cookie, and a uia page view.
const staticJs = `
  let id = (document.cookie.match(/(?:^|; )_dyid=([^;]+)/) || [])[1];
  if (!id) id = '-' + String(Math.floor(1e15 + Math.random() * 8e15)) + '421';
  document.cookie = '_dyid=' + id + '; path=/; max-age=31536000';
  navigator.sendBeacon('https://async-px.dynamicyield.com/uia?cnst=1&sec=8765432', JSON.stringify({ url: location.href, ctx: DY.recommendationContext }));`;

const profile = mkdtempSync(join(tmpdir(), 'atomiser-profile-'));
const launch = async () => {
  const ctx = await chromium.launchPersistentContext(profile, {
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
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
    ],
  });
  await ctx.route(/^https:\/\/[^/]*(dynamicyield\.com|dy-api\.com|dy-api\.eu)\//, (route) => {
    const url = route.request().url();
    if (url.endsWith('api_dynamic.js')) return route.fulfill({ contentType: 'application/javascript', body: 'window.DY = window.DY || {};' });
    if (url.endsWith('api_static.js')) return route.fulfill({ contentType: 'application/javascript', body: staticJs });
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, body: '' });
  });
  return ctx;
};
let context = await launch();
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

try {
  let sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(sw.url()).host;
  await wait(1500);
  const local = (key) => sw.evaluate((k) => chrome.storage.local.get(k).then((r) => r[k] ?? null), key);
  const index = async (site = 'localhost') => (await local(`visits:${site}`))?.visits ?? [];

  // ---- 1. A journey in tab A: two page loads.
  const a = await context.newPage();
  await a.goto(`${SITE}/`);
  await wait(1200);
  await a.click('#to-p1');
  await a.waitForURL(/\/p\/1$/);
  await wait(SAVE_WAIT);
  let visits = await index();
  check(visits.length === 1 && !visits[0].endedBy && visits[0].pages === 2, `kept while the tab is open: one visit, still open, 2 page loads (${JSON.stringify(visits.map((v) => [v.pages, v.endedBy ?? 'open']))})`);
  check(visits[0]?.incognito === false && /^\d+-\d+$/.test(visits[0]?.id ?? ''), 'the visit says whether it was incognito, and has its ID');
  const firstId = visits[0]?.id;

  // ---- 2. The panel, following tab B on the same site.
  const b = await context.newPage();
  await b.goto(`${SITE}/`);
  await wait(1200);
  const panel = onScreen(await context.newPage());
  const errors = [];
  panel.on('pageerror', (e) => errors.push(String(e)));
  await panel.addInitScript(() => {
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'visible', configurable: true });
    Object.defineProperty(Document.prototype, 'hidden', { get: () => false, configurable: true });
  });
  await panel.setViewportSize({ width: 440, height: 1100 });
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  const tabB = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: `${u}/` })).at(-1)?.id, SITE);
  const windowId = await panel.evaluate(() => chrome.windows.getCurrent().then((w) => w.id));
  await sw.evaluate(async ([id, win]) => {
    if ((await chrome.tabs.get(id)).windowId !== win) await chrome.tabs.move(id, { windowId: win, index: -1 });
    await chrome.tabs.update(id, { active: true });
  }, [tabB, windowId]);
  await wait(1500);
  const main = async () => (await panel.locator('main').innerText()).replace(/\s+/g, ' ');
  const block = () => panel.locator('section[aria-label="Earlier visits"]');
  // On Home the visits wait behind one line (0.7.25): open it, as a reader would, before reading.
  const unfold = async (b) => {
    const fold = b.locator('details');
    if ((await fold.count()) && !(await fold.evaluate((el) => el.open))) await fold.locator('summary').click();
  };
  const folded = (await block().locator('summary').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(/^Earlier visits 1 kept$/.test(folded) && !(await block().locator('details').evaluate((el) => el.open).catch(() => true)), `Home: earlier visits wait behind one line (${folded})`);
  await unfold(block());
  let text = await block().innerText().catch(() => '');
  if (!text) console.log('panel shows:', (await panel.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 400));
  check(/Open/.test(text) && /2 page loads/.test(text), `Home: tab A’s visit, still open there (${text.replace(/\s+/g, ' ').slice(0, 160)})`);
  check((await block().getByRole('button', { name: /^Delete the visit/ }).count()) === 0, 'Home: a visit still open has no Delete');

  // ---- 3. Tab A closes: its visit ends, and the tab's own copy goes.
  const tabA = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: `${u}/p/1` }))[0]?.id, SITE);
  await a.close();
  await wait(1500);
  visits = await index();
  const closed = visits.find((v) => v.id === firstId);
  check(closed?.endedBy === 'tab-closed', `tab closed: the visit ended (${closed?.endedBy})`);
  const kept = await local(`visit:${firstId}`);
  check(Array.isArray(kept) && kept.filter((e) => e.k === 'page').length === 2 && kept.some((e) => e.k === 'dy' && e.kind === 'pageview'), `tab closed: its whole journey is kept (${kept?.length} entries)`);
  const sessionLog = await sw.evaluate((id) => chrome.storage.session.get(`log:${id}`).then((r) => r[`log:${id}`] ?? null), tabA);
  check(sessionLog === null, 'tab closed: the tab’s own log is gone, as before');
  await wait(500);
  await unfold(block());
  text = (await block().innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(text.includes('Tab closed') && text.includes('2 page loads'), `Home: the visit shows how it ended (${text.slice(0, 200)})`);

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
  await unfold(block());
  await block().scrollIntoViewIfNeeded();
  await shots('visits-home');

  // ---- 4. Open it: every page reads the visit, under a banner, until Close.
  await block().getByRole('button', { name: /^Open the visit/ }).first().click();
  await wait(800);
  const banner = (await panel.locator('section[aria-label="Opened file"]').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check(/^Visit Close \d+ \w+ \d{4}, \d\d:\d\d.* · 2 page loads · \d+ DY requests · Tab closed · kept by Implementation Atomiser \d+\.\d+/.test(banner), `opened: the banner names the visit (${banner.slice(0, 200)})`);
  text = await main();
  check(text.includes('Visit') && /HOMEPAGE|PRODUCT/.test(text), `opened: Home reads the visit (${text.slice(0, 160)})`);
  await shots('visits-opened');
  await panel.locator('nav.rail').getByRole('button', { name: 'Log', exact: true }).click();
  await wait(300);
  text = await main();
  check(/\/p\/1/.test(text), 'opened: the Log has the visit’s pages');
  await panel.getByRole('button', { name: 'Close' }).first().click();
  await wait(500);
  check((await panel.locator('section[aria-label="Opened file"]').count()) === 0, 'Close: back to the live tab');

  // ---- 5. New visitor on tab B: its visit so far ends, and the cookie goes from the tab's store.
  await panel.locator('nav.rail').getByRole('button', { name: /^Home/ }).click();
  await wait(300);
  const bLog = await sw.evaluate((id) => chrome.storage.session.get(`log:${id}`).then((r) => r[`log:${id}`] ?? []), tabB);
  check(bLog.length > 0, 'tab B has a log of its own');
  const cookieBefore = await sw.evaluate(async (u) => (await chrome.cookies.getAll({ url: u })).map((c) => c.name), SITE);
  check(cookieBefore.includes('_dyid'), `tab B’s visitor has a _dyid (${cookieBefore.join(', ')})`);
  // New visitor lives in Home's header from 0.7.8.
  await panel.locator('nav.rail').getByRole('button', { name: /^Home/ }).click();
  await wait(400);
  await panel.getByRole('button', { name: /^New visitor/ }).click();
  await wait(300);
  await panel.getByRole('button', { name: 'Clear and reload' }).click();
  await wait(5000);
  visits = await index();
  const nv = visits.find((v) => v.tabId === tabB && v.endedBy === 'new-visitor');
  check(!!nv && nv.pages === 1, `New visitor: tab B’s visit so far ended with it (${JSON.stringify(visits.map((v) => [v.tabId, v.pages, v.endedBy ?? 'open']))})`);
  const sentAfter = await sw.evaluate((id) => chrome.storage.session.get(`log:${id}`).then((r) => (r[`log:${id}`] ?? []).filter((e) => e.k === 'page').map((e) => e.sentDyCookies)), tabB);
  check(sentAfter.length >= 1 && !sentAfter[0].includes('_dyid'), `New visitor: the next page sent no _dyid (${JSON.stringify(sentAfter)})`);

  // ---- 6. Tab B moves to another allowed site: the visit on localhost ends there.
  await b.goto(`${OTHER}/`);
  await wait(SAVE_WAIT);
  visits = await index();
  const left = visits.find((v) => v.tabId === tabB && v.endedBy === 'left-site');
  check(!!left, `moved to another site: the localhost visit ended (${JSON.stringify(visits.map((v) => [v.tabId, v.pages, v.endedBy ?? 'open']))})`);
  const otherVisits = await index('127.0.0.1');
  check(otherVisits.length === 1 && !otherVisits[0].endedBy, `moved to another site: a visit opened there (${otherVisits.length})`);

  // ---- 7. Chrome starts again: visits still open then are closed.
  // Chrome closes and opens again with the same profile: session storage is gone, local storage stays.
  await context.close();
  context = await launch();
  sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  await wait(2500);
  const restarted = await index('127.0.0.1');
  check(restarted[0]?.endedBy === 'restart', `restart: the visit open then is closed, as last written (${restarted[0]?.endedBy})`);
  check((await local('openVisits'))?.length === 0, 'restart: nothing left marked open');
  const kept2 = await local(`visit:${restarted[0]?.id}`);
  check(Array.isArray(kept2) && kept2.length > 0, 'restart: its journey is still there');

  // ---- 8. Deleting: one, then all, with a question first.
  const panel2 = onScreen(await context.newPage());
  panel2.on('pageerror', (e) => errors.push(String(e)));
  await panel2.addInitScript(() => {
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => 'visible', configurable: true });
    Object.defineProperty(Document.prototype, 'hidden', { get: () => false, configurable: true });
  });
  await panel2.setViewportSize({ width: 440, height: 1100 });
  await panel2.goto(`chrome-extension://${extId}/panel.html`);
  const c = await context.newPage();
  await c.goto(`${SITE}/`);
  await wait(1200);
  const tabC = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: `${u}/` })).at(-1)?.id, SITE);
  const win2 = await panel2.evaluate(() => chrome.windows.getCurrent().then((w) => w.id));
  await sw.evaluate(async ([id, win]) => {
    if ((await chrome.tabs.get(id)).windowId !== win) await chrome.tabs.move(id, { windowId: win, index: -1 });
    await chrome.tabs.update(id, { active: true });
  }, [tabC, win2]);
  await wait(1500);
  const block2 = () => panel2.locator('section[aria-label="Earlier visits"]');
  const before = (await index()).filter((v) => v.endedBy).length;
  check(before === 3, `three ended visits on localhost before deleting (${before})`);
  await unfold(block2());
  await block2().getByRole('button', { name: /^Delete the visit/ }).first().click();
  await wait(800);
  visits = await index();
  check(visits.filter((v) => v.endedBy).length === 2, 'Delete: one visit gone');
  await block2().getByRole('button', { name: 'Delete all' }).click();
  await wait(200);
  text = (await block2().innerText()).replace(/\s+/g, ' ');
  check(text.includes('Delete all 2 visits on localhost?'), `Delete all: asks first (${text.slice(-120)})`);
  await block2().getByRole('button', { name: 'Delete', exact: true }).click();
  await wait(800);
  visits = await index();
  check(visits.every((v) => !v.endedBy), `Delete all: every ended visit gone (${visits.length} left, open ones only)`);
  const leftovers = await sw.evaluate(() => chrome.storage.local.get(null).then((all) => Object.keys(all).filter((k) => k.startsWith('visit:'))));
  const live = new Set([...(await index()), ...(await index('127.0.0.1'))].map((v) => `visit:${v.id}`));
  check(leftovers.every((k) => live.has(k)), `Delete: no journey left behind without its visit (${leftovers.filter((k) => !live.has(k)).join(', ')})`);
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
console.log('\nall earlier-visit checks passed');
