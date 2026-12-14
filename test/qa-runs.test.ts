import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checksSeen, fixList, qaSeen } from '../src/checks/fixes.ts';
import { qaReport } from '../src/checks/qa.ts';
import {
  addRun, attachToRun, compareRuns, coverageOf, deleteRunFrom, fixKey, liveStepOf, MAX_RUNS, previousRun, reviewOf, runCounts, runFixes, runSecrets, snapshotRun, triageAfter, triageOf, triageRows,
  type QaRun, type Triage,
} from '../src/checks/qa-runs.ts';
import { aiJson, emailText, reportHtml, testedBlock, ticketHtml, ticketsHtml, ticketsMarkdown } from '../src/checks/share.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { note, SITE, T0 } from './fixtures.ts';
import { ADD, journey, LINE, MINUTE, shopLoad, SYNC } from './journey.ts';

const GTM = 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST1:1:2000';
const O = { version: '0.7.5', timeZone: 'Europe/London' };
const viaGtm = (at: number, path: string, ctx: unknown, events: Parameters<typeof shopLoad>[3] = []) =>
  shopLoad(at, path, ctx, events, { tag: { async: true, insertedBy: [GTM] }, contextBy: GTM });

const cart = [LINE('100245')];
/** A journey through the tag manager: home, then a product with an Add to Cart (value as given). */
const visit = (at: number, value: unknown, addToCart = true): LogEntry[] => [
  ...viaGtm(at, '/', { type: 'HOMEPAGE', data: [''] }, [SYNC([])]),
  ...viaGtm(at + MINUTE, '/p/100245', { type: 'PRODUCT', data: ['100245'] }, [SYNC([]), ...(addToCart ? [[1500, 'Add to Cart', { ...ADD('100245', cart), ...(value === undefined ? {} : { value }) }] as [number, string, Record<string, unknown>]] : [])]),
];

function run(log: LogEntry[], since: number, before: QaRun | null = null): QaRun {
  const fixes = fixList(log, O);
  return snapshotRun({
    site: 'example.com',
    report: qaReport(log, since, []),
    until: Math.max(...log.map((e) => e.t)),
    endedBy: 'button',
    skipped: [],
    version: O.version,
    fixes,
    coverage: coverageOf(checksSeen(log)),
    before,
  });
}

const first = visit(0, null);
const run1 = run(first, T0 - 1);

test('a run keeps its steps, fixes and the checks it saw', () => {
  assert.deepEqual(run1.fixes.fixes.map(fixKey), ['snippet', 'add-to-cart-value']);
  assert.equal(run1.id, `example.com-${T0 - 1}`);
  assert.equal(run1.loads, 2);
  assert.ok(run1.steps.some((s) => s.id === 'product' && s.status === 'differs'));
  assert.ok(run1.coverage['event.value|Add to Cart: value'].differs > 0);
  assert.equal(run1.firstSeen['add-to-cart-value'], T0 - 1);
  // Where it was seen, for a re-test.
  assert.deepEqual(run1.fixes.fixes[1].paths, ['/p/100245']);
});

test('the next run: a fix counts as fixed only when the same check passed', () => {
  const second = visit(30 * MINUTE, undefined);
  const cur = { fixes: fixList(second, O), coverage: coverageOf(checksSeen(second)) };
  const c = compareRuns(run1, cur);
  const by = Object.fromEntries(c.items.map((i) => [i.key, i.state]));
  assert.deepEqual(by, { snippet: 'still', 'add-to-cart-value': 'fixed' });
  assert.deepEqual(c.counts, { fixed: 1, still: 1, untested: 0, new: 0 });
  assert.match(c.items.find((i) => i.key === 'add-to-cart-value')!.how, /^Sent /);
  assert.equal(c.steps.product, 'differs');
});

