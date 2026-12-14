import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportsOf } from '../src/checks/findings.ts';
import { qaReport } from '../src/checks/qa.ts';
import {
  changedChecks,
  checksOf,
  messageText,
  nowOf,
  packName,
  PACK_FORMAT,
  qaOf,
  readPack,
  reportHtml,
  whenText,
  type CheckAt,
  type ReportPack,
} from '../src/checks/report-pack.ts';
import { crc32, isZip, unzip, zip } from '../src/shared/zip.ts';
import { ADD, LINE, MINUTE, shopLoad, SYNC } from './journey.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

function shopLog() {
  const cart = [LINE('100245')];
  return [
    ...shopLoad(0, '/', { type: 'HOMEPAGE', data: [''] }, [SYNC([])]),
    ...shopLoad(MINUTE, '/p/100245', { type: 'PRODUCT', data: ['100245'] }, [SYNC([]), [1500, 'Add to Cart', { ...ADD('100245', cart), value: null }]]),
    ...shopLoad(2 * MINUTE, '/basket', { type: 'CART', data: [100245] }, [SYNC(cart)]),
  ];
}

function pack(o: Partial<ReportPack> = {}): ReportPack {
  const log = shopLog();
  const reports = reportsOf(log);
  const checks = checksOf(reports);
  const target = checks.find((c) => c.status === 'differs') ?? checks[0];
  return {
    format: PACK_FORMAT,
    made: '2026-12-13T23:41:00.000Z',
    tool: { name: 'Implementation Atomiser', version: '0.8.0' },
    by: 'Alex Morgan',
    note: { text: 'The value is sent. I checked in DevTools.', shouldSay: 'ok', how: ['DevTools'] },
    target: { kind: 'check', id: target.id, label: target.label, status: target.status, detail: target.detail, fix: target.fix ?? null, load: { url: 'https://www.example.com/p/100245', t: MINUTE } },
    where: { site: 'example.com', url: 'https://www.example.com/p/100245', panelPage: 'events', panelPageLabel: 'Events', source: { kind: 'tab', incognito: false } },
    browser: { chrome: '143.0.7499.40', os: 'macOS 15.2.0', language: 'en-GB', timeZone: 'Europe/London', panelWidth: 440, scale: 2 },
    dy: { sectionId: '8765432', region: 'us', setup: 'script', pageType: 'PRODUCT' },
    checks,
    qa: null,
    marks: { apiLogs: {}, triage: {} },
    picture: { width: 440, height: 2400, cut: false },
    files: ['report.html', 'atomiser.png', 'log.json', 'checks.json'],
    ...o,
  };
}

test('zip: what goes in comes out, deflated where that helps and stored where not', async () => {
  const text = enc.encode(JSON.stringify({ entries: Array.from({ length: 200 }, (_, i) => ({ i, name: 'Add to Cart' })) }));
  const png = Uint8Array.from({ length: 300 }, (_, i) => (i * 7919) % 251);
  const bytes = await zip([
    { name: 'log.json', data: text },
    { name: 'atomiser.png', data: png, store: true },
    { name: 'é note.txt', data: enc.encode('café') },
  ]);
  assert.ok(isZip(bytes));
  assert.ok(bytes.length < text.length, 'the JSON was deflated');
  const files = await unzip(bytes);
  assert.deepEqual([...files.keys()], ['log.json', 'atomiser.png', 'é note.txt']);
  assert.deepEqual(files.get('log.json'), text);
  assert.deepEqual(files.get('atomiser.png'), png);
  assert.equal(dec.decode(files.get('é note.txt')), 'café');
  assert.equal(crc32(enc.encode('123456789')), 0xcbf43926);
  assert.equal(isZip(enc.encode('{"log": []}')), false);
  await assert.rejects(unzip(enc.encode('not a zip at all, just some text')));
});

test('checks: every check in the reports, once, with where it was found', () => {
  const reports = reportsOf(shopLog());
  const checks = checksOf(reports);
  assert.ok(checks.length > 20, `${checks.length} checks`);
  for (const c of checks) {
    assert.match(c.where, /^(setup|context|events|api|experiences|identity|errors)\b/);
    assert.ok(['ok', 'differs', 'unknown', 'na'].includes(c.status));
  }
  // The Add to Cart with no value is one of them, on the Events page.
  assert.ok(checks.some((c) => c.where.startsWith('events') && c.status === 'differs'), 'the Add to Cart without a value differs');
  assert.ok(checks.some((c) => c.where.startsWith('context')) && checks.some((c) => c.where.startsWith('identity')));
  // The same log gives the same list.
  assert.deepEqual(checksOf(reportsOf(shopLog())), checks);
});

