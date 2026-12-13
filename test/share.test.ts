import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixList } from '../src/checks/fixes.ts';
import { aiJson, aiMarkdown, emailHtml, emailText, escapeHtml, reportFileName, reportHtml, ticketMarkdown, ticketsMarkdown, whenText } from '../src/checks/share.ts';
import { LINE, MINUTE, shopLoad, SYNC, ADD } from './journey.ts';

const GTM = 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST1:1:2000';
const TZ = { timeZone: 'Europe/London' };
const viaGtm = (at: number, path: string, ctx: unknown, events: Parameters<typeof shopLoad>[3] = []) =>
  shopLoad(at, path, ctx, events, { tag: { async: true, insertedBy: [GTM] }, contextBy: GTM });

function list(source: string | null = null) {
  const cart = [LINE('100245')];
  return fixList([
    ...viaGtm(0, '/', { type: 'HOMEPAGE', data: [''] }, [SYNC([])]),
    ...viaGtm(MINUTE, '/p/100245', { type: 'PRODUCT', data: ['100245'] }, [SYNC([]), [1500, 'Add to Cart', { ...ADD('100245', cart), value: null }]]),
    ...viaGtm(2 * MINUTE, '/basket', { type: 'CART', data: [100245] }, [SYNC(cart)]),
  ], { version: '0.6.6', ...TZ, source });
}

test('times: the TAM’s time zone, one time when the visit spans less than a minute', () => {
  const l = list();
  assert.equal(whenText(l, 'Europe/London'), '10 Dec 2026, 12:00 to 12:02 GMT');
  assert.equal(whenText(l, 'UTC', false), '10 Dec 2026, 12:00 to 12:02');
  assert.equal(whenText({ ...l, to: l.from }, 'Europe/London'), '10 Dec 2026, 12:00 GMT');
});

test('tickets: one per fix in order, each ending with where it came from, then the questions', () => {
  const l = list();
  const md = ticketsMarkdown(l, TZ);
  assert.ok(md.startsWith('# DY implementation fixes: www.example.com\n'));
  const titles = md.split('\n').filter((x) => x.startsWith('## '));
  assert.deepEqual(titles, [
    "## [DY] Load DY's snippet in the page's `<head>`, not through Google Tag Manager",
    '## [DY] CART context: send each SKU in data as a string',
    '## [DY] Add to Cart: send value (price × quantity) as a number',
  ]);
  const one = ticketMarkdown(l, l.fixes[0], TZ);
  assert.ok(one.startsWith("## [DY] Load DY's snippet"));
  assert.match(one, /\nFix 1 of 3 · Closes setup\.own-code and setup\.plain · Seen on 3 of 3 page loads · /);
  for (const h of ['**Why it matters.**', '**What we saw**', '**What DY expects.**', '**How to fix**', '**Where to look.**', '**Done when**']) assert.ok(one.includes(h), h);
  assert.ok(ticketMarkdown(l, l.fixes[1], TZ).includes('\n**Watch out**\n'));
  assert.match(one, /\n---\nFound by the DY implementation review of www\.example\.com, 10 Dec 2026, 12:00 to 12:02 GMT · DY section 9876543 \(EU\) · Implementation Atomiser 0\.6\.6\n?$/);
});

test('email: rich text with inline styles, and the same review as plain text', () => {
  const l = list();
  const note = 'Hi team <b>all</b>,\nhere is the review.';
  const html = emailHtml(l, { ...TZ, note });
  const text = emailText(l, { ...TZ, note });
  // No <style> block: mail apps keep inline styles only. The note is escaped, its lines kept.
  assert.ok(!html.includes('<style'));
  assert.ok(html.includes('Hi team &lt;b&gt;all&lt;/b&gt;,<br>here is the review.'));
  assert.ok(html.includes('Dynamic Yield implementation review: www.example.com'));
  assert.ok(text.startsWith('Hi team <b>all</b>,\nhere is the review.'));
  for (const h of ['SUMMARY', 'WHAT’S WORKING', 'WHAT TO FIX', 'NEXT STEPS']) assert.ok(text.includes(`\n${h}\n`), h);
  assert.ok(text.includes('\n1. DY is loaded through your tag manager, not the page itself\n'));
  assert.ok(text.includes('\n2. The basket page sends product codes to DY as numbers\n'));
  assert.ok(text.includes('\n3. Basket adds reach DY without their value\n'));
});

test('AI brief: Markdown with the rules and tasks, and JSON that matches it', () => {
  const l = list();
  const md = aiMarkdown(l);
  assert.ok(md.startsWith('# Dynamic Yield fixes for www.example.com\n'));
  assert.ok(md.includes('from a check of the live site on 10 Dec 2026, 12:00 to 12:02 UTC (3 page loads). Three tasks.'));
  assert.ok(md.includes('\n## Your job\n') && md.includes('\n## DY rules that apply to every task\n'));
  assert.ok(md.includes('Keep the section ID `9876543` and the EU hosts `cdn-eu.dynamicyield.com`, `st-eu.dynamicyield.com` and `rcom-eu.dynamicyield.com` exactly as they are.'));
  assert.ok(md.includes('\n## Task 1: ') && md.includes('\n## Task 2: ') && md.includes('\n## Task 3: '));
  const json = aiJson(l);
  assert.equal(json.format, 'implementation-atomiser-fixes/0.1');
  assert.deepEqual((json.tasks as Array<{ id: number; checks: string[] }>).map((t) => [t.id, t.checks[0]]), [[1, 'setup.own-code'], [2, 'context.data'], [3, 'event.value']]);
  assert.deepEqual(json.checked, { from: '2026-12-10T12:00:00Z', to: (json.checked as { to: string }).to, pageLoads: 3, tool: 'Implementation Atomiser 0.6.6' });
  // A file names itself as the source.
  assert.ok(aiMarkdown(list('shop.har, a HAR saved by Chrome')).includes('from shop.har, a HAR saved by Chrome (a recording of the live site) on '));
});

test('report: one HTML file with nothing from outside, escaped, named for the site and day', () => {
  const l = list();
  const html = reportHtml(l, { ...TZ, note: '<script>alert(1)</script>' });
  assert.match(html, /^<!doctype html>/i);
  assert.ok(!/<(link|img)\b[^>]*(href|src)="https?:/i.test(html), 'no outside files');
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('Details for your developers'));
  assert.equal(reportFileName(l), 'dy-review-example.com-2026-12-10.html');
  assert.equal(escapeHtml(`<a href="x">&'`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
});