test('a run that never adds to the basket leaves the value fix not re-tested, with what to do', () => {
  const second = visit(30 * MINUTE, undefined, false);
  const c = compareRuns(run1, { fixes: fixList(second, O), coverage: coverageOf(checksSeen(second)) });
  const value = c.items.find((i) => i.key === 'add-to-cart-value')!;
  assert.equal(value.state, 'untested');
  assert.equal(value.how, 'Add a product to the basket to re-test it.');
});

test('the account manager’s choices: priority first, left-out fixes gone, done fixes moved to fixed', () => {
  const triage: Triage = { 'add-to-cart-value': { priority: 'high' }, snippet: { priority: 'low' } };
  const l = reviewOf(run1.fixes, { triage });
  assert.deepEqual(l.fixes.map((f) => [f.id, f.priority]), [['add-to-cart-value', 'high'], ['snippet', 'low']]);
  assert.deepEqual(l.review, { against: null, fixed: [], left: 0, unasked: 0 });

  const out = reviewOf(run1.fixes, { triage: { snippet: { excluded: true } } });
  assert.deepEqual(out.fixes.map((f) => f.id), ['add-to-cart-value']);
  assert.equal(out.review!.left, 1);
  assert.match(out.summary, /One fix will complete your basket data\./);

  const done = reviewOf(run1.fixes, { triage: { snippet: { done: { t: T0, by: 'manual' } } } });
  assert.deepEqual(done.fixes.map((f) => f.id), ['add-to-cart-value']);
  assert.deepEqual(done.review!.fixed.map((f) => [f.title, f.how]), [['DY now loads from the page itself', 'Marked done by your DY contact.']]);
});

test('a fix that depends on another names it by title, and drops the line when the other fix isn’t shared', () => {
  const log = [
    ...viaGtm(0, '/', { type: 'HOMEPAGE', data: [''] }, [SYNC([])]),
    ...viaGtm(MINUTE, '/p/100245', { type: 'PRODUCT', data: ['100245'] }, [SYNC([]), [1500, 'Add to Cart', { ...ADD('100245', cart), value: null }]]),
    ...viaGtm(2 * MINUTE, '/basket', { type: 'CART', data: [100245] }, [SYNC(cart)]),
  ];
  const fixes = fixList(log, O);
  assert.deepEqual(fixes.fixes.map((f) => f.id), ['snippet', 'skus-as-numbers', 'add-to-cart-value']);
  const line = "If the fix “Load DY's snippet in the page's `<head>`, not through Google Tag Manager” moves the context into the page template, send the SKUs as strings there.";
  // Priorities put the snippet fix last: the line still names the right fix.
  const l = reviewOf(fixes, { triage: { 'add-to-cart-value': { priority: 'high' }, 'skus-as-numbers': { priority: 'medium' }, snippet: { priority: 'low' } } });
  assert.deepEqual(l.fixes.map((f) => f.id), ['add-to-cart-value', 'skus-as-numbers', 'snippet']);
  assert.ok(l.fixes[1].developer.watch.includes(line));
  const md = ticketsMarkdown(l, { timeZone: 'Europe/London', note: '' });
  assert.ok(md.includes(`- ${line}`));
  assert.doesNotMatch(md, /If fix \d/);
  assert.deepEqual(l.fixes[1].ai.humanSteps, []);
  // Left out, or done: the line would point at a fix the reader never gets.
  for (const triage of [{ snippet: { excluded: true } }, { snippet: { done: { t: T0, by: 'manual' as const } } }]) {
    const alone = reviewOf(fixes, { triage });
    const sku = alone.fixes.find((f) => f.id === 'skus-as-numbers')!;
    assert.ok(!sku.developer.watch.includes(line));
    assert.deepEqual(sku.developer.watch, ['An empty basket sends `data: []`.']);
    assert.deepEqual(sku.ai.humanSteps, ['In Google Tag Manager (GTM-TEST1), make the rule that sets the CART context send each SKU as a string.']);
    assert.doesNotMatch(ticketsMarkdown(alone, { timeZone: 'Europe/London', note: '' }), /moves the context into the page template/);
  }
});

