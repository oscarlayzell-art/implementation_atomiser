import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  apiReport,
  FIX_API_FIRST,
  FIX_CLICKS,
  FIX_COOKIES,
  FIX_DECISIONS,
  FIX_ENGAGEMENT,
  FIX_FIRST_ALONE,
  FIX_IDS_MATCH,
  FIX_IDS_SENT,
  FIX_ONE_DEVICE,
  FIX_SERVER,
  pairAnswers,
  looksLikeCode,
  returnedText,
  SESSION_BY_SCRIPT,
  type ApiReport,
} from '../src/checks/api.ts';
import { apiLogsUrl } from '../src/shared/dy.ts';
import { blindCookieReads } from '../src/shared/log.ts';
import { chooseAnswer, compactApiNote, controlBucket, MAX_SLOTS } from '../src/shared/api.ts';
import { MAX_TEXT } from '../src/shared/decode.ts';
import { decisionHash } from '../src/shared/dyids.ts';
import { hash53 } from '../src/shared/hash.ts';
import type { DyRequestEntry, LogEntry } from '../src/shared/log.ts';
import {
  answer,
  CHOOSE_URL,
  choose,
  cookie,
  cookieChange,
  decision,
  decisionIdFor,
  DYID,
  engagement,
  idsNote,
  load,
  noDecision,
  note,
  recs,
  SESSION,
  SITE,
  slotIdFor,
  snapshot,
  T0,
  userClick,
  YEAR_S,
} from './fixtures.ts';

const DAY = 86_400_000;
const at = (ms: number) => T0 + ms;

/** A returning visitor's cookies, read before the first call. */
function known(t = at(1)): LogEntry {
  return snapshot(t, [
    cookie('_dyid', DYID, { expirationDate: (T0 + 30 * DAY) / 1000 }),
    cookie('_dyid_server', DYID),
    cookie('_dyjsession', SESSION, { expirationDate: (T0 + 30 * 60_000) / 1000 }),
  ]);
}

/** One load of a returning visitor (scripts run by +130 ms), with these entries added. */
function visit(extra: LogEntry[], sent = ['_dyid', '_dyid_server', '_dyjsession']): LogEntry[] {
  return [...load({ sent }), known(), ...extra];
}

function find(r: ApiReport, id: string) {
  return [...r.checks, ...r.loads.flatMap((l) => l.checks)].find((c) => c.id === id);
}

test('script first: a returning visitor’s Choose and Engagement calls pass every check', () => {
  const log = visit([
    ...choose(at(600), {
      answer: answer([decision('Hero banner', 'dec-1'), recs('PDP similar items', 'dec-2', [['SKU-1', 'slot-aaa'], ['SKU-2', 'slot-bbb']]), noDecision('Free delivery bar')], [
        { name: '_dyid_server', value: DYID, maxAge: YEAR_S },
        { name: '_dyjsession', value: SESSION, maxAge: 1800 },
      ]),
    }),
    // The page writes back what Choose returned.
    cookieChange(at(700), '_dyid_server', DYID, YEAR_S),
    cookieChange(at(701), '_dyjsession', SESSION, 1800),
    engagement(at(5000), [{ type: 'CLICK', decisionId: 'dec-1', variations: [2000001] }]),
    engagement(at(6000), [{ type: 'SLOT_CLICK', slotId: 'slot-bbb' }]),
  ]);
  const r = apiReport(log);
  assert.equal(r.setup.label, 'script + API · script first');
  assert.deepEqual(r.setup.type, { name: 'Hybrid', detail: 'Script first' });
  assert.match(r.setup.detail, /the first Choose went out after DY’s script ran/);
  assert.deepEqual(r.counts, { choose: 1, engagement: 2, other: 0, failed: 0, server: 0 });
  const call = r.calls[0];
  assert.deepEqual(call.idRows.map((x) => [x.field, x.status, x.text]), [
    ['user.dyid', 'ok', 'Same as _dyid'],
    ['user.dyid_server', 'ok', 'Same as _dyid_server'],
    ['session.dy', 'ok', 'Same as _dyjsession'],
  ]);
  assert.deepEqual(call.answer?.choices.map((c) => [c.name, c.type, returnedText(c)]), [
    ['Hero banner', 'DECISION', 'Variation B'],
    ['PDP similar items', 'RECS_DECISION', '2 products'],
    ['Free delivery bar', 'NO_DECISION', 'nothing'],
  ]);
  assert.deepEqual(call.cookieRows.map((x) => x.status), ['ok', 'ok']);
  const rows = r.calls.flatMap((c) => c.engagementRows);
  assert.deepEqual(rows.map((x) => [x.status, x.campaign]), [['ok', 'Hero banner'], ['ok', 'PDP similar items']]);
  assert.match(rows[1].text, /slotId matches the Choose response for PDP similar items, slot 2 \(SKU SKU-2\)/);
  for (const id of ['api.ids-sent', 'api.ids-match', 'api.one-device', 'api.cookies-set', 'api.engagement-ids', 'api.failed']) {
    assert.equal(find(r, id)?.status, 'ok', id);
  }
  // A server's calls never reach the browser: seeing no sign of them can't rule them out.
  const server = find(r, 'api.server')!;
  assert.equal(server.status, 'unknown');
  assert.match(server.detail, /^None seen in the browser: the pages held no DY decision or slot IDs beyond those Choose in the browser returned, .*\. Every engagement named an ID a Choose in the browser returned\. A server’s calls never reach the browser/);
  assert.equal(server.fix, FIX_SERVER);
  assert.equal(find(r, 'api.decisions'), undefined, 'one NO_DECISION among decisions is fine');
});

