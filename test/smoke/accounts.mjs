// My accounts smoke test (0.7.23): sites become accounts grouped by DY section, a Go-live QA run
// gives an account its date and counts, the list orders High first, an account opens to its
// sections and runs, Open fixes lands on Go-live QA's Fixes in a new tab, and accounts can be added
// by hand and merged. From 0.7.26: a new account is asked about once (under New, and as one line on
// Home), a matching site joins its account with one tap and Undo, a colleague's account goes to For
// colleagues, Add a site and Move out. Made-up shops on .test and .example hosts, mapped to a local
// server; DY's hosts are answered here, so nothing is sent to DY. Usage: npm run build && npm run smoke:accounts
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
const SECTIONS = {
  'www.shop-one.test': '9876543',
  'www.shop-one-ie.test': '9876543',
  'www.shop-two.test': '8765432',
  // 0.7.26: the same shop on another domain (a name match), and a colleague's shop.
  'www.shop-one.example': '9876550',
  'www.shop-three.test': '7654321',
};

// ---- A test build: the shops count as allowed, as if the TAM had clicked Allow on each.
const ext = mkdtempSync(join(tmpdir(), 'atomiser-ext-'));
cpSync(join(root, 'dist'), ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
for (const s of ['shop-one.test', 'shop-one-ie.test', 'shop-two.test', 'shop-one.example', 'shop-three.test']) manifest.host_permissions.push(`http://*.${s}/*`, `https://*.${s}/*`);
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
    // The side panel is always drawn while open; here it sits in a background tab, so keep it drawn
    // (0.7.40: folds and live updates move with transitions that only run while drawn).
    '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--no-proxy-server',
    '--host-rules=MAP *.test 127.0.0.1, MAP *.example 127.0.0.1, MAP *.dynamicyield.com 127.0.0.1:9, MAP *.dy-api.com 127.0.0.1:9, MAP *.dy-api.eu 127.0.0.1:9',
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
  // A fix opens to show its priority (0.7.3); open the first one when it isn't already.
  if (!(await panel.locator('.fix-row').nth(0).getByRole('button', { name: 'High' }).count())) await panel.locator('.fix-row').nth(0).locator('button').first().click();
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
  // Back to the shop's own tab: the panel follows it again.
  const opened = context.pages().reverse().find((p) => p !== shop && p !== panel && p.url().startsWith(url('www.shop-one.test')));
  if (opened) await opened.close();
  await shop.bringToFront();
  await wait(1200);

  // Merge the second shop into the first: one account left with two sections.
  await panel.locator('nav.rail').getByRole('button', { name: /^Accounts(,|$)/ }).click();
  await wait(600);
  if (await panel.getByRole('button', { name: 'All accounts' }).count()) await panel.getByRole('button', { name: 'All accounts' }).click();
  await wait(300);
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

  // ---- 0.7.26: whose each account is ------------------------------------------------------------
  const accountsStore = () => sw.evaluate(async () => (await chrome.storage.local.get('accounts')).accounts ?? {});
  const askFrom = await sw.evaluate(async () => (await chrome.storage.local.get('acctAskFrom')).acctAskFrom);
  check(typeof askFrom === 'number', `the background notes when asking began (${askFrom})`);
  // Every shop was first seen after that: shop-one is still New (merged, but not answered).
  await panel.getByRole('button', { name: 'All accounts' }).click();
  await wait(400);
  const newNames = (await panel.locator('.acct-new .acct-name').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  check(newNames.length === 1 && newNames[0].startsWith('shop-one.test'), `New · is it yours? lists the unanswered account (${newNames.join(' | ')})`);
  await shot('new');
  await panel.locator('.acct-new').first().getByRole('button', { name: 'Mine', exact: true }).click();
  await wait(700);
  if (process.env.SMOKE_DEBUG) await shot('debug-mine');
  check((await panel.locator('.acct-new').count()) === 0 && /Kept as your account/.test(await text('.acct-line--done')), `Mine: off the New list, with Undo (${await text('.acct-line--done')})`);
  check((await accountsStore())['sec:9876543']?.owner === 'mine', 'Mine is kept on the account');

  // The same shop on another domain: Home asks in one line, Part of shop-one.test?, and Add joins it.
  await shop.goto(url('www.shop-one.example'));
  await wait(2800);
  await panel.locator('nav.rail').getByRole('button', { name: /^Home(,|$)/ }).click();
  await wait(800);
  const line = await text('.acct-line');
  check(/Part of shop-one\.test\?/.test(line) && (await panel.locator('.acct-line').getByRole('button', { name: 'Add', exact: true }).count()) === 1,
    `Home: one line offering the matching account (${line})`);
  const lineBox = await panel.locator('.acct-line').boundingBox();
  check(lineBox && lineBox.height < 50, `the line is one line high (${lineBox?.height})`);
  await shot('home-line');
  await panel.locator('.acct-line').getByRole('button', { name: 'Add', exact: true }).click();
  await wait(700);
  check(/Added to shop-one\.test/.test(await text('.acct-line--done')) && (await accountsStore())['sec:9876543']?.sections?.includes('9876550'),
    `Add: the new section joins shop-one.test (${await text('.acct-line--done')})`);
  await panel.locator('.acct-line--done').getByRole('button', { name: 'Undo' }).click();
  await wait(900);
  check(!(await accountsStore())['sec:9876543']?.sections?.includes('9876550') && /Part of shop-one\.test\?/.test(await text('.acct-line')),
    `Undo: the section is its own again, and asked about again (${await text('.acct-line')})`);

  // A colleague's shop: More, A colleague's, a name.
  await shop.goto(url('www.shop-three.test'));
  await wait(2800);
  check(/New site www\.shop-three\.test/.test(await text('.acct-line')), `Home: a new site with no match (${await text('.acct-line')})`);
  await panel.locator('.acct-line').getByRole('button', { name: 'More' }).click();
  await panel.locator('.acct-line').getByRole('button', { name: 'A colleague’s' }).click();
  await panel.locator('.acct-line').getByPlaceholder('A colleague’s name').fill('Priya');
  await panel.locator('.acct-line').getByRole('button', { name: 'Save' }).click();
  await wait(700);
  check(/Logged for Priya/.test(await text('.acct-line--done')), `A colleague's: logged with the name (${await text('.acct-line--done')})`);
  const st3 = (await accountsStore())['sec:7654321'];
  check(st3?.owner === 'colleague' && st3?.colleague === 'Priya', `kept as Priya's (${JSON.stringify(st3)})`);

  // Accounts: two tabs; the colleague's shop only under For colleagues, out of the totals.
  await panel.locator('nav.rail').getByRole('button', { name: /^Accounts(,|$)/ }).click();
  await wait(600);
  const tabsText = (await panel.locator('.acct-tabs [role=tab]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  check(tabsText.length === 2 && /^Mine \d+$/.test(tabsText[0]) && tabsText[1] === 'For colleagues 1', `Mine and For colleagues tabs (${tabsText.join(' | ')})`);
  check(!(await rows()).some((n) => n.startsWith('shop-three.test')), `Mine leaves the colleague's shop out (${(await rows()).join(' | ')})`);
  await panel.locator('.acct-tabs').getByRole('tab', { name: /^For colleagues/ }).click();
  await wait(300);
  const theirs = await text('.acct-row');
  check(/shop-three\.test/.test(theirs) && /for Priya/.test(theirs), `For colleagues: the shop, for Priya (${theirs})`);
  await shot('colleagues');
  await panel.locator('.acct-tabs').getByRole('tab', { name: /^Mine/ }).click();
  await wait(300);

  // Add a site: the matching shop is suggested first; then Move out makes it its own again.
  await panel.locator('.acct-row', { hasText: 'shop-one.test' }).first().locator('.acct-pick').click();
  await wait(400);
  await panel.getByRole('button', { name: '+ Add a site' }).click();
  await wait(300);
  const firstPick = await text('.acct-addsite .acct-hosts li');
  check(/shop-one\.example/.test(firstPick) && /Same name/.test(firstPick), `Add a site: the same-name shop first (${firstPick})`);
  await shot('addsite');
  await panel.locator('.acct-addsite .acct-hosts li').first().getByRole('button', { name: 'Add' }).click();
  await wait(800);
  const sections3 = await panel.locator('.acct-section .acct-sid').allInnerTexts();
  check(sections3.includes('9876550') && (await panel.getByRole('button', { name: 'Move out of this account' }).count()) >= 2,
    `added: three sections, the joined ones can move out (${sections3.join()})`);
  await panel.locator('.acct-section', { hasText: '9876550' }).getByRole('button', { name: 'Move out of this account' }).click();
  await wait(800);
  const after = await accountsStore();
  check(!after['sec:9876543']?.sections?.includes('9876550') && after['sec:9876550']?.owner === 'mine', `Move out: its own account again, kept as yours (${JSON.stringify(after['sec:9876550'])})`);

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
