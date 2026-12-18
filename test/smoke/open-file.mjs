// Open-a-file smoke test. With no site open, the panel offers "Or open a HAR or a saved log". A HAR
// of the stand-in shop opens from Choose a file: the banner names it, every page reads it, the rail
// keeps Open, and a copied note says which file it came from. Download log
// saves it as an Atomiser log, which opens again when dropped on the panel and reads the same. A
// file that isn't a HAR says why, and Close goes back to the tab. The developers' guide downloads
// as a PDF and an image, and a HAR saved without cookies offers it in its banner. Nothing here reaches DY: the
// panel only reads the file, and DY's hosts lead nowhere in this browser.
// Usage: npm run build && npm run smoke:file [-- <a HAR>]
// Without a HAR it first runs the main smoke with SMOKE_HAR to record one (about a minute).

import { execFileSync, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onScreen } from './on-screen.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(here, 'out');
const playwrightDir = process.env.PLAYWRIGHT_DIR ?? execSync('npm root -g').toString().trim();
const { chromium } = createRequire(join(playwrightDir, 'noop.js'))('playwright');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const version = JSON.parse(readFileSync(join(root, 'dist', 'manifest.json'), 'utf8')).version;

// ---- The HAR: given, or recorded by the main smoke.
const scratch = mkdtempSync(join(tmpdir(), 'atomiser-file-'));
let har = process.argv[2];
if (!har) {
  har = join(scratch, 'shop.har');
  console.log('Recording a HAR of the stand-in shop with the main smoke…');
  execFileSync(process.execPath, [join(here, 'run.mjs')], { env: { ...process.env, SMOKE_HAR: har }, stdio: ['ignore', 'ignore', 'inherit'] });
}
if (!existsSync(har)) throw new Error(`No HAR at ${har}`);
const harName = basename(har);