test('a Choose without IDs while the cookies exist differs, and says which were missing', () => {
  const r = apiReport(visit(choose(at(600), { ids: { dyid: DYID } })));
  const c = find(r, 'api.ids-sent')!;
  assert.equal(c.status, 'differs');
  assert.match(c.detail, /without user\.dyid_server and session\.dy, though the cookie was on the page/);
  assert.equal(c.fix, FIX_IDS_SENT);
  assert.deepEqual(r.calls[0].idRows.map((x) => x.status), ['ok', 'differs', 'differs']);
});

test('IDs that differ from the page’s cookies differ, shown by their last characters only', () => {
  const r = apiReport(visit(choose(at(600), { ids: { dyid: '999', dyid_server: DYID, session: SESSION } })));
  const c = find(r, 'api.ids-match')!;
  assert.equal(c.status, 'differs');
  assert.equal(c.fix, FIX_IDS_MATCH);
  assert.equal(r.calls[0].idRows[0].text, 'Differs from _dyid (…6789)');
  // The dyid sent differs from the dyid_server sent: two devices in one call.
  assert.equal(find(r, 'api.one-device')?.status, 'differs');
  assert.equal(find(r, 'api.one-device')?.fix, FIX_ONE_DEVICE);
});

test('calls that send two different devices differ on one-device even when each matches the cookie then', () => {
  const other = '5555555555555555555';
  const log = visit([
    ...choose(at(600)),
    cookieChange(at(900), '_dyid', other, 30 * 86400),
    cookieChange(at(901), '_dyid_server', other, YEAR_S),
    ...choose(at(1500), { ids: { dyid: other, dyid_server: other, session: SESSION } }),
  ]);
  const r = apiReport(log);
  assert.equal(find(r, 'api.ids-match')?.status, 'ok');
  const c = find(r, 'api.one-device')!;
  assert.equal(c.status, 'differs');
  assert.match(c.detail, /2 different dyid values \(…6789, …5555\)/);
});

/** A first visit: the page request carries no DY cookies, and Choose goes out before the script. */
function firstVisit(over: { setAt?: number; scriptDyid?: string; answerAt?: number }): LogEntry[] {
  const X = '7777777777777777777';
  const answerAt = over.answerAt ?? 60;
  return [
    ...load({ sent: [] }),
    ...choose(at(20), { ids: null, ms: answerAt - 20, answer: answer([decision('Hero banner', 'dec-1')], [{ name: '_dyid_server', value: X, maxAge: YEAR_S }, { name: '_dyjsession', value: 'sess-new', maxAge: 1800 }]) }),
    cookieChange(at(over.setAt ?? 70), '_dyid_server', X, YEAR_S),
    cookieChange(at((over.setAt ?? 70) + 1), '_dyjsession', 'sess-new', 1800),
    // DY's script settles on its _dyid as it runs (api_static.js ran at +130 ms).
    cookieChange(at(128), '_dyid', over.scriptDyid ?? X, 30 * 86400),
    snapshot(at(600), [cookie('_dyid', over.scriptDyid ?? X), cookie('_dyid_server', X), cookie('_dyjsession', 'sess-new', { expirationDate: (at(71) + 1800_000) / 1000 })]),
  ];
}

test('API first on a first visit: no IDs is fine, and the script keeps the IDs Choose returned when they’re set in time', () => {
  const r = apiReport(firstVisit({}));
  assert.equal(r.setup.label, 'script + API · Choose first');
  assert.deepEqual(r.setup.type, { name: 'Hybrid', detail: 'API first' });
  assert.deepEqual(r.calls[0].idRows.map((x) => x.status), ['ok', 'ok', 'ok']);
  assert.match(r.calls[0].idRows[0].text, /fine on a first visit/);
  const c = find(r, 'api.first-cookies')!;
  assert.equal(c.status, 'ok');
  assert.match(c.detail, /_dyid_server was set at \+70 ms and _dyjsession was set at \+71 ms; api_static\.js ran at \+130 ms/);
  assert.equal(find(r, 'api.ids-sent')?.status, 'ok');
});

test('API first: a script that runs before the returned cookies are set and makes its own _dyid differs', () => {
  const r = apiReport(firstVisit({ answerAt: 200, setAt: 210, scriptDyid: '8888888888888888888' }));
  const c = find(r, 'api.first-cookies')!;
  assert.equal(c.status, 'differs');
  assert.match(c.detail, /made a different _dyid \(…8888\), so the visitor is split/);
  assert.equal(c.fix, FIX_API_FIRST);
});

