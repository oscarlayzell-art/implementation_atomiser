import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixList } from '../src/checks/fixes.ts';
import { qaReport } from '../src/checks/qa.ts';
import { aiJson, aiMarkdown, emailHtml, emailText, escapeHtml, reportFileName, reportHtml, testedBlock, ticketMarkdown, ticketsMarkdown, whenText } from '../src/checks/share.ts';
import { T0 } from './fixtures.ts';
import { journey, LINE, MINUTE, shopLoad, SYNC, ADD } from './journey.ts';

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
  // Shared without Go-live QA, a ticket names the page that shows it; no output for people carries a check ID.
  assert.match(one, /\nFix 1 of 3 · Found on the Setup page · Seen on 3 of 3 page loads · /);
  assert.ok(!/setup\.own-code|setup\.plain|Closes /.test(md));
  for (const h of ['**Why it matters.**', '**What we saw**', '**What DY expects.**', '**How to fix**', '**Where to look.**', '**Done when**']) assert.ok(one.includes(h), h);
  assert.ok(ticketMarkdown(l, l.fixes[1], TZ).includes('\n**Watch out**\n'));
  assert.match(one, /\n---\nFound by the DY implementation review of www\.example\.com, 10 Dec 2026, 12:00 to 12:02 GMT · DY section 9876543 \(EU\) · Implementation Atomiser 0\.6\.6\n\n\*\*What we tested\.\*\* New visitor, consent accepted, 3 page loads\. No Go-live QA journey was run\.$/);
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
  for (const h of ['SUMMARY', 'WHAT WE TESTED', 'WHAT’S WORKING', 'WHAT TO FIX', 'NEXT STEPS']) assert.ok(text.includes(`\n${h}\n`), h);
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
  assert.equal(json.format, 'implementation-atomiser-fixes/0.2');
  // Check IDs stay in the JSON block; the tasks name where each came from.
  assert.ok(md.includes('\n## Task 1: ') && md.includes('\nFound on the Setup page\n') && !md.split('## Machine-readable summary')[0].includes('setup.own-code'));
  assert.ok(md.includes('\n## What was tested\n'));
  assert.deepEqual((json.tasks as Array<{ id: number; checks: string[] }>).map((t) => [t.id, t.checks[0]]), [[1, 'setup.own-code'], [2, 'context.data'], [3, 'event.value']]);
  assert.deepEqual(json.checked, { from: '2026-12-10T12:00:00Z', to: (json.checked as { to: string }).to, pageLoads: 3, tool: 'Implementation Atomiser 0.6.6', conditions: ['new visitor', 'consent accepted'] });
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

test('every output says what was tested: steps by outcome, what was not tested and why, and what the check cannot see', () => {
  // _dyid_server set on the first page only, one more page in German with two events this build doesn't validate, and no opt-out tried.
  const log = [
    ...journey().filter((e) => !((e.k === 'site-set-cookie' || (e.k === 'cookie-change' && e.cookie.name === '_dyid_server')) && e.t > T0 + MINUTE)),
    ...shopLoad(6 * MINUTE, '/de/', { type: 'HOMEPAGE', lng: 'de_DE' }, [SYNC([]), [700, 'Wishlist opened', { list: 'main' }], [4000, 'Add to Wishlist', { dyType: 'add-to-wishlist-v1', productId: 'SKU-1' }]]),
  ];
  const l = fixList(log, { version: '0.7.24', ...TZ, qa: qaReport(log, 0, { notTested: { consent: 'Live site only' } }), browser: 'Chrome' });
  const b = testedBlock(l);
  assert.equal(b.conditions, 'Chrome, new visitor, consent accepted');
  assert.deepEqual(b.lines.map((x) => `${x.label}: ${x.text}`), [
    'Seen pass: Setup, Home, Category, Product, Cart, Confirmation, Login or signup, Errors.',
    'Needs a fix: Identity.',
    // The optional API engagement step, never tried, isn't listed.
    'Not tested: Consent (live site only).',
    'Seen, not validated: Wishlist opened and Add to Wishlist. DY received these events; this check doesn’t validate their properties.',
    'Language: `lng` was `de_DE` on 1 page. Not validated: it should match each product feed’s locale.',
    'Outside this check: the product feed, and calls your server makes to DY.',
  ]);
  assert.equal(b.short, 'Chrome, new visitor, consent accepted, 7 page loads. Not tested: Consent (live site only).');
  const md = ticketsMarkdown(l, TZ);
  assert.ok(md.includes('\nChecked 10 Dec 2026, 12:00 to 12:06 GMT · 7 page loads · Chrome, new visitor, consent accepted · DY section 9876543 (EU data centre) · Implementation Atomiser 0.7.24\n'));
  assert.ok(md.includes('\n**What we tested**\n\n- **Seen pass:** Setup, Home, Category, Product, Cart, Confirmation, Login or signup, Errors.\n- **Needs a fix:** Identity.\n'));
  // A ticket says where it came from and ends with what was and wasn't tested.
  assert.ok(md.includes('\nFix 1 of 1 · From the Identity step · Seen on 5 of 7 page loads · Who: back-end developers · Usual effort: small\n'));
  assert.ok(md.trimEnd().endsWith('**What we tested.** Chrome, new visitor, consent accepted, 7 page loads. Not tested: Consent (live site only).'));
  for (const out of [emailText(l, TZ), emailHtml(l, TZ), reportHtml(l, TZ), aiMarkdown(l)]) assert.ok(/Needs a fix:(<\/b>|\*\*)? Identity\./.test(out));
  const json = aiJson(l) as { tasks: Array<{ steps: string[]; checks: string[] }>; tested: Array<{ step: string; outcome: string; why?: string }>; notValidated: unknown };
  assert.deepEqual(json.tasks[0].steps, ['identity']);
  assert.deepEqual(json.tested.find((t) => t.step === 'consent'), { step: 'consent', outcome: 'not-tested', why: 'Live site only' });
  assert.ok(!json.tested.some((t) => t.step === 'engagement'));
  assert.deepEqual(json.notValidated, { events: [{ name: 'Wishlist opened', count: 1 }, { name: 'Add to Wishlist', count: 1 }], lng: ['de_DE'] });
  // A step not tested names what it leaves uncovered.
  const noOrder = fixList(log, { version: '0.7.24', ...TZ, qa: { steps: qaReport(log, 0).steps.map((st) => (st.id === 'confirmation' ? { ...st, status: 'todo' as const, reason: 'No test card' } : st)) } });
  assert.ok(testedBlock(noOrder).lines.some((x) => x.label === 'Not tested' && x.text === 'Confirmation (no test card) and Consent (not reached in this run), so Purchase is not covered.'));
  assert.match(testedBlock(noOrder).short, / Not tested: Purchase \(no test card\) and Consent \(not reached in this run\)\.$/);
});
