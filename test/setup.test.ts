import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beforeText, currentLoad, headPosition, positionLabel, setupReport, timingCheck, type SetupReport } from '../src/checks/setup.ts';
import { groupByPage, type LogEntry } from '../src/shared/log.ts';
import { DYN, SECTION, SITE, STAT, T0, load, note, type LoadOptions } from './fixtures.ts';

function report(o: LoadOptions = {}): SetupReport {
  const groups = groupByPage(load(o));
  assert.equal(groups.length, 1);
  return setupReport(groups[0]);
}

function status(r: SetupReport, id: string): string | undefined {
  return r.checks.find((c) => c.id === id)?.status;
}

function detail(r: SetupReport, id: string): string {
  return r.checks.find((c) => c.id === id)?.detail ?? '';
}

test('a load as DY says passes every Setup check', () => {
  const r = report();
  assert.equal(r.installed, 'yes');
  assert.equal(r.sectionId, SECTION);
  assert.equal(r.region, 'EU');
  assert.deepEqual(r.checks.map((c) => [c.id, c.status]), [
    ['setup.found', 'ok'],
    ['setup.loaded', 'ok'],
    ['setup.head', 'ok'],
    ['setup.plain', 'ok'],
    ['setup.own-code', 'ok'],
    ['setup.once', 'ok'],
    ['setup.data-centre', 'ok'],
    ['setup.preconnect', 'ok'],
    ['setup.context-first', 'ok'],
    ['setup.objects', 'ok'],
    ['setup.timing', 'na'],
  ]);
  assert.ok(r.checks.every((c) => !c.fix), 'fixes only on differs');
  assert.equal(r.position?.label, 'High in the head');
  assert.equal(detail(r, 'setup.head'), 'High in the head: tag 5 of 30.');
  assert.equal(detail(r, 'setup.context-first'), 'Set at +20 ms, 70 ms before api_dynamic.js ran.');
  assert.deepEqual(r.scripts.map((s) => [s.file, s.status, s.bytes, s.start, s.end, s.ran]), [
    ['api_dynamic.js', 200, 3000, 32, 80, 90],
    ['api_static.js', 200, 90000, 33, 120, 130],
  ]);
  assert.deepEqual(r.timeline.map((t) => t.label), ['Preconnects', 'Context', 'api_dynamic.js', 'api_static.js', 'uia page view']);
  assert.deepEqual(r.hosts, ['async-px-eu.dynamicyield.com', 'cdn-eu.dynamicyield.com', 'rcom-eu.dynamicyield.com', 'st-eu.dynamicyield.com']);
});