test('two Choose calls sent together without IDs that get different IDs back differ', () => {
  const log = [
    ...load({ sent: [] }),
    ...choose(at(20), { ids: null, names: ['A'], answer: answer([decision('A', 'dec-a')], [{ name: '_dyid_server', value: '111', maxAge: YEAR_S }]) }),
    ...choose(at(25), { ids: null, names: ['B'], answer: answer([decision('B', 'dec-b')], [{ name: '_dyid_server', value: '222', maxAge: YEAR_S }]) }),
  ];
  const r = apiReport(log);
  const c = find(r, 'api.first-alone')!;
  assert.equal(c.status, 'differs');
  assert.match(c.detail, /2 Choose calls on this page went out together without IDs and got 2 different _dyid_server values back/);
  assert.equal(c.fix, FIX_FIRST_ALONE);
});

test('answers pair with their requests by the body’s fingerprint, even when they come back out of order', () => {
  const a = choose(at(600), { names: ['A'], ms: 300, answer: answer([decision('A', 'dec-a')]) });
  const b = choose(at(610), { names: ['B'], ms: 50, answer: answer([decision('B', 'dec-b')]) });
  const log = visit([...a, ...b]);
  const reqs = log.filter((e): e is DyRequestEntry => e.k === 'dy' && e.kind === 'choose');
  const pairs = pairAnswers(reqs, log);
  assert.equal(pairs.get(reqs[0]), a[1]);
  assert.equal(pairs.get(reqs[1]), b[1]);
  const r = apiReport(log);
  assert.deepEqual(r.calls.map((c) => c.answer?.choices[0].name), ['A', 'B']);
});

test('without fingerprints (older logs), each answer pairs with the earliest call to the same address', () => {
  const log = visit([...choose(at(600), { names: ['A'], noHash: true, answer: answer([decision('A', 'dec-a')]) }), ...choose(at(2000), { names: ['B'], noHash: true, answer: answer([decision('B', 'dec-b')]) })]);
  const r = apiReport(log);
  assert.deepEqual(r.calls.map((c) => c.answer?.choices[0].name), ['A', 'B']);
});

test('an engagement whose decision no Choose returned differs, and counts as a sign of Choose on the server', () => {
  const r = apiReport(visit([...choose(at(600)), engagement(at(5000), [{ type: 'CLICK', decisionId: 'dec-other' }])]));
  const c = find(r, 'api.engagement-ids')!;
  assert.equal(c.status, 'differs');
  assert.equal(c.fix, FIX_ENGAGEMENT);
  const s = find(r, 'api.server')!;
  assert.equal(s.status, 'unknown');
  assert.match(s.detail, /1 engagement named a decision or slot no Choose in the browser returned/);
  assert.equal(s.fix, FIX_SERVER);
});

test('engagements with no Choose in the browser at all point to Choose on the server', () => {
  const r = apiReport(visit([engagement(at(5000), [{ type: 'CLICK', decisionId: 'dec-1' }])]));
  assert.equal(r.setup.label, 'script + API · Choose not in the browser');
  assert.equal(find(r, 'api.engagement-ids')?.status, 'unknown');
  assert.equal(find(r, 'api.server')?.status, 'unknown');
});

test('a slot click still matches a Choose answer an older build cut short, by its text', () => {
  const slots: Array<[string, string]> = Array.from({ length: 120 }, (_, i) => [`SKU-${i}`, `slot-${'x'.repeat(300)}-${i}`]);
  const big = answer([{ ...recs('PLP sort', 'dec-s', slots), type: 'SORTING_DECISION' }]);
  const r = apiReport(visit([...choose(at(600), { noHash: true, cutAt: 32_768, answer: big }), engagement(at(5000), [{ type: 'SLOT_CLICK', slotId: slots[3][1] }])]));
  assert.equal(r.calls[0].answer, null);
  assert.equal(r.calls[0].answerCut, true);
  assert.equal(r.calls[1].engagementRows[0].status, 'ok');
});

test('every campaign NO_DECISION differs, unless the visitor’s bucket is in the global control group', () => {
  const none = choose(at(600), { answer: answer([noDecision('A'), noDecision('B')]) });
  const outside = apiReport(visit(none));
  const c = find(outside, 'api.decisions')!;
  assert.equal(c.status, 'differs');
  assert.match(c.detail, /All 2 campaigns Choose returned on this page came back NO_DECISION\. The visitor’s ID \(_dyid\) falls in bucket 74 of 0–99, outside/);
  assert.equal(c.fix, FIX_DECISIONS);

  const control = '13510798882111488';
  const log = [...load({ sent: ['_dyid', '_dyid_server', '_dyjsession'] }), snapshot(at(1), [cookie('_dyid', control), cookie('_dyid_server', control), cookie('_dyjsession', SESSION)]), ...choose(at(600), { ids: { dyid: control, dyid_server: control, session: SESSION }, answer: answer([noDecision('A')]) })];
  const inside = apiReport(log);
  const d = find(inside, 'api.decisions')!;
  assert.equal(d.status, 'unknown');
  assert.match(d.detail, /bucket 3 of 0–99, inside the global control group/);
  assert.equal(d.fix, FIX_DECISIONS);
  assert.deepEqual(inside.bucket, { bucket: 3, from: '_dyid', control: true });
});

