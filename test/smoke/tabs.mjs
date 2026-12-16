// Tab switching smoke test: two tabs on two allowed sites (localhost and 127.0.0.1) and a tab with
// no site, in one window, followed by the panel. The panel runs in a window of its own (so it is on
// screen and paints every frame) and is told the shop's window is its own. Each animation frame, the
// panel notes what it shows: which screen, which site, which page load, which rail page, the scroll.
// A switch is smooth when the panel goes from the last tab's view straight to the next tab's, with
// nothing in between (no empty screen, no "Reload", no other site's data under the new site's name),
// and each tab comes back on its own page at its own scroll.
// DY's hosts are answered here, so nothing is sent to DY. Usage: npm run build && npm run smoke:tabs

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

// ---- A test build: the shop on localhost and on 127.0.0.1 count as allowed (two sites).
const ext = mkdtempSync(join(tmpdir(), 'atomiser-ext-'));
cpSync(join(root, 'dist'), ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
manifest.host_permissions.push('http://localhost/*', 'https://localhost/*', 'http://127.0.0.1/*', 'https://127.0.0.1/*');
writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));

// Each site's pages carry its own path, so a frame can tell whose page load it shows.
const shopPage = (title, ctx) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>${title}</title>
<script>window.DY = window.DY || {}; DY.recommendationContext = ${ctx}; DY.userActiveConsent = { accepted: true };</script>
<script src="https://cdn.dynamicyield.com/api/8765432/api_dynamic.js"></script>
<script src="https://cdn.dynamicyield.com/api/8765432/api_static.js"></script>
</head><body><h1>${title}</h1><a id="next" href="/next">Next</a></body></html>`;
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/favicon.ico') return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  const sku = url.pathname.replace(/\W+/g, '-').toUpperCase();
  res.end(shopPage(url.pathname, `{ type: 'PRODUCT', data: ['SKU${sku}'] }`));
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const A = `http://localhost:${port}`;
const B = `http://127.0.0.1:${port}`;

