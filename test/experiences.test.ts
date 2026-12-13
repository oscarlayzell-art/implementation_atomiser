import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeStored, experiencesReport, parseExps } from '../src/checks/experiences.ts';
import { campaignsOf, isControl } from '../src/shared/campaigns.ts';
import { campaignAdminUrl } from '../src/shared/dy.ts';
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

// ---- One row per campaign, by name (0.7.x) -----------------------------------------------------

const named = (over: Record<string, unknown>) => ({
  id: '1208154', name: 'HP carousel', experience: 'Pop v NextML', experienceId: '2741800', type: 'SmartObject - Single',
  variations: ['NextML'], variationIds: ['104859933'], experiment: '1878113', beaconVariations: ['103039552'], weight: 45,
  selector: '#main > div', place: 'after', found: true, rendered: true, ...over,
});

test('campaigns DY’s script named merge with its beacons by experiment ID, one row per campaign', () => {
  const log = [
    ...load({ sent: ['_dyid'] }),
    uia(at(200), { type: 'HOMEPAGE', data: [] }),
    ...impression(at(400), 1878113, 103039552),
    ...impression(at(410), 1676556, 102280259),
    note(at(1600), 'campaigns', {
      campaigns: [
        named({}),
        named({ id: '2', name: 'Size guide', experiment: '2001', selector: '#size-guide', found: false, rendered: false }),
        named({ id: '3', name: 'Exit offer', experiment: '2002', selector: null, found: null, rendered: false }),
        named({ id: '4', name: 'Low stock', experiment: '2003', variations: ['do_nothing_action'], rendered: false }),
      ],
    }),
  ];
  const r = experiencesReport(log);
  assert.equal(r.named, true);
  const by = Object.fromEntries(r.campaigns.map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(by).sort(), ['Campaign 1676556', 'Exit offer', 'HP carousel', 'Low stock', 'Size guide']);
  assert.equal(by['HP carousel'].on[0].status, 'shown');
  assert.equal(by['HP carousel'].campaignId, '1208154');
  assert.equal(by['HP carousel'].on[0].impressions, 1);
  assert.equal(by['Size guide'].on[0].status, 'missing');
  assert.equal(by['Exit offer'].on[0].status, 'waiting');
  assert.equal(by['Low stock'].on[0].status, 'control');
  assert.equal(by['Campaign 1676556'].named, false);
  assert.equal(by['Campaign 1676556'].on[0].status, 'shown');
  assert.deepEqual(r.visit.missing.map((c) => c.name), ['Size guide']);
  assert.deepEqual(r.visit.waiting.map((c) => c.name), ['Exit offer']);
  assert.equal(r.visit.control, 1);
});

test('campaignsOf keeps only what it can read, and control is the do-nothing variation', () => {
  assert.equal(campaignsOf(null), null);
  assert.equal(campaignsOf({ campaigns: 'x' }), null);
  const c = campaignsOf({ campaigns: [{ id: 12, name: 7, variations: ['A', 3, null], found: 'yes' }, { name: 'no id' }] });
  assert.equal(c?.campaigns.length, 1);
  assert.deepEqual([c?.campaigns[0].id, c?.campaigns[0].name, c?.campaigns[0].variations, c?.campaigns[0].found], ['12', '7', ['A', '3'], null]);
  assert.equal(isControl({ variations: ['do_nothing_action'] }), true);
  assert.equal(isControl({ variations: ['NextML'] }), false);
});

test('across pages: a campaign that changed variation, and recommendations asked with other SKUs of the same type', () => {
  const recs = (t: number, type: string, data: string[], fallback = false) =>
    req(t, `${PX}/batch?cnst=1`, {
      method: 'POST', type: 'ping', status: 200,
      body: jsonBody({ md: {}, data: [{ type: 'imp', expId: 9001, verId: '1', varIds: [5], rcomInfo: [{ context: { type, data }, fallback, slots: [{ pId: 'a' }] }] }] }),
    });
  const log = [
    ...load({ sent: ['_dyid'] }),
    uia(at(200), { type: 'PRODUCT', data: ['1401188'] }),
    ...impression(at(300), 7001, 1),
    recs(at(400), 'PRODUCT', ['M1401188']),
    recs(at(410), 'CART', ['x', 'y']),
    ...load({ sent: ['_dyid'], t0: at(10_000), url: `${SITE}/p/2` }),
    uia(at(10_200), { type: 'PRODUCT', data: ['2'] }),
    ...impression(at(10_300), 7001, 2),
    recs(at(10_400), 'PRODUCT', ['2'], true),
  ];
  const r = experiencesReport(log);
  assert.deepEqual(r.visit.varied.map((c) => c.experiment), ['7001']);
  assert.deepEqual(r.visit.recs.ctxDiffers.map((c) => c.experiment), ['9001']);
  assert.deepEqual(r.visit.recs.fallback.map((c) => c.experiment), ['9001']);
  assert.equal(r.pages.length, 2);
});

test('the campaign admin link opens a campaign by its ID in the section’s region', () => {
  assert.equal(campaignAdminUrl('9881234', '1208154'), 'https://adm.dynamicyield.eu/r?redirectToSectionId=9881234#/r/smarts/edit/1208154');
  assert.equal(campaignAdminUrl('8771234', '42'), 'https://adm.dynamicyield.com/r?redirectToSectionId=8771234#/r/smarts/edit/42');
});