test('a cookie Choose returned that the page never refreshes differs', () => {
  const log = [
    ...load({ sent: ['_dyid', '_dyid_server', '_dyjsession'] }),
    // _dyid_server was last set 200 days ago, so it has 165 days left.
    snapshot(at(1), [cookie('_dyid', DYID), cookie('_dyid_server', DYID, { expirationDate: (T0 + 165 * DAY) / 1000 }), cookie('_dyjsession', SESSION)]),
    ...choose(at(600), { answer: answer([decision('Hero banner', 'dec-1')], [{ name: '_dyid_server', value: DYID, maxAge: YEAR_S }]) }),
    snapshot(at(4000), [cookie('_dyid', DYID), cookie('_dyid_server', DYID, { expirationDate: (T0 + 165 * DAY) / 1000 }), cookie('_dyjsession', SESSION)]),
  ];
  const r = apiReport(log);
  assert.equal(r.calls[0].cookieRows[0].status, 'differs');
  assert.match(r.calls[0].cookieRows[0].text, /expires 200 days sooner than the maxAge Choose returned: not refreshed/);
  assert.equal(find(r, 'api.cookies-set')?.fix, FIX_COOKIES);
});

test('a page response that sets _dyid_server on a first visit is a sign of Choose on the server', () => {
  const log = [
    ...load({ sent: [] }),
    { k: 'site-set-cookie' as const, t: at(3), url: `${SITE}/`, type: 'main_frame', status: 200, cookies: [{ name: '_dyid_server', value: '42', secure: true, httpOnly: false, maxAge: YEAR_S }] },
  ];
  const r = apiReport(log);
  assert.equal(r.setup.label, 'script only');
  assert.deepEqual(r.setup.type, { name: 'Client-side', detail: 'No API calls seen' });
  const s = find(r, 'api.server')!;
  assert.equal(s.status, 'unknown');
  assert.match(s.detail, /On a first visit \(no DY cookies sent\), the page response set _dyid_server/);
});

test('failed calls count and differ', () => {
  const r = apiReport(visit(choose(at(600), { status: 422 })));
  assert.equal(r.counts.failed, 1);
  assert.equal(find(r, 'api.failed')?.status, 'differs');
});

test('the background keeps a Choose answer’s campaigns and slots, and only the start of its text', () => {
  const slots: Array<[string, string]> = Array.from({ length: 250 }, (_, i) => [`SKU-${i}`, `slot-${'y'.repeat(200)}-${i}`]);
  const text = JSON.stringify(answer([recs('Big', 'dec-big', slots)], [{ name: '_dyjsession', value: 's', maxAge: 1800 }]));
  assert.ok(text.length > MAX_TEXT);
  const out = compactApiNote({ url: CHOOSE_URL, method: 'POST', status: 200, body: text }) as Record<string, unknown>;
  assert.equal((out.body as string).length, MAX_TEXT);
  assert.equal(out.cut, true);
  assert.equal(out.bytes, text.length);
  const kept = out.api as NonNullable<ReturnType<typeof chooseAnswer>>;
  assert.equal(kept.choices[0].variations[0].slots.length, MAX_SLOTS);
  assert.equal(kept.choices[0].variations[0].slotCount, 250);
  assert.equal(kept.choices[0].variations[0].slots[7].slot, hash53(slots[7][1]));
  assert.deepEqual(kept.cookies, [{ name: '_dyjsession', value: 's', maxAge: 1800 }]);
  // Not an API host: left alone.
  const other = { url: 'https://cdn.example.com/x', body: 'x'.repeat(MAX_TEXT + 10) };
  assert.equal(compactApiNote(other), other);
});

test('the control bucket follows DY’s evaluator: the high 32 bits, shifted by 20, modulo 100', () => {
  // Worked out independently: ((id mod 2^64) >> 32 >>> 20) % 100.
  assert.equal(controlBucket('1234567890123456789'), 74);
  assert.equal(controlBucket('-4242424242424242424'), 53);
  assert.equal(controlBucket('13510798882111488'), 3);
  assert.equal(controlBucket('-1'), 95);
  assert.equal(controlBucket('9223372036854775807'), 47);
  assert.equal(controlBucket('-9223372036854775808'), 48);
  assert.equal(controlBucket('not-an-id'), null);
});

// ---- Content a Choose on the customer's server picked ---------------------------------------------

