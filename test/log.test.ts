import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendEntries, groupByPage, logKey, patchEntry, sinceStart, type LogEntry } from '../src/shared/log.ts';

const page = (t: number, id: string): LogEntry => ({ k: 'page', t, id, url: `https://shop.example.com/${id}`, sentDyCookies: [] });
const note = (t: number, kind: string): LogEntry => ({ k: 'note', t, url: 'https://shop.example.com/', kind, data: {} });

test('keeps the newest entries when the log is full', () => {
  const log = appendEntries([note(1, 'a'), note(2, 'b')], [note(3, 'c')], 2);
  assert.deepEqual(log.map((e) => e.t), [2, 3]);
  assert.equal(logKey(7), 'log:7');
});

test('merges later facts into the request they belong to', () => {
  const log: LogEntry[] = [
    page(1, 'p1'),
    { k: 'dy', t: 2, id: 'r1', url: 'https://async-px.dynamicyield.com/uia', method: 'GET', kind: 'pageview', host: 'async-px.dynamicyield.com', path: '/uia', region: 'US', type: 'xmlhttprequest', params: {}, body: null },
  ];
  assert.equal(patchEntry(log, 'r1', { status: 200, tEnd: 50 }), true);
  assert.equal(patchEntry(log, 'p1', { sentDyCookies: ['_dyid'] }), true);
  assert.equal(patchEntry(log, 'missing', { status: 500 }), false);
  const dy = log[1];
  assert.ok(dy.k === 'dy');
  assert.equal(dy.status, 200);
  const p = log[0];
  assert.ok(p.k === 'page');
  assert.deepEqual(p.sentDyCookies, ['_dyid']);
});

test('groups the log by page load, in time order', () => {
  const groups = groupByPage([note(15, 'late'), page(10, 'a'), note(5, 'early'), page(20, 'b'), note(25, 'x')]);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].page, null);
  assert.deepEqual(groups[0].entries.map((e) => e.t), [5]);
  assert.equal(groups[1].page?.t, 10);
  assert.deepEqual(groups[1].entries.map((e) => e.t), [15]);
  assert.equal(groups[2].page?.t, 20);
  assert.equal(sinceStart(note(25, 'x'), groups[2].page), '+5 ms');
  assert.equal(sinceStart(note(25, 'x'), null), '');
  assert.deepEqual(groupByPage([]), []);
});
