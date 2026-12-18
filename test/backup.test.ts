import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countSaved, countsText, makeBackup, mergeValue, parseBackup, restorePlan } from '../src/shared/backup.ts';

const run = (id: string, since: number) => ({ id, since, until: since + 10, steps: [] });

test('a backup round-trips and keeps only the panel keys the Atomiser writes', () => {
  const b = makeBackup({ 'qaRuns:shop.test': [run('a', 1)] }, { 'ia.api-log-marks': '{}', 'ia:mask': 'true', other: 'x' }, '0.7.9', 5);
  const p = parseBackup(JSON.stringify(b));
  assert.ok(p.ok);
  assert.deepEqual(Object.keys(p.backup.panel).sort(), ['ia.api-log-marks', 'ia:mask']);
  assert.equal(p.backup.version, '0.7.9');
});

test('a log or a HAR is not a backup', () => {
  assert.equal(parseBackup('{"tool":"Implementation Atomiser","entries":[]}').ok, false);
  assert.equal(parseBackup('{"log":{"entries":[]}}').ok, false);
  assert.equal(parseBackup('not json').ok, false);
});

test('runs join by id, newest first, and the browser keeps its own copy', () => {
  const mine = [{ ...run('b', 20), note: 'mine' }];
  const theirs = [run('a', 10), { ...run('b', 20), note: 'theirs' }, run('c', 30)];
  const out = mergeValue(mine, theirs) as Array<{ id: string; note?: string }>;
  assert.deepEqual(out.map((r) => r.id), ['c', 'b', 'a']);
  assert.equal(out.find((r) => r.id === 'b')?.note, 'mine');
});

test('objects join key by key; plain lists join without repeats; plain values stay', () => {
  assert.deepEqual(mergeValue({ x: { priority: 'High' } }, { x: { priority: 'Low', done: { t: 1 } }, y: { excluded: true } }), {
    x: { priority: 'High', done: { t: 1 } },
    y: { excluded: true },
  });
  assert.deepEqual(mergeValue(['a.test'], ['b.test', 'a.test']), ['a.test', 'b.test']);
  assert.equal(mergeValue('mine', 'theirs'), 'mine');
  assert.equal(mergeValue(undefined, 'theirs'), 'theirs');
});

test('restore adds what is missing, ends visits that were open, and skips stores that are gone', () => {
  const backup = makeBackup(
    {
      'qaRuns:shop.test': [run('a', 1)],
      'visits:shop.test': { site: 'shop.test', visits: [{ id: 'v1', since: 1, until: 2 }, { id: 'v2', since: 3, until: 4, endedBy: 'tab-closed' }] },
      'visit:v1': [{ t: 1 }],
      'login:shop.test': { user: 'u', password: 'p' },
      openVisits: [{ id: 'v1', site: 'shop.test' }],
      'rec:shop.test': { steps: [] },
      'runs:shop.test': [],
      visitSites: ['shop.test'],
    },
    { 'ia.api-log-marks': '{"k":"found"}' },
    '0.7.7',
    9,
  );
  const plan = restorePlan({ 'login:shop.test': { user: 'new', password: 'new' }, visitSites: ['other.test'] }, { 'ia.api-log-marks': '{"j":"missing"}' }, backup);
  assert.equal(backup.local['login:shop.test'], undefined, 'a test login saved by an older build is never backed up');
  assert.equal(plan.local['login:shop.test'], undefined);
  assert.equal(plan.local.openVisits, undefined);
  assert.equal(plan.local['rec:shop.test'], undefined);
  assert.equal(plan.local['runs:shop.test'], undefined);
  assert.deepEqual(plan.local.visitSites, ['other.test', 'shop.test']);
  const visits = (plan.local['visits:shop.test'] as { visits: Array<{ id: string; endedBy?: string }> }).visits;
  assert.equal(visits.find((v) => v.id === 'v1')?.endedBy, 'restart');
  assert.equal(visits.find((v) => v.id === 'v2')?.endedBy, 'tab-closed');
  assert.deepEqual(JSON.parse(plan.panel['ia.api-log-marks']), { j: 'missing', k: 'found' });
  assert.deepEqual(plan.counts, { sites: 1, qaRuns: 1, visits: 2 });
});

test('restoring the same backup twice changes nothing the second time', () => {
  const backup = makeBackup({ 'qaRuns:shop.test': [run('a', 1)], 'triage:shop.test': { x: { priority: 'High' } } }, {}, '0.7.9', 1);
  const first = restorePlan({}, {}, backup);
  const second = restorePlan(first.local, {}, backup);
  assert.deepEqual(second.local, {});
});

test('counts read as the panel shows them', () => {
  assert.equal(countsText(countSaved({})), 'nothing saved yet');
  const c = countSaved({ 'qaRuns:a.test': [run('a', 1), run('b', 2)], 'login:b.test': { user: 'u' }, 'visits:a.test': { visits: [{ id: 'v' }] } });
  assert.equal(countsText(c), '2 QA runs and 1 earlier visit, on 1 site');
});

test('test logins saved by builds before 0.7.58 are removed on update and never restored', async () => {
  const { OLD_KEY } = await import('../src/shared/recheck.ts');
  assert.ok(OLD_KEY.test('login:shop.test') && OLD_KEY.test('rec:shop.test') && !OLD_KEY.test('qaRuns:shop.test'));
  const plan = restorePlan({}, {}, { tool: 'Implementation Atomiser', kind: 'saved-data', version: '0.7.57', exportedAt: 1, local: { 'login:shop.test': { user: 'u', password: 'p' } }, panel: {} });
  assert.deepEqual(plan.local, {});
});