// DY's script in miniature: cookies, a uia page view and a handful of events, so every page has
// something to show and the Log is long enough to scroll. SMOKE_EVENTS=300 makes the logs as long
// as a real site's, to see how long a switch takes then.
const staticJs = `
  document.cookie = '_dyid=-7317502948016342215; path=/; max-age=31536000';
  document.cookie = '_dyjsession=c7f1d2e9a4b85f3609e1d7c2b4a8f650; path=/; max-age=1800';
  navigator.sendBeacon('https://async-px.dynamicyield.com/uia?cnst=1&sec=8765432', JSON.stringify({ url: location.href, ctx: DY.recommendationContext }));
  for (let i = 0; i < ${Number(process.env.SMOKE_EVENTS ?? 12)}; i++) navigator.sendBeacon('https://async-px.dynamicyield.com/dpx?cnst=1', JSON.stringify({ name: 'Custom ' + i, url: location.href, props: JSON.stringify({ n: i }) }));`;

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'atomiser-profile-')), {
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
  deviceScaleFactor: 1,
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
await context.route(/^https:\/\/[^/]*(dynamicyield\.com|dy-api\.com|dy-api\.eu)\//, (route) => {
  const url = route.request().url();
  if (url.endsWith('api_dynamic.js')) return route.fulfill({ contentType: 'application/javascript', body: 'window.DY = window.DY || {};' });
  if (url.endsWith('api_static.js')) return route.fulfill({ contentType: 'application/javascript', body: staticJs });
  return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, body: '' });
});
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(sw.url()).host;
  await wait(1500);

  // ---- Three tabs in one window: site A (two page loads), site B (two), and a new tab page.
  const a = await context.newPage();
  await a.goto(`${A}/shoes/trainers`);
  await wait(1000);
  await a.click('#next');
  await a.waitForURL(/\/next$/);
  await a.goto(`${A}/shoes/boots`);
  await wait(1000);
  const b = await context.newPage();
  await b.goto(`${B}/hats/beanie`);
  await wait(1000);
  await b.goto(`${B}/hats/cap`);
  await wait(1000);
  // A second tab on site A, not followed until later.
  const c = await context.newPage();
  await c.goto(`${A}/bags/tote`);
  await wait(1000);
  const blank = await context.newPage();
  await blank.goto('about:blank');
  const ids = await sw.evaluate(async ([a, b]) => {
    const [ta] = await chrome.tabs.query({ url: `${a}/shoes/*` });
    const [tc] = await chrome.tabs.query({ url: `${a}/bags/*` });
    const [tb] = await chrome.tabs.query({ url: `${b}/*` });
    // The extension can't read about:blank's address: the blank tab is the newest of the others.
    const tn = (await chrome.tabs.query({ windowId: ta.windowId })).filter((t) => ![ta.id, tb.id, tc.id].includes(t.id)).at(-1);
    return { a: ta.id, b: tb.id, c: tc.id, blank: tn.id, window: ta.windowId, same: [tb, tc, tn].every((t) => t.windowId === ta.windowId) };
  }, [A, B]);
  check(ids.same, 'the four tabs share a window');

  // ---- The panel, in a window of its own, following the shop's window.
  const panel = await context.newPage();
  const errors = [];
  panel.on('pageerror', (e) => errors.push(String(e)));
  await panel.addInitScript((shopWindow) => {
    chrome.windows.getCurrent = () => Promise.resolve({ id: shopWindow });
    // When Chrome tells the panel another tab is active: a switch's time is counted from here.
    chrome.tabs.onActivated.addListener(() => (window.activatedAt_ = performance.now()));
    // Every frame, what the panel shows: the screen, the site, the page load, the rail page, the scroll.
    window.frames_ = [];
    // Only what's on screen counts: tabs' panels kept for later are in the page too, hidden.
    const visible = (sel) => [...document.querySelectorAll(sel)].find((el) => el.checkVisibility({ visibilityProperty: true })) ?? null;
    const look = () => {
      const shell = visible('.shell');
      const app = visible('.app');
      const main = visible('main');
      const text = (main ?? app)?.innerText ?? '';
      const f = {
        screen: shell ? 'shell' : app ? `app:${visible('.state h2')?.textContent ?? 'no card'}` : 'empty',
        // From 0.7.40 Home's title is "Home"; the site leads the line above it.
        site: (visible('main .frame-eyebrow .where, .head h1')?.textContent ?? '').trim().split(' · ')[0],
        page: (visible('nav.rail [aria-current="page"]')?.textContent ?? '').trim().replace(/\d+$/, ''),
        loads: ['/shoes/', '/hats/', '/bags/'].filter((p) => text.includes(p)).join('+'),
        waiting: /Waiting for the page/.test(text),
        y: Math.round(window.scrollY),
      };
      const sig = JSON.stringify(f);
      if (sig !== window.lastSig_) {
        window.lastSig_ = sig;
        window.frames_.push({ t: Math.round(performance.now()), ...f });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, ids.window);
  await panel.setViewportSize({ width: 440, height: 700 });
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  // Its own window, so it's on screen while the shop's tabs take turns.
  await sw.evaluate(async (u) => {
    const [t] = await chrome.tabs.query({ url: u });
    await chrome.windows.create({ tabId: t.id, focused: true, width: 440, height: 700 });
  }, `chrome-extension://${extId}/panel.html`);
  await panel.setViewportSize({ width: 440, height: 700 });
  const activate = (id) => sw.evaluate((t) => chrome.tabs.update(t, { active: true }), id);

  /** Switch to a tab, and return the frames the panel painted from the switch until it settled. */
  const took = [];
  const switchTo = async (id, settle = 1200) => {
    const from = await panel.evaluate(() => window.frames_.length);
    await activate(id);
    await wait(settle);
    const [frames, t0] = await panel.evaluate((n) => [window.frames_.slice(n - 1), window.activatedAt_], from);
    if (frames.length > 1) took.push(Math.round(frames[1].t - t0));
    if (process.env.DEBUG_IA) console.log('   ', Math.round(t0), JSON.stringify(frames.map((f) => f.t)), await panel.evaluate(() => (window.__ia ?? []).splice(0).join(' | ')));
    return frames;
  };
  const show = (frames) => frames.map((f) => `${f.screen === 'shell' ? '' : `[${f.screen}] `}${f.site || '-'} ${f.loads || 'no load'}${f.waiting ? ' (waiting)' : ''} ${f.page || ''} y${f.y}`).join(' → ');
  /** Frames between the first and the last: what flashed on the way. */
  const between = (frames) => frames.slice(1, -1);
  // A frame with two tabs' page loads, or one tab's under the other site's name.
  const stale = (f) => f.loads.includes('+') || (f.site === 'localhost' && f.loads.includes('/hats/')) || (f.site === '127.0.0.1' && f.loads !== '/hats/' && f.loads !== '');
  const rail = (name) => panel.locator('nav.rail:visible').getByRole('button', { name: new RegExp(`^${name}(,|$)`) }).click();

  // ---- 1. Home on A, then B, then A again.
  let frames = await switchTo(ids.a, 2000);
  let last = frames.at(-1);
  check(last.screen === 'shell' && last.site === 'localhost' && last.loads === '/shoes/' && last.page === 'Home', `A: Home on localhost's page load (${show([last])})`);
  frames = await switchTo(ids.b);
  console.log(`     A → B: ${show(frames)}`);
  last = frames.at(-1);
  check(last.screen === 'shell' && last.site === '127.0.0.1' && last.loads === '/hats/', `A → B: ends on B's Home (${show([last])})`);
  check(!frames.some(stale), 'A → B: no frame shows A’s page load under B’s name');
  check(between(frames).length === 0, `A → B: straight from A to B, nothing in between (${between(frames).length} frames between)`);
  frames = await switchTo(ids.a);
  console.log(`     B → A: ${show(frames)}`);
  check(!frames.some(stale) && between(frames).length === 0, `B → A: straight back, nothing in between (${between(frames).length} frames between)`);

  // ---- 2. Each tab keeps its own page and scroll.
  await rail('Log');
  await wait(400);
  const room = await panel.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  check(room > 300, `A's Log is long enough to scroll (${room}px)`);
  await panel.evaluate(() => window.scrollTo(0, 300));
  await wait(300);
  frames = await switchTo(ids.c);
  console.log(`     A (Log, y300) → C: ${show(frames)}`);
  last = frames.at(-1);
  check(last.loads === '/bags/' && last.page === 'Log' && last.y === 0, `C, first time here: the page you were on (Log), from the top (${show([last])})`);
  check(!frames.some(stale) && between(frames).length === 0, `A → C: nothing in between (${between(frames).length} frames between)`);
  frames = await switchTo(ids.b);
  console.log(`     C → B: ${show(frames)}`);
  last = frames.at(-1);
  check(last.site === '127.0.0.1' && last.loads === '/hats/' && last.page === 'Home' && last.y === 0, `B: back on the page it was on (Home), at its scroll (${show([last])})`);
  check(!frames.some(stale) && between(frames).length === 0, `C → B: nothing in between (${between(frames).length} frames between)`);
  await rail('Events');
  await wait(400);
  await panel.evaluate(() => window.scrollTo(0, 120));
  await wait(300);
  frames = await switchTo(ids.a);
  console.log(`     B (Events, y120) → A: ${show(frames)}`);
  last = frames.at(-1);
  check(last.loads === '/shoes/' && last.page === 'Log' && last.y === 300, `back on A: its Log, at its scroll (${show([last])})`);
  check(!frames.some(stale) && between(frames).length === 0, `B → A: nothing in between (${between(frames).length} frames between)`);
  frames = await switchTo(ids.b);
  last = frames.at(-1);
  const bY = await panel.evaluate(() => Math.min(120, document.documentElement.scrollHeight - window.innerHeight));
  check(last.loads === '/hats/' && last.page === 'Events' && last.y === bY, `back on B: its Events, at its scroll (${show([last])})`);

  // ---- 3. A tab with no site, and back.
  frames = await switchTo(ids.blank);
  console.log(`     B → no site: ${show(frames)}`);
  last = frames.at(-1);
  check(last.screen === 'app:Open a customer site', `no site: says to open a customer site (${show([last])})`);
  check(between(frames).length === 0, `B → no site: nothing in between (${between(frames).length} frames between)`);
  frames = await switchTo(ids.a);
  console.log(`     no site → A: ${show(frames)}`);
  last = frames.at(-1);
  check(last.loads === '/shoes/' && last.page === 'Log' && last.y === 300, `no site → A: its Log, at its scroll (${show([last])})`);
  check(!frames.some(stale) && between(frames).length === 0, `no site → A: nothing in between (${between(frames).length} frames between)`);

  // ---- 4. A new page load in A while it's in view still shows up, and the panel stays on A.
  await a.goto(`${A}/shoes/sandals`);
  await wait(1500);
  const text = (await panel.locator('main:visible').innerText()).replace(/\s+/g, ' ');
  check(text.includes('/shoes/sandals'), 'A loads another page while in view: the Log shows it');

  // ---- 5. Closing the tab in view: straight to the tab Chrome moves to, nothing in between.
  frames = await switchTo(ids.c);
  check(frames.at(-1).loads === '/bags/', `C in view (${show(frames.slice(-1))})`);
  let from = await panel.evaluate(() => window.frames_.length);
  await c.close();
  await wait(1500);
  frames = await panel.evaluate((n) => window.frames_.slice(n - 1), from);
  console.log(`     close C: ${show(frames)}`);
  check(frames.length >= 2 && frames.at(-1).loads !== '/bags/' && between(frames).length === 0, `closing C: straight to the next tab, nothing in between (${between(frames).length} frames between)`);
  const views = await panel.evaluate(() => document.querySelectorAll('.tab-view').length);
  const onScreen = await panel.evaluate(() => [...document.querySelectorAll('.tab-view')].filter((el) => el.checkVisibility({ visibilityProperty: true })).length);
  check(onScreen === 1, `one tab's panel on screen at a time (${onScreen})`);
  check(views <= 4, `closed tabs' panels go (${views} kept)`);

  // ---- 6. A tab moving to another allowed site: the panel names the new site once its state is in.
  frames = await switchTo(ids.a);
  from = await panel.evaluate(() => window.frames_.length);
  await a.goto(`${B}/hats/fedora`);
  await wait(2000);
  frames = await panel.evaluate((n) => window.frames_.slice(n - 1), from);
  console.log(`     A moves to B's site: ${show(frames)}`);
  check(frames.at(-1).loads.includes('/hats/'), `A on B's site: the Log shows the new page load (${show(frames.slice(-1))})`);
  check(!frames.some((f) => f.screen !== 'shell'), 'A on B’s site: no empty or “checking” screen on the way');

  // ---- Through it all: after the first view, never an empty panel or a screen with no card.
  const all = await panel.evaluate(() => window.frames_);
  const firstView = all.findIndex((f) => f.screen !== 'empty');
  const blanks = all.slice(firstView).filter((f) => f.screen === 'empty' || f.screen === 'app:no card');
  check(firstView >= 0 && blanks.length === 0, `never an empty panel after the first view (${blanks.length} such frames of ${all.length})`);

  console.log(`     each switch took (ms, from Chrome's switch to the next tab's first frame): ${took.join(', ')}`);

  mkdirSync(out, { recursive: true });
  await panel.screenshot({ path: join(out, 'tabs-a-log.png') });
  check(errors.length === 0, `no errors in the panel${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} finally {
  await context.close();
  server.close();
}
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log('\nall passed');
