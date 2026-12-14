// My accounts smoke test (0.7.23): sites become accounts grouped by DY section, a Go-live QA run
// gives an account its date and counts, the list orders High first, an account opens to its
// sections and runs, Open fixes lands on Go-live QA's Fixes in a new tab, and accounts can be added
// by hand and merged. Three made-up shops on .test hosts, mapped to a local server; DY's hosts are
// answered here, so nothing is sent to DY. Usage: npm run build && npm run smoke:accounts
// SMOKE_SHOTS=dir saves screenshots of the list and an account at 440 px.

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
const shotsDir = process.env.SMOKE_SHOTS ?? join(here, 'out');
const playwrightDir = process.env.PLAYWRIGHT_DIR ?? execSync('npm root -g').toString().trim();
const { chromium } = createRequire(join(playwrightDir, 'noop.js'))('playwright');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Each shop's section: the .com and .ie stores share one; the second shop has its own.
const SECTIONS = { 'www.shop-one.test': '9876543', 'www.shop-one-ie.test': '9876543', 'www.shop-two.test': '8765432' };

// ---- A test build: the shops count as allowed, as if the TAM had clicked Allow on each.
const ext = mkdtempSync(join(tmpdir(), 'atomiser-ext-'));
cpSync(join(root, 'dist'), ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
for (const s of ['shop-one.test', 'shop-one-ie.test', 'shop-two.test']) manifest.host_permissions.push(`http://*.${s}/*`, `https://*.${s}/*`);
writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));

