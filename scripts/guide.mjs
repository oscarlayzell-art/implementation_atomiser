// Renders the developers' guide, guides/record-a-har.html, to static/guides/record-a-har.pdf (one
// A4 page) and .png, which the panel offers for download. The fonts come from node_modules, so
// run npm ci first. Usage: npm run guide (then npm run build). Needs Playwright, as the smokes do.
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const playwrightDir = process.env.PLAYWRIGHT_DIR ?? execSync('npm root -g').toString().trim();
const { chromium } = createRequire(join(playwrightDir, 'noop.js'))('playwright');
const out = join(root, 'static', 'guides');
mkdirSync(out, { recursive: true });

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
try {
  const page = await browser.newPage({ viewport: { width: 793, height: 1122 }, deviceScaleFactor: 2 });
  await page.goto(pathToFileURL(join(root, 'guides', 'record-a-har.html')).href);
  await page.evaluate(() => document.fonts.ready);
  // Everything has to fit the one page: no card may cut its text, and the footer must end on the page.
  const problems = await page.evaluate(() => {
    const out = [];
    const fonts = [...document.fonts].filter((f) => f.status !== 'loaded').map((f) => f.family);
    if (fonts.length) out.push(`fonts not loaded: ${fonts.join(', ')}`);
    for (const el of document.querySelectorAll('.step, .art, .page')) {
      if (el.scrollHeight > el.clientHeight + 1) out.push(`${el.className} ${el.closest('.step')?.querySelector('h2')?.textContent ?? ''} overflows by ${el.scrollHeight - el.clientHeight}px`);
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.className} ${el.closest('.step')?.querySelector('h2')?.textContent ?? ''} is ${el.scrollWidth - el.clientWidth}px too wide`);
    }
    const page = document.querySelector('.page').getBoundingClientRect();
    const foot = document.querySelector('footer').getBoundingClientRect();
    if (foot.bottom > page.bottom - 20) out.push(`the footer ends ${Math.round(foot.bottom - page.bottom + 20)}px past the page's margin`);
    return out;
  });
  if (problems.length) throw new Error(`The guide doesn't fit:\n${problems.join('\n')}`);
  await page.pdf({ path: join(out, 'record-a-har.pdf'), format: 'A4', printBackground: true, pageRanges: '1', margin: { top: 0, right: 0, bottom: 0, left: 0 } });
  await page.locator('.page').screenshot({ path: join(out, 'record-a-har.png') });
  console.log('Rendered static/guides/record-a-har.pdf and record-a-har.png');
} finally {
  await browser.close();
}