test('after a re-test: confirmed fixes are done, a done fix seen again opens again, untested ones carry over', () => {
  const second = visit(30 * MINUTE, undefined);
  const cur = { fixes: fixList(second, O), coverage: coverageOf(checksSeen(second)) };
  const c = compareRuns(run1, cur);
  const triage = triageAfter({ snippet: { done: { t: T0, by: 'manual' }, priority: 'medium' } }, c, T0 + 40 * MINUTE);
  assert.deepEqual(triage, { snippet: { priority: 'medium' }, 'add-to-cart-value': { done: { t: T0 + 40 * MINUTE, by: 'retest' } } });

  const l = reviewOf(cur.fixes, { triage, comparison: c, firstSeen: run1.firstSeen });
  assert.deepEqual(l.fixes.map((f) => [f.id, f.priority, f.retest]), [['snippet', 'medium', 'still']]);
  assert.equal(l.fixes[0].since, T0 - 1);
  assert.deepEqual(l.review!.fixed.map((f) => [f.title, f.by]), [['Basket adds now reach DY with their value', 'retest']]);
  assert.deepEqual(l.review!.against, { since: run1.since, until: run1.until });

  // Not re-tested: the last run's fix is still shared, marked as such.
  const none = visit(30 * MINUTE, undefined, false);
  const c2 = compareRuns(run1, { fixes: fixList(none, O), coverage: coverageOf(checksSeen(none)) });
  const l2 = reviewOf(fixList(none, O), { triage: {}, comparison: c2 });
  assert.deepEqual(l2.fixes.map((f) => [f.id, f.retest]), [['snippet', 'still'], ['add-to-cart-value', 'untested']]);
});

test('runs are kept newest first, ten per site, and a run compares with the one that ended before it', () => {
  let runs: QaRun[] = [];
  for (let i = 0; i < 12; i++) runs = addRun(runs, { ...run1, id: `r${i}`, since: T0 + i * MINUTE, until: T0 + i * MINUTE + 30_000 });
  assert.equal(runs.length, MAX_RUNS);
  assert.equal(runs[0].id, 'r11');
  assert.equal(previousRun(runs, T0 + 11 * MINUTE)?.id, 'r10');
  // The same run saved again replaces itself.
  assert.equal(addRun(runs, { ...runs[0] }).length, MAX_RUNS);
});

test('what is shared after a re-test: priority, still there since, and what was fixed', () => {
  const second = visit(30 * MINUTE, undefined);
  const cur = { fixes: fixList(second, O), coverage: coverageOf(checksSeen(second)) };
  const c = compareRuns(run1, cur);
  const triage = triageAfter({ snippet: { priority: 'high' } }, c, T0 + 40 * MINUTE);
  const l = reviewOf(cur.fixes, { triage, comparison: c, firstSeen: run1.firstSeen });
  const o = { timeZone: 'UTC' };

  const mail = emailText(l, o);
  assert.match(mail, /SUMMARY\nOne fix is confirmed since our check on \d+ \w+ \d{4}, \d\d:\d\d\. /);
  assert.match(mail, /\nHIGH PRIORITY\n1\. DY is loaded through your tag manager, not the page itself\n/);
  assert.match(mail, /Priority: High · .* · Still there since our check on /);
  assert.match(mail, /FIXED SINCE OUR LAST CHECK\n- Basket adds now reach DY with their value\. Confirmed .*: Sent 25/);
  assert.match(mail, /- Start with the high-priority fix\./);

  const html = reportHtml(l, o);
  assert.match(html, /<h2>Since our last check<\/h2><span class="since-count">1 of 2 fixes done<\/span>/);
  assert.match(html, /<span class="pill">High<\/span>/);
  assert.match(html, /<h2>Fixed since our last check<\/h2>/);

  const tickets = ticketsMarkdown(l, o);
  assert.match(tickets, /Fix 1 of 1 · Priority: High · Found on the Setup page · /);
  assert.match(tickets, /Fixed since our last check: Basket adds now reach DY with their value\. No tickets for these\./);
  assert.ok(!tickets.includes('## [DY] Add to Cart'));

  const json = aiJson(l) as { tasks: Array<{ priority: string | null }>; done: Array<{ confirmed: boolean }> };
  assert.deepEqual(json.tasks.map((t) => t.priority), ['high']);
  assert.deepEqual(json.done.map((d) => d.confirmed), [true]);
});

