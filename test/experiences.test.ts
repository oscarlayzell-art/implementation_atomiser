import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeStored, experiencesReport, parseExps } from '../src/checks/experiences.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { answer, choose, cookie, decision, DYID, jsonBody, load, noDecision, note, req, SESSION, SITE, snapshot, T0, uia } from './fixtures.ts';

const PX = 'https://async-px-eu.dynamicyield.com';
const at = (ms: number) => T0 + ms;

/** DY's script reports an impression twice: a /var beacon (t=ri) and a /batch item. */
function impression(t: number, campaign: number, variation: number): LogEntry[] {
  return [
    req(t, `${PX}/var?cnst=1`, { method: 'POST', type: 'ping', status: 200, body: jsonBody({ t: 'ri', e: campaign, ve: '105000001', va: `[${variation}]`, mech: '1', uid: 'u', ses: 's' }) }),
    req(t + 5, `${PX}/batch?cnst=1`, {
      method: 'POST', type: 'ping', status: 200,
      body: jsonBody({ md: { rurl: `${SITE}/` }, data: [{ type: 'imp', expId: campaign, verId: '105000001', varIds: [variation], mech: '1' }] }),
    }),
  ];
}

test('campaigns DY’s script served, each impression counted once, with recommendations and their products', () => {
  const log = [
    ...load({ sent: ['_dyid'] }),
    uia(at(200), { type: 'PRODUCT', data: ['SKU-1'] }),
    ...impression(at(400), 1676556, 102280259),
    ...impression(at(410), 1811099, 102735956),
    req(at(420), `${PX}/batch?cnst=1`, {
      method: 'POST', type: 'ping', status: 200,
      body: jsonBody({ md: {}, data: [{ type: 'strategy_imp', expId: 1733290, verId: '1', varIds: [5], rcomInfo: [{ fId: 1, slots: [{ pId: 'a' }, { pId: 'b' }, { pId: 'c' }] }] }, { type: 'rcom', timeInMS: 600 }] }),
    }),
    snapshot(at(600), [cookie('_dyid', DYID)]),
  ];
  const r = experiencesReport(log);
  assert.equal(r.loads.length, 1);
  const l = r.loads[0];
  assert.equal(l.type, 'PRODUCT');
  assert.deepEqual(l.script.map((s) => [s.campaign, s.variations.join(','), s.recs, s.products, s.times]), [
    ['1676556', '102280259', false, 0, 1],
    ['1811099', '102735956', false, 0, 1],
    ['1733290', '5', true, 3, 1],
  ]);
  assert.deepEqual(r.bucket, { bucket: 74, from: '_dyid', control: false });
});

test('campaigns Choose returned, and a note when an older build cut the answer short', () => {
  const log = [
    ...load({ sent: ['_dyid', '_dyid_server', '_dyjsession'] }),
    snapshot(at(1), [cookie('_dyid', DYID), cookie('_dyid_server', DYID), cookie('_dyjsession', SESSION)]),
    ...choose(at(600), { answer: answer([decision('Hero banner', 'dec-1'), noDecision('Bar')]) }),
    ...choose(at(900), { noHash: true, cutAt: 20, answer: answer([decision('Other', 'dec-2')]) }),
  ];
  const r = experiencesReport(log);
  const [first, second] = r.loads[0].choose;
  assert.deepEqual(first.served.map((s) => [s.choice.name, s.choice.type]), [['Hero banner', 'DECISION'], ['Bar', 'NO_DECISION']]);
  assert.equal(first.missing, null);
  assert.equal(second.served.length, 0);
  assert.match(second.missing ?? '', /cut short in this log/);
});

test('dyexps as DY stores it, decoded when it is JSON, and whether this build has looked yet', () => {
  const before = experiencesReport(load());
  assert.equal(before.storedWatched, false);
  assert.deepEqual(before.stored, []);
  const stored = { '1676556': { v: 102280259, t: 1796900000 } };
  const log = [
    ...load(),
    note(at(2500), 'storage', { storage: { local: ['_dyexps'], session: [], ids: {}, exps: { _dyexps: encodeURIComponent(JSON.stringify(stored)), _dy_att_exps: 'plain-text' } } }),
  ];
  const r = experiencesReport(log);
  assert.equal(r.storedWatched, true);
  assert.deepEqual(r.stored.map((s) => [s.name, s.where, s.decoded]), [['_dyexps', 'local storage', stored], ['_dy_att_exps', 'local storage', null]]);
  assert.equal(decodeStored('[1,2]')?.toString(), '1,2');
});

test('dyexps as DY’s script writes it reads as campaign, version, variation and times, matched with the beacons', () => {
  // Two entries joined by ##: campaign|version::0:first:…|variation:…|n|…:last
  const first = Date.parse('2026-12-11T12:00:00.000Z');
  const last = Date.parse('2026-12-11T12:00:50.000Z');
  const raw = `1676556|105848955::0:${first}:11111:22222:1:0:0.25:0.75|102280259:107129484|1|22222:${last}##1680180|106016594::0:${first}:11111:22222:1:0:0.5:0.5|102999999|2|22222:${last}`;
  assert.deepEqual(parseExps(raw), [
    { campaign: '1676556', version: '105848955', variations: ['102280259'], first, last },
    { campaign: '1680180', version: '106016594', variations: ['102999999'], first, last },
  ]);
  assert.deepEqual(parseExps(encodeURIComponent(raw))?.length, 2);
  assert.equal(parseExps('{"a":1}'), null);
  assert.equal(parseExps('plain-text'), null);

  // The script reported campaign 1676556 with variation 102280259 on the page: one of the two matches.
  const log = [
    ...load(),
    ...impression(at(400), 1676556, 102280259),
    note(at(2500), 'storage', { storage: { local: ['_dyexps'], session: [], ids: {}, exps: { _dyexps: raw } } }),
  ];
  const r = experiencesReport(log);
  assert.equal(r.stored[0].exps?.length, 2);
  assert.equal(r.stored[0].matched, 1);
});