test('a missing script differs, and is unknown while the page loads', () => {
  const r = report({ files: ['dynamic'] });
  assert.equal(status(r, 'setup.found'), 'differs');
  assert.match(detail(r, 'setup.found'), /api_static\.js wasn't on this page/);
  assert.equal(r.checks[0].fix, "Check the snippet is on every page template and that the Content Security Policy allows DY's hosts");
  assert.equal(r.installed, 'partly');

  const none = report({ files: [] });
  assert.equal(status(none, 'setup.found'), 'differs');
  assert.equal(none.installed, 'no');

  const loading = setupReport(groupByPage([load({ files: [] })[0], note(T0 + 5, 'start', { timeOrigin: T0 })])[0]);
  assert.equal(status(loading, 'setup.found'), 'unknown');
  assert.equal(loading.installed, 'unknown');
});

test("a page the watcher didn't see is unknown, not a fail", () => {
  const r = report({ watcher: false, files: [] });
  assert.equal(status(r, 'setup.found'), 'unknown');
  assert.equal(r.installed, 'unknown');
});

test('a blocked script differs and says why', () => {
  const r = report({ blocked: 'net::ERR_BLOCKED_BY_CLIENT' });
  assert.equal(status(r, 'setup.loaded'), 'differs');
  assert.match(detail(r, 'setup.loaded'), /api_dynamic\.js: net::ERR_BLOCKED_BY_CLIENT, blocked in the browser/);
  assert.equal(status(r, 'setup.objects'), 'differs');
  assert.equal(r.installed, 'partly');
});

test('scripts from the memory cache count as loaded', () => {
  const r = report({ memory: true });
  assert.equal(status(r, 'setup.loaded'), 'ok');
  assert.equal(detail(r, 'setup.loaded'), "Both came from the browser's memory cache.");
  assert.deepEqual(r.scripts.map((s) => s.cache), ['memory', 'memory']);
  assert.equal(r.installed, 'yes');
});

test('async or defer differs', () => {
  const r = report({ tag: { async: true, asyncAttr: true } });
  assert.equal(status(r, 'setup.plain'), 'differs');
  assert.equal(detail(r, 'setup.plain'), 'api_dynamic.js and api_static.js both have async.');
  assert.equal(r.checks.find((c) => c.id === 'setup.plain')?.fix, 'Load them as plain script tags');
  assert.equal(status(report({ tag: { defer: true, deferAttr: true } }), 'setup.plain'), 'differs');
});

test('a tag manager adding the tags differs on own code and on plain tags', () => {
  const gtm = 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST:1:2000';
  const r = report({ tag: { async: true, insertedBy: [gtm] } });
  assert.equal(status(r, 'setup.own-code'), 'differs');
  assert.equal(detail(r, 'setup.own-code'), 'api_dynamic.js and api_static.js were added by Google Tag Manager (GTM-TEST).');
  assert.equal(status(r, 'setup.plain'), 'differs');
  assert.equal(detail(r, 'setup.plain'), 'api_dynamic.js and api_static.js both run async, because they were added by Google Tag Manager (GTM-TEST).');
});

test('an inline script that a tag manager ran is the tag manager, not the page', () => {
  // A custom HTML tag runs as an inline script: the tag manager is further down the stack.
  const gtm = 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST:1078:429';
  const r = report({ tag: { async: true, insertedBy: [`${SITE}/:88:5120`, `${SITE}/:88:5120`, gtm] } });
  assert.equal(status(r, 'setup.own-code'), 'differs');
  assert.equal(detail(r, 'setup.own-code'), 'api_dynamic.js and api_static.js were added by an inline script (line 88), run by Google Tag Manager (GTM-TEST).');
});

test('a copy from the site and another from a tag manager are both named', () => {
  const site = 'https://cdn.example.net/chunks/app.js:1:2048';
  const gtm = 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST:1078:429';
  const r = report({ tag: { async: true, insertedBy: [site] }, twice: true, twiceBy: [gtm], twiceRan: true });
  assert.equal(status(r, 'setup.once'), 'differs');
  assert.equal(detail(r, 'setup.once'), 'api_dynamic.js is on the page 2 times: added by app.js from cdn.example.net (line 1), and again by Google Tag Manager (GTM-TEST), and both copies ran, so page views and events can count twice.');
  assert.equal(detail(r, 'setup.own-code'), 'api_dynamic.js was added by app.js from cdn.example.net (line 1), and again by Google Tag Manager (GTM-TEST); api_static.js was added by app.js from cdn.example.net (line 1).');
});

test("an inline loader is the page's own code, but still async", () => {
  const r = report({ tag: { async: true, insertedBy: [`${SITE}/:40:9`] } });
  assert.equal(status(r, 'setup.own-code'), 'ok');
  assert.equal(detail(r, 'setup.own-code'), "Both tags were added by an inline script (line 40), in the page's HTML.");
  assert.equal(status(r, 'setup.plain'), 'differs');
  assert.match(detail(r, 'setup.plain'), /added by an inline script \(line 40\)/);
});

test("older logs that don't record who added the tags are unknown", () => {
  assert.equal(status(report({ tag: { insertedBy: 'absent' } }), 'setup.own-code'), 'unknown');
});

test('tags in the body differ', () => {
  const r = report({ tag: { inHead: false } });
  assert.equal(status(r, 'setup.head'), 'differs');
  assert.match(detail(r, 'setup.head'), /in the body/);
});

test('a second copy or a second section differs', () => {
  const twice = report({ twice: true });
  assert.equal(status(twice, 'setup.once'), 'differs');
  assert.equal(detail(twice, 'setup.once'), "api_dynamic.js is on the page 2 times, both in the page's HTML, so page views and events can count twice.");

  const other = STAT.replace(SECTION, '9876544');
  const split = report({ staticUrl: other });
  assert.equal(status(split, 'setup.once'), 'differs');
  assert.match(detail(split, 'setup.once'), /Sections 9876543 and 9876544/);
  assert.equal(split.checks.find((c) => c.id === 'setup.once')?.fix, 'Use one section ID in both');
});

test("a host from the other data centre differs", () => {
  const r = report({ dynamicUrl: DYN.replace('cdn-eu', 'cdn') });
  assert.equal(status(r, 'setup.data-centre'), 'differs');
  assert.match(detail(r, 'setup.data-centre'), /starts with 9, so it's EU, but the page uses cdn\.dynamicyield\.com/);
});

test('missing or late preconnects differ', () => {
  const missing = report({ preconnects: ['https://cdn-eu.dynamicyield.com/', 'https://st-eu.dynamicyield.com/'] });
  assert.equal(status(missing, 'setup.preconnect'), 'differs');
  assert.match(detail(missing, 'setup.preconnect'), /No preconnect for rcom-eu\.dynamicyield\.com/);
  assert.equal(missing.checks.find((c) => c.id === 'setup.preconnect')?.fix, 'Add preconnects for cdn, st and rcom, with the -eu hosts for an EU section');

  const late = report({ preconnectIndex: 8 });
  assert.equal(status(late, 'setup.preconnect'), 'differs');
  assert.match(detail(late, 'setup.preconnect'), /comes after the scripts/);
});

test('context after the scripts, or only from DY, differs', () => {
  const late = report({ contextAt: 150 });
  assert.equal(status(late, 'setup.context-first'), 'differs');
  assert.equal(detail(late, 'setup.context-first'), 'Set at +150 ms, after api_dynamic.js ran at +90 ms.');

  const auto = report({ contextBy: `${DYN}:1:400`, contextValue: { type: 'OTHER' }, contextAt: 95 });
  assert.equal(status(auto, 'setup.context-first'), 'differs');
  assert.match(detail(auto, 'setup.context-first'), /The page set no context before api_dynamic\.js ran at \+90 ms, so DY used OTHER/);

  const none = report({ contextAt: null });
  assert.equal(status(none, 'setup.context-first'), 'differs');
});

test('DYO missing differs', () => {
  const r = report({ hasDYO: false });
  assert.equal(status(r, 'setup.objects'), 'differs');
  assert.match(detail(r, 'setup.objects'), /DYO is missing/);
});

test("DY and DYO are judged once DY's scripts have run, also when a tag manager adds them after the load event", () => {
  // The page's load event at +60 ms comes before the scripts run at +90 and +130 ms.
  const early = (extra: Array<(t0: number) => LogEntry> = []) => {
    const entries = load({ extra }).map((e) => (e.k === 'note' && e.kind === 'load' ? { ...e, t: T0 + 60, data: { ...(e.data as object), hasDY: false, hasDYO: false } } : e));
    return setupReport(groupByPage(entries)[0]);
  };
  const looked = early([(t0) => note(t0 + 1130, 'objects', { hasDY: true, hasDYO: true, dyKeys: [], globals: ['DYO'] })]);
  assert.equal(status(looked, 'setup.objects'), 'ok');
  assert.equal(detail(looked, 'setup.objects'), "Both are there once DY's scripts had run. DY's scripts ran at +130 ms, after the page's load event at +60 ms.");

  const notYet = early();
  assert.equal(status(notYet, 'setup.objects'), 'unknown');
  assert.equal(detail(notYet, 'setup.objects'), "DY's scripts ran at +130 ms, after the page's load event at +60 ms. The watcher hasn't looked since.");

  const gone = early([(t0) => note(t0 + 1130, 'objects', { hasDY: true, hasDYO: false, dyKeys: [], globals: [] })]);
  assert.equal(status(gone, 'setup.objects'), 'differs');
  assert.match(detail(gone, 'setup.objects'), /^DYO is missing once DY's scripts had run, so DY's script didn't finish\./);
});

test('the position reads high, middle or low in the head', () => {
  assert.equal(positionLabel(2, 41), 'High in the head');
  assert.equal(positionLabel(20, 41), 'Middle of the head');
  assert.equal(positionLabel(40, 41), 'Low in the head');
  assert.equal(positionLabel(49, null), 'Tag 49 in the head');
  assert.equal(report({ headCount: 6 }).position?.label, 'Low in the head');
});

test('the page shown is the newest one the watcher saw start', () => {
  const first = load();
  const replaced = load({ t0: T0 + 10_000, watcher: false, files: [] });
  const groups = groupByPage([...first, replaced[0]]);
  assert.equal(groups.length, 2);
  assert.equal(currentLoad(groups), groups[0]);
  const unwatched = groupByPage(load({ watcher: false }));
  assert.equal(currentLoad(unwatched), unwatched[0], 'falls back to the newest load');
  assert.equal(currentLoad([]), null);
});

test("the position scores what the page puts before DY's scripts, not DY's own tags", () => {
  const dy = [{ src: DYN, index: 6 }, { src: STAT, index: 7 }];
  const links = [2, 3, 4].map((index) => ({ rel: 'preconnect', href: 'https://cdn-eu.dynamicyield.com/', index }));
  // meta, title, three preconnects, the context script, then DY: nothing of the page's in front.
  const top = headPosition({ count: 8, dy, links, context: 5, consent: 5, kinds: 'mtPPPCDD' });
  assert.equal(top?.label, 'High in the head');
  assert.deepEqual(top?.before, { tags: 0, blocking: 0 });
  assert.deepEqual(top?.dyIndexes, [3, 4, 5, 6, 7, 8]);
  assert.equal(top?.index, 7);
  assert.equal(beforeText(top!.before!), "Only the page's meta and title, and DY's own tags, come before DY's scripts.");

  // Nine of the page's tags, all before DY's scripts: three blocking scripts and two stylesheets among them.
  const low = headPosition({ count: 14, dy: [{ src: DYN, index: 12 }, { src: STAT, index: 13 }], links: [], context: 11, consent: null, kinds: 'mtsscciaylsCDDl'.slice(0, 14) });
  assert.equal(low?.label, 'Low in the head');
  assert.deepEqual(low?.before, { tags: 9, blocking: 5 });
  assert.equal(beforeText(low!.before!), "9 other tags come before DY's scripts, 5 of them blocking scripts or stylesheets.");
  assert.equal(beforeText({ tags: 1, blocking: 1 }), "1 other tag comes before DY's scripts, a blocking script or stylesheet.");

  // Without the letters (older builds), the plain position.
  assert.equal(headPosition({ count: 30, dy, links: [], context: null, consent: null })?.label, 'High in the head');
  assert.equal(headPosition({ count: 30, dy: [], links: [], context: null, consent: null }), null);
});

test('a script size is kept per address and replaces an older one', async () => {
  const { scriptSizeKey, withSizes, MAX_SCRIPT_SIZES } = await import('../src/shared/script-sizes.ts');
  const src = 'https://cdn.dynamicyield.com/api/8765432/api_dynamic.js?v=1';
  assert.equal(scriptSizeKey(src), 'cdn.dynamicyield.com/api/8765432/api_dynamic.js');
  const a = withSizes({}, [{ src, bytes: 39000 }, { src: 'https://cdn.dynamicyield.com/api/8765432/api_static.js', bytes: null }], 1);
  assert.deepEqual(a, { 'cdn.dynamicyield.com/api/8765432/api_dynamic.js': { bytes: 39000, at: 1 } });
  assert.equal(withSizes(a!, [{ src, bytes: 39000 }], 2), null);
  assert.equal(withSizes(a!, [{ src, bytes: 40000 }], 3)![scriptSizeKey(src)].bytes, 40000);
  const many = Object.fromEntries(Array.from({ length: MAX_SCRIPT_SIZES }, (_, i) => [`h/${i}`, { bytes: 1, at: i + 10 }]));
  const capped = withSizes(many, [{ src, bytes: 5 }], 999)!;
  assert.equal(Object.keys(capped).length, MAX_SCRIPT_SIZES);
  assert.equal(capped['h/0'], undefined);
});

test('DY\'s scripts run in time: the time from navigation start, split, with no verdict until a limit is set', () => {
  const r = report();
  assert.equal(status(r, 'setup.timing'), 'na');
  assert.equal(detail(r, 'setup.timing'),
    "api_dynamic.js ran 90 ms after the page began: 32 ms waiting before the browser asked for it, 48 ms downloading it, 10 ms running it. Before the page's load event (500 ms).");
  const cached = report({ memory: true });
  assert.equal(detail(cached, 'setup.timing'),
    "api_dynamic.js ran 90 ms after the page began: 25 ms waiting before the browser asked for it, 0 ms downloading it from the cache, 65 ms running it. Before the page's load event (500 ms).");
  assert.equal(status(report({ blocked: 'net::ERR_BLOCKED_BY_CLIENT' }), 'setup.timing'), 'unknown');
  assert.equal(status(report({ files: ['static'] }), 'setup.timing'), undefined, 'only when api_dynamic.js is on the page');

  const row = r.scripts[0];
  const late = timingCheck({ ...row, start: 900, end: 910, ran: 950 }, false, 0, 600, 800);
  assert.equal(late.status, 'differs');
  assert.match(late.detail, /950 ms after the page began: 900 ms waiting .* After the page's load event \(600 ms\)\. The limit is 800 ms\.$/);
  assert.match(late.fix ?? '', /higher in the <head>/);
  assert.equal(timingCheck(row, false, 0, 500, 800).status, 'ok');
  assert.equal(timingCheck(row, true, 0, 500).status, 'unknown');
  assert.equal(timingCheck({ ...row, ran: null }, false, 0, null).detail, "api_dynamic.js hasn't run yet.");
});