test('with no choices made, what is shared reads as before', () => {
  const l = reviewOf(run1.fixes, { triage: {} });
  assert.equal(emailText(l), emailText(run1.fixes));
  assert.equal(reportHtml(l), reportHtml(run1.fixes));
});

test('questions go out only once the account manager asks them', () => {
  const base = fixList(visit(T0, 24.99), O);
  const q = { id: 'server-calls', checks: ['api.server'], title: 'Which calls to DY does your server make?', business: 'b', developer: ['d'], ai: 'a', ask: 'ask' };
  const list = { ...base, questions: [q] };
  const held = reviewOf(list, { triage: {} });
  assert.equal(held.questions.length, 0);
  assert.equal(held.review?.unasked, 1);
  assert.doesNotMatch(ticketsMarkdown(held, O), /## Question/);
  const asked = reviewOf(list, { triage: { 'q:server-calls': { asked: true } } });
  assert.equal(asked.questions.length, 1);
  assert.equal(asked.review?.unasked, 0);
  assert.match(ticketsMarkdown(asked, O), /\n## Question for your team\n/);
});

test('shared from QA, a step tried with nothing reaching DY is a fix, and a later run that passes it fixes it', () => {
  const log = visit(T0, 24.99);
  const q = qaReport(log, T0 - 1000, []);
  const login = { ...q.steps.find((s) => s.id === 'login')!, status: 'missed' as const, text: 'Login form sent, but no Login event reached DY', page: { url: 'https://www.example.com/account/login', t: T0 } };
  const steps = q.steps.map((s) => (s.id === 'login' ? login : s));
  const withQa = fixList(log, { ...O, qa: { steps } });
  const f = withQa.fixes.find((x) => x.id === 'qa.login');
  assert.ok(f);
  assert.equal(f.business.title, 'Logins and sign-ups don’t reach DY');
  assert.deepEqual(f.paths, ['/account/login']);
  assert.ok(f.developer.fix.some((x) => x.code?.text.includes('dyType: "login-v1"')));
  // Home's list (no QA) doesn't have it.
  assert.equal(fixList(log, O).fixes.some((x) => x.id === 'qa.login'), false);
  // A skipped step never becomes a fix.
  assert.equal(fixList(log, { ...O, qa: { steps: steps.map((s) => (s.id === 'login' ? { ...s, skipped: true } : s)) } }).fixes.some((x) => x.id === 'qa.login'), false);
  // The next run sees the step pass: the fix is confirmed.
  const first = { ...run(log, T0 - 1000), fixes: withQa, coverage: coverageOf([...checksSeen(log), ...qaSeen({ steps })]) };
  const okSteps = steps.map((s) => (s.id === 'login' ? { ...s, status: 'ok' as const } : s));
  const second = { ...run(log, T0 - 1000), id: 'second', fixes: fixList(log, { ...O, qa: { steps: okSteps } }), coverage: coverageOf([...checksSeen(log), ...qaSeen({ steps: okSteps })]) };
  assert.equal(compareRuns(first, second).items.find((i) => i.key === 'qa.login')?.state, 'fixed');
});

test('a deleted run leaves the list, and its start is kept so a closed tab can’t bring it back', () => {
  const second = run(visit(30 * MINUTE, 25), T0 + 30 * MINUTE - 1, run1);
  const runs = addRun(addRun([], run1), second);
  const d = deleteRunFrom(runs, [5], run1.id);
  assert.deepEqual(d.runs.map((r) => r.id), [second.id]);
  assert.deepEqual(d.deleted, [5, run1.since]);
  // Not there: nothing changes.
  assert.deepEqual(deleteRunFrom(runs, [], 'nope'), { runs, deleted: [] });
});

test('a saved run keeps each step’s detail, and opens like a live one', () => {
  const log = visit(0, null);
  const live = qaReport(log, T0 - 1);
  const saved = run(log, T0 - 1);
  const product = saved.steps.find((s) => s.id === 'product')!;
  const was = live.steps.find((s) => s.id === 'product')!;
  // The checks behind it (those that differ first), the page load, the event as its page shows it, and where to show it.
  assert.equal(product.checks?.[0].status, 'differs');
  assert.deepEqual(product.page, was.page);
  assert.deepEqual(product.evidence?.rows.find((r) => r.key === 'value'), was.evidence?.rows.find((r) => r.key === 'value'));
  assert.equal(product.show?.page, 'events');
  const back = liveStepOf(product);
  assert.deepEqual([back.id, back.status, back.text, back.wants, back.checks.length], [was.id, was.status, was.text, was.wants, Math.min(was.checks.length, 14)]);
  // The run has ended: a step it never reached was not tested.
  assert.deepEqual(runCounts(saved), { ...runCounts(saved), togo: 0 });
  assert.ok(runCounts(saved).notTested > 0);
  // A run saved before 0.7.24 has the line it saw and no detail: it still opens, and still says what was tested.
  const old = { ...saved, steps: saved.steps.map(({ id, title, status, text, optional }) => ({ id, title, status, text, ...(optional ? { optional } : {}) })), fixes: { ...saved.fixes, tested: undefined } };
  assert.deepEqual(liveStepOf(old.steps[1]).checks, []);
  assert.ok(testedBlock(runFixes(old)).lines.some((l) => l.label === 'Seen pass' || l.label === 'Not tested'));
  // IDs in saved evidence are masked on a shared screen.
  const order = run(journey(), T0 - 1);
  assert.ok(runSecrets(order).length > 0);
});

test('with no priority set, fixes where DY received nothing lead; an unset priority reads as Medium', () => {
  // An Add to Cart without its value, then a login form sent with no Login event.
  const sent = note(T0 + 5 * MINUTE + 3000, 'user-login', { fields: 2, passwords: 1, password: { selector: '#password' }, user: { selector: '#email' }, submit: { selector: 'button' } }, `${SITE}/account/login`);
  const log = [
    ...shopLoad(0, '/', { type: 'HOMEPAGE' }, [SYNC([])]),
    ...shopLoad(MINUTE, '/p/100245', { type: 'PRODUCT', data: ['100245'] }, [SYNC([]), [1500, 'Add to Cart', { ...ADD('100245', cart), value: null }]]),
    ...shopLoad(5 * MINUTE, '/account/login', { type: 'OTHER' }, [SYNC(cart)]),
    sent,
    ...shopLoad(5 * MINUTE + 4000, '/account/', { type: 'OTHER' }, [SYNC(cart)]),
  ];
  const list = fixList(log, { ...O, qa: qaReport(log, T0 - 1) });
  assert.deepEqual(list.fixes.map((f) => [f.id, !!f.nothing]), [['add-to-cart-value', false], ['qa.login', true]]);
  // The one DY saw nothing of goes first, in what's shared and on the Fixes tab.
  assert.deepEqual(reviewOf(list, { triage: {} }).fixes.map((f) => f.id), ['qa.login', 'add-to-cart-value']);
  assert.deepEqual(triageRows(list, { triage: {} }).map((r) => r.fix.id), ['qa.login', 'add-to-cart-value']);
  // With no priority set anywhere, no output names one.
  assert.ok(!/Priority/.test(ticketsMarkdown(reviewOf(list, { triage: {} }), O)));
  // A High on the other fix overtakes it; the unset one then goes out as Medium.
  const shared = reviewOf(list, { triage: { 'add-to-cart-value': { priority: 'high' } } });
  assert.deepEqual(shared.fixes.map((f) => f.id), ['add-to-cart-value', 'qa.login']);
  assert.match(ticketsMarkdown(shared, O), /Fix 2 of 2 · Priority: Medium · From the Login or signup step · /);
  assert.match(emailText(shared, O), /\nMEDIUM PRIORITY\n/);
  // Choices made on the separate _dyid_server fixes of earlier builds carry to the one cookie ticket.
  assert.deepEqual(triageOf({ 'identity.secure|Secure': { priority: 'high' } }, { id: 'dyid-server', checks: ['identity.secure'], checkLabel: undefined }), { priority: 'high' });
});

test('a developer’s HAR fills a step a saved run never reached, and its fixes join the run’s', () => {
  const noOrder = journey().filter((e) => !(e.k === 'dy' && JSON.stringify(e.body ?? '').includes('purchase-v1')));
  const qa = qaReport(noOrder, T0 - 1, { notTested: { confirmation: 'Customer will send a HAR' } });
  const fixes = fixList(noOrder, { ...O, qa });
  const saved = snapshotRun({ site: 'example.com', report: qa, until: T0 + 6 * MINUTE, endedBy: 'button', skipped: [], version: O.version, fixes, coverage: coverageOf(checksSeen(noOrder)), before: null });
  assert.equal(saved.steps.find((s) => s.id === 'confirmation')!.reason, 'Customer will send a HAR');
  // The HAR: the same journey with the order, its Purchase value sent as text.
  const har = journey().map((e) => (e.k === 'dy' && JSON.stringify(e.body ?? '').includes('purchase-v1') ? JSON.parse(JSON.stringify(e).replace(/\\"value\\":(\d+)/, '\\"value\\":\\"$1\\"')) as LogEntry : e));
  const step = qaReport(har, 0).steps.find((s) => s.id === 'confirmation')!;
  const given = fixList(har, { ...O, qa: { steps: [step] } }).fixes.filter((f) => f.steps?.some((x) => x.id === 'confirmation'));
  assert.deepEqual([step.status, given.map((f) => f.developer.title)], ['differs', ['Send numbers without quotes']]);
  const after = attachToRun(saved, { id: 'confirmation', file: 'order.har', step, fixes: given });
  const c = after.steps.find((s) => s.id === 'confirmation')!;
  assert.deepEqual([c.status, c.from, c.reason], [step.status, 'order.har', undefined]);
  assert.equal(after.total, saved.total);
  assert.deepEqual(after.fixes.fixes.map(fixKey), [...saved.fixes.fixes.map(fixKey), ...given.map(fixKey)]);
  assert.equal(after.fixes.tested!.find((t) => t.id === 'confirmation')!.from, 'order.har');
  // A step the run itself judged stays as the run saw it.
  assert.equal(attachToRun(saved, { id: 'home', file: 'order.har', step: qaReport(har, 0).steps.find((s) => s.id === 'home')!, fixes: [] }), saved);
});

test('tickets as formatted text: the same ticket as the Markdown, for a tracker that keeps headings', () => {
  const l = reviewOf(run1.fixes, { triage: {} });
  const one = ticketHtml(l, l.fixes[0], O);
  assert.ok(one.startsWith('<h2>[DY] '));
  for (const h of ['<b>Why it matters.</b>', '<b>What DY expects.</b>', '<b>Done when</b>', '<b>What we tested.</b>']) assert.ok(one.includes(h), h);
  assert.ok(!/<script|onclick=/i.test(one));
  const all = ticketsHtml(l, O);
  assert.ok(all.startsWith('<h1>DY implementation fixes: www.example.com</h1>'));
  assert.equal(all.split('<h2>[DY] ').length - 1, l.fixes.length);
});