const server = createServer((req, res) => {
  if (req.url === '/favicon.ico') return void res.writeHead(404).end();
  const host = (req.headers.host ?? '').split(':')[0];
  const section = SECTIONS[host] ?? '9000000';
  const type = req.url.startsWith('/product') ? `{ type: 'PRODUCT', data: ['sku-1'] }` : `{ type: 'HOMEPAGE' }`;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>${host}</title>
<script>window.DY = window.DY || {}; DY.recommendationContext = ${type};</script>
<script src="https://cdn.dynamicyield.com/api/${section}/api_dynamic.js"></script>
<script src="https://cdn.dynamicyield.com/api/${section}/api_static.js"></script></head><body><h1>${host}${req.url}</h1><a href="/product/1">Product</a></body></html>`);
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const url = (host, path = '/') => `http://${host}:${port}${path}`;

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'atomiser-profile-')), {
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
  deviceScaleFactor: Number(process.env.SMOKE_SCALE ?? 1),
  args: [
    `--disable-extensions-except=${ext}`,
    `--load-extension=${ext}`,
    '--no-first-run',
    '--no-proxy-server',
    '--host-rules=MAP *.test 127.0.0.1, MAP *.dynamicyield.com 127.0.0.1:9, MAP *.dy-api.com 127.0.0.1:9, MAP *.dy-api.eu 127.0.0.1:9',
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

  // The panel in a window of its own, following the shop's window (as the side panel would).
  const panel = onScreen(await context.newPage());
  const errors = [];
  panel.on('pageerror', (e) => errors.push(String(e)));
  await panel.addInitScript((w) => {
    chrome.windows.getCurrent = () => Promise.resolve({ id: w });
  }, shopWindow);
  await panel.setViewportSize({ width: 440, height: 900 });
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  await sw.evaluate(async (u) => {
    const [t] = await chrome.tabs.query({ url: u });
    await chrome.windows.create({ tabId: t.id, focused: true, width: 440, height: 900 });
  }, `chrome-extension://${extId}/panel.html`);
  await sw.evaluate((w) => chrome.windows.update(w, { focused: true }), shopWindow);
  await wait(1000);
  const text = async (sel) => ((await panel.locator(sel).first().innerText({ timeout: 2000 }).catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
  const rows = async () => (await panel.locator('.acct-row .acct-name').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
  const shot = async (name) => {
    mkdirSync(shotsDir, { recursive: true });
    await panel.screenshot({ path: join(shotsDir, `accounts-${name}.png`), fullPage: true });
  };

  // No site yet, nothing checked: the opening screen offers My accounts, empty.
  check((await text('.acct-h')) === 'My accounts' && (await text('.acct-page .card .lead')).startsWith('Accounts appear here as you check their sites'),
    `no site: My accounts on the opening screen, empty (${await text('.acct-page')})`);

  // Three stores visited: the .com and .ie share a section, the second shop has its own.
  for (const h of ['www.shop-one.test', 'www.shop-one-ie.test', 'www.shop-two.test']) {
    await shop.goto(url(h));
    await wait(700);
  }
  await wait(2600);
  const hosts = await sw.evaluate(async () => (await chrome.storage.local.get('acctHosts')).acctHosts ?? {});
  check(hosts['www.shop-one.test']?.section === '9876543' && hosts['www.shop-one-ie.test']?.section === '9876543' && hosts['www.shop-two.test']?.section === '8765432',
    `the background notes each host with the section in DY's script (${JSON.stringify(Object.fromEntries(Object.entries(hosts).map(([k, v]) => [k, v.section])))})`);

  // A Go-live QA run on the first shop, from the panel, with one fix set to High.
  await shop.goto(url('www.shop-one.test'));
  await wait(1200);
  await panel.locator("nav.rail").getByRole("button", { name: /^QA(,|$)/ }).click();
  await panel.getByRole('button', { name: 'Start as I am' }).click();
  await wait(500);
  await shop.goto(url('www.shop-one.test', '/product/1'));
  await wait(1500);
  await panel.getByRole('button', { name: 'End the journey' }).click();
  await wait(800);
  await panel.getByRole('tab', { name: /^Fixes/ }).click();
  await wait(300);
  const fixCount = await panel.locator('.fix-row').count();
  await panel.locator('.fix-row').nth(0).getByRole('button', { name: 'High' }).click();
  await wait(500);
  check(fixCount >= 2, `a QA run saved on shop-one.test with fixes (${fixCount})`);

  // Accounts in the rail: two accounts, the run's first, with its counts.
  await panel.locator('nav.rail').getByRole('button', { name: /^Accounts(,|$)/ }).click();
  await wait(800);
  const names = await rows();
  check(names.length === 2 && names[0].startsWith('shop-one.test') && names[1].startsWith('shop-two.test'), `Accounts: one per section, the validated one first (${names.join(' | ')})`);
  const first = await text('.acct-row');
  check(/Validated today/.test(first) && /High 1/.test(first) && new RegExp(`Medium ${fixCount - 1}`).test(first) && /unset/.test(first) && /\+ 1 more/.test(first),
    `the row: validated today, High 1, the rest Medium as unset, the .ie store under it (${first})`);
  check(/No QA run yet/.test(await text('.acct-row >> nth=1')), `the second shop: not validated yet (${await text('.acct-row >> nth=1')})`);
  const tiles = await panel.locator('.acct-tile b').allInnerTexts();
  check(tiles.join(',') === `1,${fixCount - 1},1`, `Where your time goes: High, Medium, No QA run (${tiles.join(',')})`);
  await panel.locator('.acct-tile').nth(2).click();
  await wait(200);
  check((await rows()).length === 1 && (await rows())[0].startsWith('shop-two.test'), `a box filters the list (${(await rows()).join(' | ')})`);
  await panel.locator('.acct-tile').nth(2).click();

  // Added by hand: shows under Not validated yet.
  await panel.getByRole('button', { name: 'Add account' }).click();
  await panel.getByLabel('Name').fill('New customer');
  await panel.getByLabel('URL').fill('www.new-customer.test');
  await panel.locator('form.acct-form').getByRole('button', { name: 'Add account' }).click();
  await wait(700);
  check((await text('.acct-page h1')) === 'New customer', `Add account opens the new account (${await text('.acct-page h1')})`);
  await panel.getByRole('button', { name: 'All accounts' }).click();
  await wait(400);
  check((await rows()).some((n) => n.startsWith('New customer')), `the new account is listed (${(await rows()).join(' | ')})`);
  await shot('list');

  // The first shop opened: one section with both stores, the run, its admin link.
  await panel.locator('.acct-row').first().locator('.acct-pick').click();
  await wait(500);
  const sections = await panel.locator('.acct-section .acct-sid').allInnerTexts();
  const hostList = await panel.locator('.acct-section .acct-host-text .acct-host').allInnerTexts();
  check(sections.join() === '9876543' && hostList.join() === 'www.shop-one.test,www.shop-one-ie.test', `the account: one section, both stores (${sections.join()} / ${hostList.join()})`);
  const admin = await panel.locator('.acct-section .acct-admin').first().getAttribute('href');
  check(admin === 'https://adm.dynamicyield.eu/bridge#/sites/9876543/features', `the section's DY admin link (${admin})`);
  check((await panel.locator('.acct-run').count()) === 1 && /Latest/.test(await text('.acct-run')), `its runs: one, the latest (${await text('.acct-run')})`);
  // Notes are kept.
  await panel.getByRole('textbox', { name: 'Notes' }).fill('Re-test after the sprint.');
  await panel.getByRole('textbox', { name: 'Go-live' }).click();
  await wait(500);
  const store = await sw.evaluate(async () => (await chrome.storage.local.get('accounts')).accounts ?? {});
  check(store['sec:9876543']?.notes === 'Re-test after the sprint.', `notes kept for the account (${JSON.stringify(store['sec:9876543'] ?? null)})`);
  await shot('account');

  // Open fixes: the site in a new tab, the panel on Go-live QA's Fixes for that run.
  const before = (await sw.evaluate(() => chrome.tabs.query({}))).length;
  await panel.getByRole('button', { name: 'Open fixes' }).click();
  await wait(2500);
  const tabs = await sw.evaluate(() => chrome.tabs.query({}));
  const fixesTab = await panel.getByRole('tab', { name: /^Fixes/ }).getAttribute('aria-selected').catch(() => null);
  check(tabs.length === before + 1 && tabs.some((t) => (t.url ?? '').startsWith(url('www.shop-one.test'))) && fixesTab === 'true',
    `Open fixes: a new tab on the store, the panel on QA's Fixes (${tabs.length - before} new, Fixes ${fixesTab})`);

  // Merge the second shop into the first: one account left with two sections.
  await panel.locator('nav.rail').getByRole('button', { name: /^Accounts(,|$)/ }).click();
  await wait(600);
  await panel.locator('.acct-row', { hasText: 'shop-two.test' }).locator('.acct-pick').click();
  await wait(400);
  await panel.getByRole('button', { name: 'Merge into another account' }).click();
  await panel.locator('form.acct-form select').selectOption({ label: 'shop-one.test' });
  await panel.getByRole('button', { name: 'Merge', exact: true }).click();
  await wait(800);
  const merged = await rows();
  check(merged.length === 2 && !merged.some((n) => n.startsWith('shop-two.test')), `merged: shop-two.test is gone from the list (${merged.join(' | ')})`);
  await panel.locator('.acct-row').first().locator('.acct-pick').click();
  await wait(400);
  const sections2 = await panel.locator('.acct-section .acct-sid').allInnerTexts();
  check(sections2.join() === '9876543,8765432', `the merged account holds both sections (${sections2.join()})`);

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