const ext = mkdtempSync(join(tmpdir(), 'atomiser-ext-'));
cpSync(join(root, 'dist'), ext, { recursive: true });

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'atomiser-profile-')), {
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
  deviceScaleFactor: 2,
  acceptDownloads: true,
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
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

try {
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(sw.url()).host;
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
  // The panel follows the tab it's in: an extension page, so no site is open.
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  await wait(800);
  mkdirSync(out, { recursive: true });
  const shots = async (name) => {
    for (const width of [440, 360]) {
      await panel.setViewportSize({ width, height: 1100 });
      await panel.evaluate(() => window.scrollTo(0, 0));
      await wait(200);
      const overflow = await panel.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(overflow <= 0, `${name} fits ${width}px without sideways scrolling${overflow > 0 ? ` (${overflow}px too wide)` : ''}`);
      await panel.screenshot({ path: join(out, `${name}-${width}.png`), fullPage: true });
    }
    await panel.setViewportSize({ width: 440, height: 1100 });
  };
  const flat = async (sel) => (await panel.locator(sel).first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  const input = panel.locator('input[type=file][accept^=".har"]');

  // ---- 1. No site open: the open card.
  let text = await flat('body');
  // innerText follows the stylesheet, which sets small headings in capitals.
  check(text.includes('Open a customer site') && text.includes('Or open a HAR or a saved log') && /Recording a HAR/i.test(text) && text.includes('Allow to generate HAR with sensitive data'),
    'no site: the card to open a HAR or a saved log, with how to record a HAR');
  check((await panel.getByRole('button', { name: 'Choose a file' }).count()) === 1 && (await input.getAttribute('accept')) === '.har,.json,.zip,application/json,application/zip', 'no site: Choose a file, for .har, .json and report packs');
  // The opening screen's animation: one canvas of a fixed size, painted from its first frame, and moving.
  const painted = () => panel.evaluate(() => {
    const c = document.querySelector('.hero canvas.atomise:not(.tab-view--kept *)');
    if (!c) return null;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0, sum = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) { n++; sum += d[i - 3] + d[i - 2] * 3 + d[i - 1] * 7 + i % 9973; }
    return { n, sum, box: c.getBoundingClientRect().width };
  });
  const frameA = await painted();
  await wait(2600);
  const frameB = await painted();
  check(frameA && frameA.n > 500 && frameA.box === 160, 'no site: the atomise animation is drawn, 160 px wide');
  check(frameB && frameB.sum !== frameA?.sum && frameB.box === 160, 'no site: it moves, and its box stays the same size');
  // A click on the logo plays the layers loop once over it, then the still logo is back.
  const logo = panel.locator('.logo-btn:not(.tab-view--kept *)');
  const logoBox = await logo.boundingBox();
  await logo.click();
  await wait(1500);
  const playing = await logo.evaluate((b) => {
    const c = b.querySelector('canvas.atomise');
    const r = c?.getBoundingClientRect();
    const l = b.getBoundingClientRect();
    return { canvas: !!c, hidden: getComputedStyle(b.querySelector('.logo')).visibility === 'hidden', centred: !!r && Math.abs(r.left + r.width / 2 - (l.left + l.width / 2)) < 0.01 && Math.abs(r.top + r.height / 2 - (l.top + l.height / 2)) < 0.01 && r.width === 54 };
  });
  check(playing.canvas && playing.hidden && playing.centred, 'logo: a click plays the animation over it, centred, 54 px');
  await shots('logo-playing');
  await wait(4200);
  const after = await logo.evaluate((b) => ({ canvas: !!b.querySelector('canvas'), shown: getComputedStyle(b.querySelector('.logo')).visibility === 'visible' }));
  const boxAfter = await logo.boundingBox();
  check(!after.canvas && after.shown && boxAfter.x === logoBox.x && boxAfter.y === logoBox.y && boxAfter.width === 32, 'logo: after one loop the still logo is back, where it was');
  await shots('file-open');

  // The developers' guide, shipped in the extension.
  check((await flat('.guide')).includes('Guide for the site’s developers'), 'no site: the guide for the site’s developers');
  for (const [label, name, magic] of [['PDF', 'How to record a HAR file.pdf', '%PDF-'], ['Image', 'How to record a HAR file.png', '\x89PNG']]) {
    const got = panel.waitForEvent('download');
    await panel.locator('.guide').getByRole('link', { name: label }).click();
    const d = await got;
    const path = join(scratch, d.suggestedFilename());
    await d.saveAs(path);
    const head = readFileSync(path).subarray(0, 5).toString('latin1');
    const size = readFileSync(path).length;
    check(d.suggestedFilename() === name && head.startsWith(magic) && size > 50_000, `the guide downloads as ${name} (${d.suggestedFilename()}, ${Math.round(size / 1024)} KB)`);
  }

  // ---- 2. A file that isn't a HAR says why, and opens nothing.
  await input.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a HAR') });
  await panel.locator('.file-notice').waitFor({ timeout: 5000 });
  text = await flat('.file-notice');
  check(text.startsWith('Couldn’t open notes.txt.') && text.includes('isn’t JSON') && (await panel.locator('.file-banner').count()) === 0, `a file that isn't JSON says so (${text})`);
  await input.setInputFiles({ name: 'other.json', mimeType: 'application/json', buffer: Buffer.from('{"hello": 1}') });
  await wait(300);
  text = await flat('.file-notice');
  check(text.includes('neither a HAR nor a log the Atomiser saved'), `JSON that's neither a HAR nor a saved log says so (${text})`);
  await panel.locator('.file-notice').getByRole('button', { name: 'Dismiss' }).click();
  check((await panel.locator('.file-notice').count()) === 0, 'the notice closes');

  // ---- 3. The HAR, from Choose a file.
  const chooser = panel.waitForEvent('filechooser');
  await panel.getByRole('button', { name: 'Choose a file' }).click();
  await (await chooser).setFiles(har);
  await panel.locator('.file-banner').waitFor({ timeout: 20000 });
  const banner = await flat('.file-banner');
  check(banner.startsWith(`${harName} Close`) && /HAR saved by Playwright [\d.]+ · \d+ \w+ \d{4}, \d\d:\d\d( to \d\d:\d\d)? · \d+ page loads · \d+ DY requests/.test(banner),
    `banner: the file's name, who saved it, when, page loads and DY requests (${banner})`);
  check((await panel.locator('.file-warn').count()) === 0, 'banner: no warning for a HAR saved with cookies and content');
  const rail = await flat('nav.rail');
  check(/^Home (QA|\d+\/\d+) Setup Context Events API Experiences Identity Errors Log Usage Open Wrong\?$/.test(rail) && !rail.includes('Re-check'), `rail: the pages, Log, Usage, Open and Wrong?, without Re-check (${rail})`);
  check((await panel.locator('.logo-file').count()) === 1 && (await panel.locator('.live-dot').count()) === 0, 'rail: the logo carries the file badge, not the live dot');
  check((await panel.locator('main h1').first().innerText()) === 'Home' && (await flat('main .frame-eyebrow')).startsWith('localhost') && (await flat('.file-pill')) === 'HAR', 'Home: the site from the HAR, marked HAR');
  // Home from 0.7.25: four implementation answers, the verdict, and this page a line each.
  const answers = async () => [
    ...(await panel.locator('.home-tiles .home-tile').evaluateAll((els) => els.map((el) => `${el.querySelector('.home-label')?.textContent}: ${el.querySelector('.home-value')?.textContent}`))),
    `Verdict: ${(await panel.locator('.home-verdict').innerText()).replace(/\s+/g, ' ')}`,
    ...(await panel.locator('.home-lines .home-line').evaluateAll((els) => els.map((el) => `${el.querySelector('.home-line-topic')?.textContent}: ${el.querySelector('.home-line-value')?.textContent} (${el.className.replace(/.*home-line--/, '')})`))),
  ];
  const harAnswers = await answers();
  const harUnder = await panel.locator('.home-tiles .home-tile').evaluateAll((els) => Object.fromEntries(els.map((el) => [el.dataset.tile, el.querySelector('.home-under')?.textContent.trim()])));
  check(harAnswers.length === 10 && harAnswers[0] === 'DY scripts: Loaded' && harAnswers[1] === 'Type: Hybrid' && harAnswers[4] === 'Verdict: DY is tracking this visitor' && harAnswers[5].startsWith('Context: '),
    `Home: the implementation and this page, read from the HAR (${harAnswers.join(' | ')})`);
  // What ran inside the page isn't in a HAR: Active Consent says so. The visitor's consent is in
  // the API calls since the shop sends active_consent_accepted (0.7.39, N2), so it's known.
  check(harAnswers[2] === 'Active Consent: Not known' && harUnder['active-consent'] === 'Not in a HAR' && harAnswers[3] === 'Visitor consent: Accepted' && /^accepted\s*true$/.test(harUnder.visitor ?? ''),
    `Home: consent isn't in a HAR, and says so (${harAnswers.slice(2, 4).join(' | ')} | ${JSON.stringify(harUnder)})`);
  check(!(await panel.locator('section[aria-label="Go-live QA"]').count()) && !(await panel.locator('.home-account').count()), 'Home from a file: no account line or Go-live QA card, which belong to the live tab');
  text = await flat('main');
  check(/Not in a HAR/i.test(text) && text.includes('Console errors from DY’s scripts') && text.includes('Read from the file in this browser. Nothing leaves it.'), 'Home: what a HAR leaves out, and that nothing leaves the browser');
  await shots('file-home');

  const openPage = async (name) => {
    await panel.locator('nav.rail').getByRole('button', { name: new RegExp(`^${name}(,|$)`) }).click();
    await wait(250);
    return flat('main');
  };
  text = await openPage('QA');
  check(text.includes(`${harName} ·`) && text.includes('The journey in this file, step by step.') && (await panel.getByRole('button', { name: 'End the journey' }).count()) === 0, 'QA: the journey in the file, with no End button');
  check(text.includes('A HAR can’t show DY.userActiveConsent'), 'QA: the consent step needs the live site');
  check(/^\d+\/\d+$/.test(await flat('nav.rail .rail-qa')), `QA: the rail shows the steps passed (${await flat('nav.rail .rail-qa')})`);
  await shots('file-qa');
  text = await openPage('Setup');
  check(text.includes('Setup') && !text.includes('Waiting for the page to load'), 'Setup reads the HAR');
  text = await openPage('Events');
  check((await panel.getByRole('button', { name: /^Clear/ }).count()) === 0, 'Events: no Clear button for a file');
  text = await openPage('API');
  check(text.includes('in this HAR'), 'API: counts are "in this HAR"');
  text = await openPage('Experiences');
  await panel.locator('.exp-visit details > summary').click();
  text = await panel.locator('main').innerText();
  check(text.includes('A HAR doesn’t hold DY’s local storage'), 'Experiences: says the HAR has no local storage');
  text = await openPage('Identity');
  check(text.includes('in this HAR') && text.includes('A HAR can’t show active cookie consent') && text.includes('Local and session storage aren’t in a HAR.'), 'Identity: cookies in this HAR, consent and storage not in it');
  await shots('file-identity');
  text = await openPage('Errors');
  const consoleRow = await panel.locator('li.check', { hasText: 'No errors from DY’s code' }).evaluate((el) => `${el.className} ${el.textContent}`).catch(() => '');
  check(consoleRow.includes('check--unknown') && consoleRow.includes('A HAR file holds the network requests only, not what ran inside the page. The console isn’t in it.'), `Errors: the console isn’t in a HAR (${consoleRow.slice(0, 160)})`);
  check(text.includes('Blocked by the CSP'), `Errors: the summary agrees with the CSP check (${(await flat('.page-header .capsule'))})`);
  // A copied note says which file it was read from.
  await panel.locator('main').getByRole('button', { name: /^Copy note/ }).first().click();
  await wait(200);
  const note = await panel.evaluate(() => window.copied.at(-1) ?? '');
  check(note.includes(`Read from: ${harName}, a HAR saved by Playwright`), `a copied note names the file (${note.split('\n').find((l) => l.startsWith('Read from')) ?? note.slice(0, 120)})`);
  // Share reads the file too, and says so.
  await openPage('Home');
  await panel.locator('main .share-btn').first().click();
  await panel.locator('.share-menu').getByRole('menuitem', { name: /^Copy for an AI assistant/ }).click();
  await wait(300);
  const brief = await panel.evaluate(() => window.copied.at(-1) ?? '');
  check(brief.startsWith('# Dynamic Yield fixes for localhost\n') && brief.includes(`from ${harName}, a HAR saved by Playwright`) && brief.includes('(a recording of the live site) on '),
    `Share on a file: the AI brief names the file (${brief.split('\n')[2]?.slice(0, 200)})`);
  text = await openPage('Log');
  check(text.includes(`${harName} · Implementation Atomiser ${version}`) && (await panel.getByRole('button', { name: 'Clear log' }).count()) === 0 && (await panel.getByRole('button', { name: 'Download log' }).count()) === 1,
    'Log: the file\'s entries, Copy and Download, no Clear');
  await shots('file-log');

  // ---- 4. Download log: the HAR as an Atomiser log, which opens again when dropped on the panel.
  const download = panel.waitForEvent('download');
  await panel.getByRole('button', { name: 'Download log' }).click();
  const saved = join(scratch, 'shop-log.json');
  await (await download).saveAs(saved);
  const exported = JSON.parse(readFileSync(saved, 'utf8'));
  check(exported.tool === 'Implementation Atomiser' && exported.from?.kind === 'har' && exported.from?.name === harName && exported.entries.length > 0, `Download log: an Atomiser log that says it came from ${harName} (${exported.entries.length} entries)`);
  const dt = await panel.evaluateHandle((json) => {
    const d = new DataTransfer();
    d.items.add(new File([json], 'shop-log.json', { type: 'application/json' }));
    return d;
  }, readFileSync(saved, 'utf8'));
  await panel.dispatchEvent('main', 'dragenter', { dataTransfer: dt });
  await wait(150);
  check((await panel.locator('.drop-overlay').count()) === 1 && (await flat('.drop-overlay')).includes('Drop to open'), 'dragging a file over the panel shows where to drop it');
  await panel.screenshot({ path: join(out, 'file-drop-440.png') });
  await panel.dispatchEvent('main', 'drop', { dataTransfer: dt });
  await panel.locator('.file-banner .file-name', { hasText: 'shop-log.json' }).waitFor({ timeout: 10000 });
  check((await panel.locator('.drop-overlay').count()) === 0, 'the overlay goes once the file is dropped');
  check((await flat('.file-banner')).includes(`Log saved by Implementation Atomiser ${version}`), `banner: a saved log, by the Atomiser (${await flat('.file-line')})`);
  await openPage('Home');
  check((await flat('.file-pill')) === 'Log' && !(await panel.locator('section[aria-label="Not in a HAR"]').count()), 'Home: marked Log, with no HAR gaps card');
  const logAnswers = await answers();
  // This log was saved from the HAR's own view, so it holds what the HAR held and no more.
  check(logAnswers.join(' | ') === harAnswers.join(' | '), `the saved log reads the same as the HAR it came from${logAnswers.join(' | ') === harAnswers.join(' | ') ? '' : ` (${logAnswers.join(' | ')})`}`);

  // ---- 5. A HAR saved without cookies (Chrome's default) says so, and offers the guide.
  const sanitized = JSON.parse(readFileSync(har, 'utf8'));
  for (const e of sanitized.log.entries) {
    e.request.headers = e.request.headers.filter((h) => h.name.toLowerCase() !== 'cookie');
    e.request.cookies = [];
    e.response.headers = e.response.headers.filter((h) => h.name.toLowerCase() !== 'set-cookie');
    e.response.cookies = [];
  }
  await input.setInputFiles({ name: 'no-cookies.har', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(sanitized)) });
  await panel.locator('.file-banner .file-name', { hasText: 'no-cookies.har' }).waitFor({ timeout: 20000 });
  text = await flat('.file-banner');
  check(text.includes('Saved without cookies, so Identity can’t be checked.') && text.includes('send the site’s developers the guide: PDF or image.'), `a HAR without cookies says so and offers the guide (${text.slice(text.indexOf('Saved'))})`);
  const guideHref = await panel.locator('.file-banner').getByRole('link', { name: 'PDF' }).getAttribute('href');
  check(guideHref === `chrome-extension://${extId}/guides/record-a-har.pdf`, `the banner's guide is the one in the extension (${guideHref})`);
  await shots('file-no-cookies');

  // ---- 6. Close: back to the tab.
  await panel.locator('.file-banner').getByRole('button', { name: 'Close' }).click();
  await wait(300);
  text = await flat('body');
  check((await panel.locator('.file-banner').count()) === 0 && text.includes('Open a customer site') && text.includes('Or open a HAR or a saved log'), 'Close: back to the tab, with nothing open');

  writeFileSync(join(out, 'file-answers.txt'), `${harAnswers.join('\n')}\n`);
  check(errors.length === 0, `no errors in the panel${errors.length ? `: ${errors.join('; ')}` : ''}`);
} finally {
  await context.close();
  rmSync(ext, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
}

console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll open-file checks passed');
process.exit(failures.length ? 1 : 0);