test('then and now: only checks whose status moved, and the reported one found again', () => {
  const then = checksOf(reportsOf(shopLog()));
  assert.deepEqual(changedChecks(then, then), []);
  const i = then.findIndex((c) => c.status === 'differs');
  const now: CheckAt[] = then.map((c, j) => (j === i ? { ...c, status: 'ok', detail: 'Sent with its value.' } : c));
  const moved = changedChecks(then, now);
  assert.equal(moved.length, 1);
  assert.equal(moved[0].then.status, 'differs');
  assert.equal(moved[0].now?.status, 'ok');
  // A check this build no longer makes.
  assert.equal(changedChecks(then, now.filter((_, j) => j !== i))[0].now, null);
  const p = pack();
  // Found by where it sat in the pack's list, though its detail reads differently now.
  assert.equal(nowOf({ ...p.target, id: then[i].id, label: then[i].label, detail: then[i].detail }, then, now)?.detail, 'Sent with its value.');
  assert.equal(nowOf({ ...p.target, id: 'no.such.check' }, then, now), null);
});

test('message: what it’s about, said and should say, the note, who, and the file', () => {
  const p = pack();
  const m = messageText(p, packName('example.com', new Date(2026, 11, 13, 23, 41)));
  const lines = m.split('\n');
  assert.equal(lines[0], 'Something looks wrong in the Implementation Atomiser 0.8.0');
  assert.equal(lines[1], 'Site: example.com, Events page, 13 Dec 2026, 23:41');
  assert.equal(lines[2], `Check: ${p.target.label}`);
  assert.equal(lines[3], 'It said: Differs. It should say: As DY expects.');
  assert.equal(lines[4], 'What’s wrong: The value is sent. I checked in DevTools.');
  assert.equal(lines[5], 'How I know: DevTools');
  assert.equal(lines[6], 'From: Alex Morgan');
  assert.equal(lines[7], 'The pack is attached: atomiser-report-example.com-2026-12-13-2341.zip');
  // The whole page, from a file, with nothing else said.
  const page = messageText(pack({ by: null, note: { text: 'Odd page.', shouldSay: null, how: [] }, target: { kind: 'page', id: null, label: 'The Events page as a whole', status: null, detail: null, fix: null, load: null }, where: { ...p.where, source: { kind: 'har', name: 'shop.har', incognito: null } } }), 'x.zip');
  assert.deepEqual(page.split('\n').slice(1), ['Site: example.com, Events page, 13 Dec 2026, 23:41', 'Read from: shop.har', 'About: the Events page as a whole', 'What’s wrong: Odd page.', 'The pack is attached: x.zip']);
});

test('report.html: one page, no outside links, the note escaped, the picture inline', () => {
  const p = pack({ note: { text: 'It said <b>Differs</b> & it isn’t', shouldSay: 'ok', how: ['DevTools', 'DY’s API logs'] } });
  const html = reportHtml(p, 'data:image/png;base64,iVBORw0KGgo=');
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('It said &lt;b&gt;Differs&lt;/b&gt; &amp; it isn’t'));
  assert.ok(!html.includes('<b>Differs</b>'));
  assert.ok(html.includes('<img src="data:image/png;base64,iVBORw0KGgo='));
  assert.ok(html.includes('From Alex Morgan · 13 Dec 2026, 23:41 (Europe/London)'));
  assert.ok(html.includes('How they know: DevTools, DY’s API logs'));
  assert.ok(html.includes('Chrome 143.0.7499.40 on macOS 15.2.0'));
  assert.ok(html.includes('The live tab, a normal window (not incognito)'));
  assert.doesNotMatch(html, /\b(src|href)="https?:/);
  assert.ok(!reportHtml(p, null).includes('<img'));
});

test('checks.json reads back; anything else is not a pack', () => {
  const p = pack({ qa: qaOf(qaReport(shopLog(), 0, [])) });
  const back = readPack(JSON.stringify(p));
  assert.deepEqual(back, p);
  assert.ok(back!.qa!.steps.some((s) => s.id === 'product'));
  assert.equal(readPack('{"tool":"Implementation Atomiser","entries":[]}'), null);
  assert.equal(readPack('not json'), null);
});

test('names and times: the site and the local minute, like Download log', () => {
  assert.equal(packName('shop.example.co.uk', new Date(2026, 11, 13, 9, 5)), 'atomiser-report-shop.example.co.uk-2026-12-13-0905.zip');
  assert.equal(packName(null, new Date(2026, 0, 2, 3, 4)), 'atomiser-report-site-2026-01-02-0304.zip');
  assert.equal(whenText('2026-07-01T12:30:00.000Z', 'Europe/London'), '1 Jul 2026, 13:30');
  assert.equal(whenText('2026-12-14T00:08:00.000Z', 'Europe/London'), '14 Dec 2026, 00:08');
});