test('a page holding IDs no Choose in the browser returned reads as Choose on the customer’s server', () => {
  const dec = decisionIdFor([2000001]);
  const r = apiReport(visit([idsNote(at(900), [dec, slotIdFor('SKU-1', dec, 1), slotIdFor('SKU-2', dec, 2)], '#recs … div.tile')]));
  assert.equal(r.setup.label, 'script + API · Choose on the server');
  assert.deepEqual(r.setup.type, { name: 'Hybrid', detail: 'Choose on the server' });
  assert.match(r.setup.detail, /no page called Choose from the browser\. The page held IDs of 1 Choose decision \(2 products\) that no Choose in the browser returned, so the customer’s server called Choose\./);
  assert.equal(r.counts.server, 1);
  assert.deepEqual(r.server.map((c) => [c.variations, c.slots.map((x) => x.sku), c.where]), [[[2000001], ['SKU-1', 'SKU-2'], ['#recs … div.tile']]]);
  assert.equal(r.loads.at(-1)!.server.length, 1);
  const s = find(r, 'api.server')!;
  assert.equal(s.status, 'unknown');
  assert.match(s.detail, /^The page held IDs of 1 Choose decision \(2 products\) that no Choose in the browser returned, in #recs … div\.tile: a Choose on the customer’s server picked them\./);
  assert.equal(s.fix, FIX_SERVER);
});

test('IDs a Choose in the browser returned belong to the browser, not the server', () => {
  const dec = decisionIdFor([2000001]);
  const slot = slotIdFor('SKU-1', dec);
  const r = apiReport(visit([...choose(at(600), { answer: answer([recs('PDP recs', dec, [['SKU-1', slot]])]) }), idsNote(at(900), [slot, dec], '#recs')]));
  assert.equal(r.counts.server, 0);
  assert.equal(r.setup.label, 'script + API · script first');
});

test('IDs in the site’s own answers count too, named by the answer’s address', () => {
  const r = apiReport(visit([idsNote(at(900), [decisionIdFor([2000002], 2)], '', 'response', `${SITE}/api/recs`)]));
  assert.match(find(r, 'api.server')!.detail, /IDs of 1 Choose decision that no Choose in the browser returned, in the site’s own answer from \/api\/recs: /);
});

test('a click on what the server picked: reported by a SLOT_CLICK from the browser, or left to the server', () => {
  const dec = decisionIdFor([2000001]);
  const slot = slotIdFor('SKU-1', dec);
  const page = idsNote(at(900), [slot], '#recs … div.tile');
  const click = userClick(at(3000), 'Add', { hashes: [hash53(slot)], decisions: [decisionHash(dec)], count: 1, where: '#recs … div.tile' });

  const silent = apiReport(visit([page, click]));
  const c = find(silent, 'api.clicks')!;
  assert.equal(c.status, 'unknown');
  assert.match(c.detail, /^No CLICK or SLOT_CLICK naming it left the browser after your click on content Choose picked \(“Add” in #recs … div\.tile\)\. A Choose on the customer’s server picked that content/);
  assert.equal(c.fix, FIX_CLICKS);
  assert.equal(silent.loads.at(-1)!.clicks.length, 1);

  const heard = apiReport(visit([page, click, engagement(at(3100), [{ type: 'SLOT_CLICK', slotId: slot }])]));
  assert.equal(find(heard, 'api.clicks')?.status, 'ok');
  assert.equal(find(heard, 'api.clicks')?.detail, 'Your click on content Choose picked was followed by SLOT_CLICK naming it, from the browser.');
  const row = heard.calls[0].engagementRows[0];
  assert.equal(row.status, 'ok');
  assert.equal(row.text, 'slotId matches one the page got from a Choose on the customer’s server (SKU SKU-1), variation 2000001');
  assert.equal(find(heard, 'api.engagement-ids')?.status, 'ok');
});

test('a click on one slot keeps its place, SKU, name and whole slotId for DY’s API logs', () => {
  const dec = decisionIdFor([2000001]);
  const slots = ['SKU-1', 'SKU-2', 'SKU-3'].map((sku, i) => slotIdFor(sku, dec, i + 1));
  const page = idsNote(at(900), slots, '#recs … div.tile');
  const on = (slot: string, raw?: string) =>
    userClick(at(3000), 'KI', { hashes: [hash53(slot)], decisions: [decisionHash(dec)], count: 1, where: '#recs-slide03', ...(raw ? { slot: { id: raw, sku: 'SKU-3' } } : {}) }, `${SITE}/`, { 'aria-label': 'Ultralight sneaker' });

  const c = apiReport(visit([page, on(slots[2], slots[2])])).loads.at(-1)!.clicks[0];
  assert.deepEqual(c.slot, { id: slots[2], sku: 'SKU-3', n: 3, variations: [2000001] });
  assert.equal(c.label, 'Ultralight sneaker');

  // Builds before 0.7.34 kept only its fingerprint; a slotId that isn't the clicked slot's is never shown.
  assert.deepEqual(apiReport(visit([page, on(slots[2])])).loads.at(-1)!.clicks[0].slot, { id: null, sku: 'SKU-3', n: 3, variations: [2000001] });
  assert.equal(apiReport(visit([page, on(slots[2], slots[0])])).loads.at(-1)!.clicks[0].slot?.id, null);
});

test('a click on a tile holding no IDs counts by the product it opened, when a slot this route got named it', () => {
  const dec = decisionIdFor([2000001]);
  const slot = slotIdFor('SKU-7', dec, 1);
  const held = idsNote(at(900), [dec, slot, slotIdFor('SKU-8', dec, 2)], '', 'response', `${SITE}/api/recs`);
  // A single-page site: the tile click pushes the product's address, then the page sets its context.
  const opens = (t: number, sku: string) => [
    userClick(at(t), '\u200b'),
    note(at(t + 100), 'url-change', { how: 'pushState', url: `${SITE}/p/${sku.toLowerCase()}?variant=${sku}` }),
    note(at(t + 400), 'context-changed', { value: { type: 'PRODUCT', data: [sku], lng: 'en_GB' }, how: 'set', by: ['https://www.example.com/app.js:1:200'] }, `${SITE}/p/${sku.toLowerCase()}`),
  ];

  const heard = apiReport(visit([held, ...opens(3000, 'SKU-7'), engagement(at(3600), [{ type: 'SLOT_CLICK', slotId: slot }]), userClick(at(9000), 'Logo')]));
  const ok = find(heard, 'api.clicks')!;
  assert.equal(ok.status, 'ok');
  assert.equal(ok.detail, 'Your click on content Choose picked was followed by SLOT_CLICK naming it, from the browser. It counts by the product it opened: a slot the server’s Choose picked for that page named SKU-7, though the tile held no IDs. Your other click didn’t open a product Choose picked or land on an element holding its IDs.');
  const click = heard.loads.at(-1)!.clicks[0];
  assert.equal(click.opened, 'SKU-7');
  assert.equal(click.text, '', 'invisible characters dropped');
  assert.equal(click.where, 'answer /api/recs');

  const silent = find(apiReport(visit([held, ...opens(3000, 'SKU-7')])), 'api.clicks')!;
  assert.equal(silent.status, 'unknown');
  assert.match(silent.detail, /^No CLICK or SLOT_CLICK naming it left the browser after your click on content Choose picked \(the click that opened SKU-7\)\. It counts by the product it opened: .* The same product can also show outside DY’s content, so check which tile was clicked\. A Choose on the customer’s server picked that content/);

  // The slot came with an earlier route: that content was gone once the address changed.
  const moved = apiReport(visit([held, note(at(2000), 'url-change', { how: 'pushState', url: `${SITE}/other` }), ...opens(3000, 'SKU-7')]));
  assert.equal(moved.loads.at(-1)!.clicks.length, 0);
  assert.match(find(moved, 'api.clicks')!.detail, /^Your click didn’t land on an element holding the IDs/);

  // A product no slot named isn't placed either.
  assert.equal(apiReport(visit([held, ...opens(3000, 'SKU-99')])).loads.at(-1)!.clicks.length, 0);
});

test('text an older build read as an ID, naming no variations, is left out, and so are clicks credited to it', () => {
  // Builds before 0.3.3 kept such text: a script's file name and a link on a real page.
  const fake = note(at(900), 'dy-ids', { source: 'page', how: 'dom-ready', items: [{ kind: 'decision', hash: 'h-fake', decision: 'd-fake', variations: [], sku: null, where: 'script', attr: 'src' }] });
  const click = userClick(at(3000), 'Logo', { hashes: ['h-fake'], decisions: ['d-fake'], count: 1, where: 'html' });
  const r = apiReport(visit([fake, click]));
  assert.equal(r.counts.server, 0);
  assert.equal(find(r, 'api.clicks'), undefined);
  assert.match(find(r, 'api.server')!.detail, /^None seen in the browser/);
});

test('clicks on pages whose server-picked IDs sit in data, not on the content, can’t be placed', () => {
  const held = idsNote(at(900), [decisionIdFor([2000002], 2)], '', 'response', `${SITE}/api/recs`);
  const one = apiReport(visit([held, userClick(at(3000), 'A product')]));
  const c = find(one, 'api.clicks')!;
  assert.equal(c.status, 'unknown');
  assert.equal(c.detail, 'Your click didn’t land on an element holding the IDs of what the server’s Choose picked: the pages kept them in the site’s own answer from /api/recs, not on the content shown, so whether it was on that content can’t be told. No CLICK or SLOT_CLICK left the browser on this visit, so if those clicks reach DY, the customer’s server reports them: ask whether it does.');
  assert.equal(c.fix, FIX_CLICKS);
  // Nothing to say without a click.
  assert.equal(find(apiReport(visit([held])), 'api.clicks'), undefined);
});

test('script first, a _dyjsession Choose returned that the page leaves alone is DY’s script’s to keep', () => {
  const log = visit([
    ...choose(at(600), { answer: answer([decision('Hero banner', 'dec-1')], [{ name: '_dyid_server', value: DYID, maxAge: YEAR_S }, { name: '_dyjsession', value: 'other-session', maxAge: 1800 }]) }),
    cookieChange(at(700), '_dyid_server', DYID, YEAR_S),
  ]);
  const r = apiReport(log);
  assert.equal(r.loads[0].setup, 'script-first');
  assert.deepEqual(r.calls[0].cookieRows.map((x) => [x.cookie.name, x.status]), [['_dyid_server', 'ok'], ['_dyjsession', 'na']]);
  assert.equal(r.calls[0].cookieRows[1].text, SESSION_BY_SCRIPT);
  assert.equal(find(r, 'api.cookies-set')?.status, 'ok');
});

test('cookie reads from another cookie store (an incognito tab before 0.6.2) are left out', () => {
  const OLD = '1111111111111111111';
  const oldJar = () => [cookie('_dyid', OLD), cookie('_dyid_server', OLD), cookie('_dyjsession', 'old-session')];
  const log = [
    ...load({ sent: [] }),
    // The profile's own store, from an earlier visit, read while the tab's own cookies change.
    snapshot(at(1), oldJar()),
    cookieChange(at(300), '_dyid', DYID, 30 * 86400),
    cookieChange(at(301), '_dyid_server', DYID, YEAR_S),
    cookieChange(at(302), '_dyjsession', SESSION, 1800),
    snapshot(at(2000), oldJar()),
    ...choose(at(2500), { answer: answer([decision('Hero banner', 'dec-1')], [{ name: '_dyid_server', value: DYID, maxAge: YEAR_S }, { name: '_dyjsession', value: SESSION, maxAge: 1800 }]) }),
    cookieChange(at(2800), '_dyid_server', DYID, YEAR_S),
    cookieChange(at(2801), '_dyjsession', SESSION, 1800),
    snapshot(at(6000), oldJar()),
  ];
  assert.deepEqual([...blindCookieReads(log)], [at(2000), at(6000)]);
  const r = apiReport(log);
  assert.equal(find(r, 'api.ids-match')?.status, 'ok');
  assert.equal(find(r, 'api.cookies-set')?.status, 'ok');
});

test('a click label that is CSS or script is dropped, other text is kept', () => {
  assert.equal(looksLikeCode('/* Ocultamos el scroll nativo únicamente'), true);
  assert.equal(looksLikeCode('.dy-reco__item { display: none }'), true);
  assert.equal(looksLikeCode('var x = 1'), true);
  assert.equal(looksLikeCode('Away shirt 26/27 £90'), false);
  assert.equal(looksLikeCode('Add to basket'), false);
});

test('DY’s API logs link goes to the section’s data centre', () => {
  assert.equal(apiLogsUrl('9876543'), 'https://adm.dynamicyield.eu/r?redirectToSectionId=9876543#/r/api/logs');
  assert.equal(apiLogsUrl('8765432'), 'https://adm.dynamicyield.com/r?redirectToSectionId=8765432#/r/api/logs');
});

test('QA’s API engagement step: a click marked on the API page settles it at once, in one line', async () => {
  const { qaReport } = await import('../src/checks/qa.ts');
  const dec = decisionIdFor([2000001]);
  const slots = ['SKU-1', 'SKU-2'].map((sku, i) => slotIdFor(sku, dec, i + 1));
  const page = idsNote(at(900), slots, '#recs … div.tile');
  const t = at(3000);
  const log = visit([page, userClick(t, 'KI', { hashes: [hash53(slots[1])], decisions: [decisionHash(dec)], count: 1, where: '#recs-2' })]);
  const eng = (mark?: 'found' | 'missing', clock = 0) => qaReport(log, at(0), [], () => mark, clock).steps.find((s) => s.id === 'engagement')!;
  // The click is the last thing logged: unmarked, it waits; marked, it counts straight away.
  assert.equal(eng().status, 'todo');
  assert.deepEqual([eng('found').status, eng('found').text, eng('found').word, eng('found').goTo], ['ok', 'Your click found in DY’s API logs.', 'All found', undefined]);
  assert.deepEqual([eng('missing').status, eng('missing').text, eng('missing').word, eng('missing').goTo], ['differs', 'Your click isn’t in DY’s API logs.', '1 missing', 'api']);
  // The panel's clock ends the 10 s wait even when nothing else is logged.
  assert.deepEqual([eng(undefined, t + 10_500).status, eng(undefined, t + 10_500).text, eng(undefined, t + 10_500).word], ['missed', '1 click to check in DY’s API logs.', '1 to check']);
});

test('Choose sends the page’s own context: ok when it matches, differs when it kept another page’s (0.7.37)', () => {
  const product = { type: 'PRODUCT', data: ['SKU-1'] };
  const page = (extra: LogEntry[]) => [...load({ sent: ['_dyid', '_dyid_server', '_dyjsession'], contextValue: product }), known(), ...extra];
  const ok = find(apiReport(page(choose(at(600), { pageType: 'PRODUCT', pageData: ['SKU-1'] }))), 'api.context');
  assert.deepEqual([ok?.status, ok?.detail], ['ok', 'The Choose call sent the context the page had set (PRODUCT · SKU-1).']);

  // A single-page site's API call that still sends the last page's context.
  const stale = find(apiReport(page(choose(at(600), { pageType: 'CATEGORY', pageData: ['Men', 'Jackets'] }))), 'api.context');
  assert.equal(stale?.status, 'differs');
  assert.match(stale?.detail ?? '', /^The Choose at \+?[\d.,]+ ?m?s sent CATEGORY · Men › Jackets, but the page’s context was PRODUCT · SKU-1\.$/);
  assert.match(stale?.fix ?? '', /^Send DY\.recommendationContext’s type and data as Choose’s context\.page/);

  // Before the page set any context, there's nothing to compare with.
  const early = find(apiReport(page(choose(at(5), { pageType: 'PRODUCT', pageData: ['SKU-1'] }))), 'api.context');
  assert.equal(early?.status, 'na');
});

test('the implementation type, in a word: nothing seen, Pure API from the browser, and Engagement only', () => {
  assert.deepEqual(apiReport([]).setup.type, { name: null, detail: null });
  const pure = apiReport([...load({ files: [], contextAt: null, consentAt: null }), ...choose(at(300))]);
  assert.deepEqual(pure.setup.type, { name: 'Pure API', detail: 'Calls from the browser' });
  const clicks = apiReport([...load(), engagement(at(5000), [{ type: 'CLICK', decisionId: 'dec-1', variations: [2000001] }])]);
  assert.deepEqual(clicks.setup.type, { name: 'Hybrid', detail: 'Engagement only' });
});

test('a Choose sending a session that expired names the expiry and the site’s own copy, and counts two sessions, not two visitors', () => {
  const fresh = 'freshsession000000000000000w8jr';
  const log = visit([
    cookieChange(at(50), '_dy_app_jsession', SESSION, null),
    { k: 'cookie-change', t: at(31 * 60_000), removed: true, cause: 'expired', cookie: cookie('_dyjsession', SESSION, { expirationDate: (T0 + 30 * 60_000) / 1000 }) },
    cookieChange(at(50 * 60_000), '_dyjsession', fresh, 1800),
    ...choose(at(50 * 60_000 + 600), { ids: { dyid: DYID, dyid_server: DYID, session: SESSION } }),
  ]);
  const r = apiReport(log);
  const c = find(r, 'api.ids-match')!;
  assert.equal(c.status, 'differs');
  assert.match(c.detail, /count two sessions for one visitor/);
  assert.doesNotMatch(c.detail, /two visitors\./);
  assert.match(c.detail, /expired after 30 minutes without activity, kept in the site’s own cookie _dy_app_jsession/);
  const row = r.calls[0].idRows.find((x) => x.cookie === '_dyjsession')!;
  assert.match(row.text, /^Differs from _dyjsession \(…w8jr\): …\w{4} is the session that expired 20 min before/);
  assert.match(row.text, /_dy_app_jsession still held/);
});

test('a differing dyid still says two visitors', () => {
  const r = apiReport(visit(choose(at(600), { ids: { dyid: '999', dyid_server: DYID, session: SESSION } })));
  assert.match(find(r, 'api.ids-match')!.detail, /see two visitors\.$/);
});

test('the API’s consent matches the page’s, allowing the page to settle after the call (0.7.39)', () => {
  const sent = ['_dyid', '_dyid_server', '_dyjsession'];
  const page = (o: Parameters<typeof load>[0], extra: LogEntry[]) => [...load({ sent, ...o }), known(), ...extra];
  const ids = (consent: boolean | null) => ({ dyid: DYID, dyid_server: DYID, session: SESSION, consent });

  const same = find(apiReport(page({}, choose(at(600), { ids: ids(true) }))), 'api.consent');
  assert.deepEqual([same?.status, same?.detail], ['ok', 'The call sent the consent the page settled on (accepted: true).']);

  // The call goes out before the page resolves consent, and the page sets the same value 300 ms later.
  const caught = find(apiReport(page({ consentAt: 900 }, choose(at(600), { ids: ids(true) }))), 'api.consent');
  assert.equal(caught?.status, 'ok');
  assert.match(caught?.detail ?? '', /It went out before the page set its consent; the page set the same value \d+ ms later\.$/);

  const opposite = find(apiReport(page({ consentValue: { accepted: false } }, choose(at(600), { ids: ids(true) }))), 'api.consent');
  assert.equal(opposite?.status, 'differs');
  assert.match(opposite?.detail ?? '', /sent active_consent_accepted: true, but the page’s DY\.userActiveConsent was accepted: false\.$/);
  assert.match(opposite?.fix ?? '', /^Send user\.active_consent_accepted as the same true or false/);

  // Left out while the page says true: DY counts the visitor as not opted in.
  const omitted = find(apiReport(page({}, choose(at(600), { ids: ids(null) }))), 'api.consent');
  assert.equal(omitted?.status, 'differs');
  assert.match(omitted?.detail ?? '', /sent no active_consent_accepted, but .* accepted: true, and DY counts a call without it as not opted in\.$/);

  // A site that doesn't use Active Consent: nothing on the page, nothing sent, no verdict.
  assert.equal(find(apiReport(page({ consentAt: null }, choose(at(600), { ids: ids(null) }))), 'api.consent'), undefined);
  // Sent, but the page never set a value on this load.
  assert.equal(find(apiReport(page({ consentAt: null }, choose(at(600), { ids: ids(true) }))), 'api.consent')?.status, 'unknown');
});
