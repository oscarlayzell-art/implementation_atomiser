// Spot something wrong smoke test. On a HAR of the stand-in shop: Wrong? in the rail takes a
// picture of the panel and starts pick mode; a click on a differing event property picks it; the
// form asks what's wrong; Download pack saves one zip with report.html, atomiser.png, log.json and
// checks.json. The picture leaves out anything marked secret (the test login). The pack dropped
// back on the panel opens on the reported check with the note, and Then (the pack's build) vs Now
// (this build). A pack whose build said something else shows the change. Nothing here reaches DY.
// Usage: npm run build && npm run smoke:report [-- <a HAR>]
// Without a HAR it first runs the main smoke with SMOKE_HAR to record one (about a minute).

import { execFileSync, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
const version = JSON.parse(readFileSync(join(root, 'dist', 'manifest.json'), 'utf8')).version;

const scratch = mkdtempSync(join(tmpdir(), 'atomiser-report-'));
let har = process.argv[2];
if (!har) {
  har = join(scratch, 'shop.har');
  console.log('Recording a HAR of the stand-in shop with the main smoke…');
  execFileSync(process.execPath, [join(here, 'run.mjs')], { env: { ...process.env, SMOKE_HAR: har }, stdio: ['ignore', 'ignore', 'inherit'] });
}
if (!existsSync(har)) throw new Error(`No HAR at ${har}`);

// The zip is read with Python's zipfile, so the pack is checked by a reader other than our own.
const py = (code, ...args) => execFileSync('python3', ['-I', '-c', code, ...args]).toString();
const listZip = (path) => JSON.parse(py('import sys,zipfile,json; print(json.dumps([[i.filename, i.compress_type, i.file_size] for i in zipfile.ZipFile(sys.argv[1]).infolist()]))', path));
const readZip = (path, name) => execFileSync('python3', ['-I', '-c', 'import sys,zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))', path, name], { maxBuffer: 1 << 28 });
const testZip = (path) => py('import sys,zipfile; print(zipfile.ZipFile(sys.argv[1]).testzip())', path).trim();

const ext = mkdtempSync(join(tmpdir(), 'atomiser-ext-'));
cpSync(join(root, 'dist'), ext, { recursive: true });

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'atomiser-profile-')), {
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
  deviceScaleFactor: 2,
  acceptDownloads: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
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
  await panel.goto(`chrome-extension://${extId}/panel.html`);
  await wait(800);
  mkdirSync(out, { recursive: true });
  const flat = async (sel) => (await panel.locator(sel).first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  const fits = async (name) => {
    for (const width of [440, 360]) {
      await panel.setViewportSize({ width, height: 1100 });
      await wait(200);
      const overflow = await panel.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(overflow <= 0, `${name} fits ${width}px without sideways scrolling${overflow > 0 ? ` (${overflow}px too wide)` : ''}`);
      await panel.screenshot({ path: join(out, `${name}-${width}.png`) });
    }
    await panel.setViewportSize({ width: 440, height: 1100 });
  };
  const openPage = async (name) => {
    await panel.locator('nav.rail').getByRole('button', { name: new RegExp(`^${name}(,|$)`) }).click();
    await wait(250);
  };
  const drop = async (bytes, name, type) => {
    const dt = await panel.evaluateHandle(({ b64, name, type }) => {
      const d = new DataTransfer();
      d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type }));
      return d;
    }, { b64: Buffer.from(bytes).toString('base64'), name, type });
    await panel.dispatchEvent('body', 'dragenter', { dataTransfer: dt });
    await wait(100);
    await panel.dispatchEvent('body', 'drop', { dataTransfer: dt });
  };
  const wrong = () => panel.locator('nav.rail .rail-wrong');

  // ---- 1. The HAR, and Wrong? in the rail.
  const chooser = panel.waitForEvent('filechooser');
  await panel.getByRole('button', { name: 'Choose a file' }).click();
  await (await chooser).setFiles(har);
  await panel.locator('.file-banner').waitFor({ timeout: 20000 });
  check((await wrong().count()) === 1 && (await wrong().innerText()).trim() === 'Wrong?' && (await wrong().getAttribute('aria-pressed')) === 'false', 'rail: Wrong? after Open, not pressed');
  check((await panel.locator('main [data-report-id]').count()) > 0 && (await panel.locator('main [data-report-kind="tile"]').count()) >= 5, `Home: the answers can be picked (${await panel.locator('main [data-report-kind="tile"]').count()} tiles)`);
  check((await panel.locator('.report-ask, .looks-wrong').count()) === 0, 'no "Looks wrong?" buttons on the checks');
  await openPage('QA');
  check((await panel.locator('main [data-report-kind="step"]').count()) > 0, `QA: the steps can be picked (${await panel.locator('main [data-report-kind="step"]').count()})`);

  // ---- 2. Events: open the event with a differing property, then Wrong?.
  await openPage('Events');
  const differingRow = panel.locator('li.ev-row-wrap[data-report-status="differs"]').first();
  check((await differingRow.count()) === 1, `Events: an event that differs (${await differingRow.getAttribute('data-report-label').catch(() => 'none')})`);
  if ((await differingRow.locator('button.ev-row').getAttribute('aria-expanded')) !== 'true') await differingRow.locator('button.ev-row').click();
  await wait(200);
  const prop = differingRow.locator('tr[data-report-status="differs"]').first();
  check((await prop.count()) === 1, `Events: its property that differs can be picked (${await prop.getAttribute('data-report-label').catch(() => 'none')})`);
  const propId = await prop.getAttribute('data-report-id');
  const propLabel = await prop.getAttribute('data-report-label');
  // Two boxes in the page: one marked secret (as the test login is), one not. The picture must keep
  // the second and leave out the first.
  await panel.evaluate(() => {
    const main = document.querySelector('main');
    const box = (cls, colour, text) => {
      const d = document.createElement('div');
      d.className = cls;
      d.textContent = text;
      d.style.cssText = `height:80px;margin:8px 0;background:${colour};color:${colour}`;
      return d;
    };
    main.prepend(box('smoke-plain', 'rgb(0, 255, 0)', 'plain'), box('qa-login', 'rgb(255, 0, 255)', 'SMOKE-SECRET-PASS'));
  });
  // The panel's width inside its scrollbar, as the picture is taken.
  const inner = await panel.evaluate(() => document.documentElement.clientWidth);
  await wrong().click();
  await panel.locator('.pick-bar').waitFor({ timeout: 15000 });
  check((await flat('.pick-bar')).startsWith('Click what looks wrong') && (await panel.locator('main.main.picking').count()) === 1 && (await wrong().getAttribute('aria-pressed')) === 'true', 'Wrong?: pick mode, with the bar and Wrong? pressed');
  await panel.evaluate(() => document.querySelectorAll('.smoke-plain, main > .qa-login').forEach((el) => el.remove()));

  // A click on a toggle in pick mode picks, and doesn't toggle.
  await prop.hover();
  await wait(150);
  const outline = await prop.evaluate((el) => getComputedStyle(el).outlineStyle);
  check(outline === 'solid', `pick mode: the item under the pointer is outlined (${outline})`);
  await fits('report-pick');
  await prop.hover();
  await prop.click();
  await panel.locator('section.report[aria-label="Spot something wrong"]').waitFor({ timeout: 5000 });
  check((await panel.locator('.pick-bar').count()) === 0 && (await panel.locator('main.main.reporting').count()) === 1, 'picked: the form takes the page');
  const about = await flat('section.report .report-about-body');
  check(about.includes(propLabel ?? '???'), `form: About is the picked property (${about})`);
  const downloadBtn = panel.getByRole('button', { name: 'Download pack' });
  check(await downloadBtn.isDisabled(), 'form: Download pack waits for a note');
  const pack = await flat('section.report');
  check(pack.includes('Picture of the Atomiser') && pack.includes('What every check said') && pack.includes('Never in the pack: your test login'), 'form: what goes in the pack, and that the test login never does');
  check(!pack.includes('Picture of the site’s page'), 'form: no site picture offered for a file');
  check((await panel.locator('section.report img.report-thumb').count()) === 1, 'form: a thumbnail of the picture taken');
  const note = 'Smoke: the shop sends <value> as 25 & DevTools shows it';
  await panel.locator('section.report textarea').fill(note);
  await panel.getByRole('button', { name: 'As DY expects' }).click();
  await panel.getByRole('button', { name: 'DevTools' }).click();
  await panel.locator('section.report input.report-name').fill('Smoke Tester');
  check(!(await downloadBtn.isDisabled()), 'form: Download pack once there is a note');
  await fits('report-form');

  // ---- 3. Download pack.
  const got = panel.waitForEvent('download');
  await downloadBtn.click();
  const d = await got;
  const fileName = d.suggestedFilename();
  const zipPath = join(scratch, fileName);
  await d.saveAs(zipPath);
  check(/^atomiser-report-localhost-\d{4}-\d\d-\d\d-\d{4}\.zip$/.test(fileName), `pack: named for the site and the time (${fileName})`);
  await panel.locator('section.report[aria-label="Pack saved"]').waitFor({ timeout: 5000 });
  const done = await flat('section.report[aria-label="Pack saved"]');
  check(done.includes('Pack saved') && done.includes(fileName) && done.includes('Send it to the Atomiser team'), 'done: the file name and who to send it to');
  await panel.getByRole('button', { name: 'Copy message' }).click();
  await wait(150);
  const message = (await panel.evaluate(() => window.copied.at(-1))) ?? '';
  check(message.includes(note) && message.includes(fileName) && message.includes(version) && message.includes(propLabel ?? '???'), `done: Copy message says what, where, which build and the file (${message.split('\n')[0]})`);
  await fits('report-done');

  const files = listZip(zipPath);
  const names = files.map((f) => f[0]);
  check(testZip(zipPath) === 'None', 'pack: a zip Python reads without errors');
  check(names.join(',') === 'report.html,atomiser.png,log.json,checks.json,usage.json', `pack: report.html, atomiser.png, log.json, checks.json, and the panel's last 30 minutes in usage.json (${names.join(', ')})`);
  check(files.find((f) => f[0] === 'atomiser.png')?.[1] === 0 && files.find((f) => f[0] === 'log.json')?.[1] === 8, 'pack: the picture stored, the log compressed');
  const checks = JSON.parse(readZip(zipPath, 'checks.json').toString('utf8'));
  check(checks.format === 'implementation-atomiser-report/1' && checks.tool.version === version && checks.by === 'Smoke Tester', `checks.json: the format, the build and who (${checks.format}, ${checks.tool.version})`);
  check(checks.note.text === note && checks.note.shouldSay === 'ok' && checks.note.how.join() === 'DevTools', 'checks.json: the note, It should say and How do you know');
  check(checks.target.kind === 'check' && checks.target.id === propId && checks.target.status === 'differs', `checks.json: the reported property (${checks.target.id}, ${checks.target.status})`);
  check(checks.where.site === 'localhost' && checks.where.panelPage === 'events' && checks.where.source.kind === 'har', `checks.json: where (${checks.where.site}, ${checks.where.panelPage}, ${checks.where.source.kind})`);
  const groups = new Set(checks.checks.map((c) => c.where.split('.')[0]));
  check(checks.checks.length > 30 && ['setup', 'context', 'events', 'identity'].every((g) => groups.has(g)), `checks.json: every check, from every page (${checks.checks.length}: ${[...groups].join(', ')})`);
  check(checks.checks.some((c) => c.id === propId && c.status === 'differs'), 'checks.json: the reported property is among them');
  check(checks.browser.chrome && checks.browser.language && checks.browser.timeZone && checks.browser.panelWidth === inner, `checks.json: browser facts (Chrome ${checks.browser.chrome}, ${checks.browser.timeZone}, ${checks.browser.panelWidth}px wide)`);
  check(checks.picture?.width === inner && checks.picture.height > 500 && checks.picture.cut === false, `checks.json: the picture's size (${checks.picture?.width}×${checks.picture?.height})`);
  const log = JSON.parse(readZip(zipPath, 'log.json').toString('utf8'));
  check(log.tool === 'Implementation Atomiser' && log.entries.length > 0, `log.json: the Atomiser log (${log.entries.length} entries)`);
  const html = readZip(zipPath, 'report.html').toString('utf8');
  check(html.includes('Smoke: the shop sends &lt;value&gt; as 25 &amp; DevTools shows it') && html.includes('data:image/png;base64,'), 'report.html: the note, escaped, and the picture inside');
  check(!/<script|<link|src="http|href="http/i.test(html), 'report.html: no scripts and nothing loaded from outside');
  const all = names.map((n) => readZip(zipPath, n).toString('latin1')).join('\n');
  check(!all.includes('SMOKE-SECRET-PASS'), 'pack: the secret box’s text is in none of the files');

  // The picture: decode it in the page and count the two boxes' colours.
  const png = readZip(zipPath, 'atomiser.png');
  const pic = await panel.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let green = 0, magenta = 0;
    const colours = new Set();
    for (let i = 0; i < px.length; i += 4) {
      const [r, gr, b] = [px[i], px[i + 1], px[i + 2]];
      if (r < 10 && gr > 245 && b < 10) green++;
      if (r > 245 && gr < 10 && b > 245) magenta++;
      if (i % 64 === 0) colours.add((r << 16) | (gr << 8) | b);
    }
    return { w: c.width, h: c.height, green, magenta, colours: colours.size };
  }, png.toString('base64'));
  check(pic.w === inner * 2 && pic.h === checks.picture.height * 2, `atomiser.png: the panel at 2× (${pic.w}×${pic.h})`);
  check(pic.colours > 50, `atomiser.png: not blank (${pic.colours} colours sampled)`);
  check(pic.green > 1000, `atomiser.png: shows what was on screen (${pic.green} px of the plain box)`);
  check(pic.magenta === 0, `atomiser.png: leaves out what's marked secret (${pic.magenta} px of the secret box)`);

  // ---- 4. Back to the page; Escape ends pick mode.
  await panel.getByRole('button', { name: 'Back to Events' }).click();
  await wait(150);
  check(await prop.isVisible() && (await panel.evaluate(() => window.scrollY)) > 0, `Back to Events: where the page was scrolled to (${await panel.evaluate(() => window.scrollY)} px)`);
  check((await panel.locator('section.report').count()) === 0 && (await panel.locator('main.main.reporting, main.main.picking').count()) === 0 && (await wrong().getAttribute('aria-pressed')) === 'false', 'Back to Events: the page again');
  await wrong().click();
  await panel.locator('.pick-bar').waitFor({ timeout: 15000 });
  await panel.keyboard.press('Escape');
  await wait(150);
  check((await panel.locator('.pick-bar').count()) === 0, 'Escape: pick mode ends');
  await wrong().click();
  await panel.locator('.pick-bar').waitFor({ timeout: 15000 });
  await openPage('Home');
  check((await panel.locator('.pick-bar').count()) === 0 && (await panel.locator('section.report').count()) === 0, 'another page: the report ends');
  await wrong().click();
  await panel.locator('.pick-bar').waitFor({ timeout: 15000 });
  await panel.getByRole('button', { name: 'Or report the whole page' }).click();
  await panel.locator('section.report[aria-label="Spot something wrong"]').waitFor({ timeout: 5000 });
  check((await flat('section.report')).includes('The whole Home page') || (await flat('section.report')).includes('Home'), 'Or report the whole page: the form is about the page');
  check((await panel.locator('section.report').getByRole('button', { name: 'As DY expects' }).count()) === 0, 'the whole page: no It should say');
  await panel.locator('section.report').getByRole('button', { name: 'Cancel' }).last().click();
  await wait(150);
  check((await panel.locator('section.report').count()) === 0, 'Cancel: back to the page');

  // ---- 5. The pack, dropped on the panel.
  await drop(readFileSync(zipPath), fileName, 'application/zip');
  await panel.locator('.report-banner').waitFor({ timeout: 15000 });
  const rb = await flat('.report-banner');
  check(rb.startsWith('Report from Smoke Tester') && rb.includes(`made with ${version}`) && rb.includes(note), `pack opened: who, which build, the note (${rb.slice(0, 90)}…)`);
  check(rb.includes(`Then, in ${version}`) && rb.includes(`Now, in ${version}`) && (await panel.locator('.report-then-now .report-pill--differs').count()) === 2, 'pack opened: Then and Now both Differs on the same build');
  check(rb.includes('They said it should be As DY expects, and this build still doesn’t say so.'), 'pack opened: what they said it should be');
  check(rb.includes('How they know: DevTools'), 'pack opened: how they know');
  check((await panel.locator('nav.rail [aria-current="page"]').innerText().catch(() => '')).includes('Events'), 'pack opened: on the page it was made on');
  const marked = panel.locator('.reported');
  const markedInfo = `${await marked.count()} marked, ${await marked.first().getAttribute('data-report-id').catch(() => 'none')}, holders ${await panel.locator('main [data-report-holds]').count()}`;
  const markedAt = await marked.first().evaluate((el) => [el.dataset.reportDetail, el.dataset.reportUrl, Number(el.dataset.reportT)]).catch(() => []);
  check((await marked.count()) === 1 && (await marked.getAttribute('data-report-id')) === propId && (await marked.isVisible())
    && markedAt[0] === checks.target.detail && markedAt[1] === checks.target.load?.url && markedAt[2] === checks.target.load?.t, `pack opened: the reported property outlined and in view (${markedInfo})`);
  await fits('report-open');

  // ---- 6. A pack from a build that said otherwise: Then vs Now, and the other changed checks.
  const older = { ...checks, tool: { ...checks.tool, version: '0.7.0' }, target: { ...checks.target, status: 'ok' } };
  let flipped = 0;
  older.checks = checks.checks.map((c) => {
    if (c.id === propId && c.status === 'differs') return { ...c, status: 'ok' };
    if (flipped < 2 && c.status === 'ok' && c.where.startsWith('setup')) return flipped++, { ...c, status: 'differs' };
    return c;
  });
  const olderZip = join(scratch, 'older.zip');
  execFileSync('python3', ['-I', '-c', `
import sys, zipfile
src, dst, checks = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(src) as a, zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as b:
    for i in a.infolist():
        b.writestr(i.filename, open(checks, 'rb').read() if i.filename == 'checks.json' else a.read(i.filename))
`, zipPath, olderZip, (() => {
    const p = join(scratch, 'older-checks.json');
    execFileSync('python3', ['-I', '-c', 'import sys; open(sys.argv[1], "w").write(sys.stdin.read())', p], { input: JSON.stringify(older) });
    return p;
  })()]);
  await panel.locator('.report-banner').getByRole('button', { name: 'Close' }).click();
  await wait(200);
  await drop(readFileSync(olderZip), 'older.zip', 'application/zip');
  await panel.locator('.report-banner', { hasText: 'made with 0.7.0' }).waitFor({ timeout: 15000 });
  const ob = await flat('.report-banner');
  check(ob.includes('Then, in 0.7.0') && (await panel.locator('.report-then-now .report-pill--ok').count()) === 1 && (await panel.locator('.report-then-now .report-pill--differs').count()) === 1, 'older pack: Then As DY expects, Now Differs');
  check(ob.includes('2 other checks say something different now.'), `older pack: the other checks that changed (${ob.match(/\d+ other checks?[^.]*\./)?.[0] ?? 'none'})`);
  await panel.locator('.report-banner').getByRole('button', { name: 'Show them' }).click();
  check((await panel.locator('.report-changed li').count()) === 2 && (await flat('.report-changed')).includes('Differs → As DY expects'), `older pack: the list of them (${await flat('.report-changed')})`);
  const olderAt = await panel.locator('.reported').first().evaluate((el) => [el.dataset.reportUrl, Number(el.dataset.reportT)]).catch(() => []);
  check(olderAt[0] === checks.target.load?.url && olderAt[1] === checks.target.load?.t, `older pack: the outline on the load reported, not another with the same property (${olderAt.join(' @ ')})`);
  await fits('report-open-older');
  await panel.evaluate(() => window.scrollTo(0, 0));
  await wait(150);
  await panel.screenshot({ path: join(out, 'report-banner-440.png') });

  // ---- 7. A zip that isn't a pack says so.
  await panel.locator('.report-banner').getByRole('button', { name: 'Close' }).click();
  await wait(200);
  const other = join(scratch, 'other.zip');
  py('import sys,zipfile; zipfile.ZipFile(sys.argv[1], "w").writestr("hello.txt", "hi")', other);
  await drop(readFileSync(other), 'other.zip', 'application/zip');
  await wait(800);
  check((await flat('body')).includes('It’s a zip, but not a report pack from the Atomiser.'), 'a zip that isn’t a pack: says what to open instead');

  check(errors.length === 0, `no errors in the panel${errors.length ? `: ${errors.join('; ')}` : ''}`);
} finally {
  await context.close();
  rmSync(ext, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
}

console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll report checks passed');
process.exit(failures.length ? 1 : 0);
