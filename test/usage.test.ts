import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addUsage, emptyUsage, readUsage, recentUsage, siteNumber, summarizeUsage, usageExport, usageFileName, type UsageEvent } from '../src/shared/usage.ts';
import { makeBackup, restorePlan } from '../src/shared/backup.ts';

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 16, 9, 0, 0);

test('usage keeps 30 days and drops what is older', () => {
  const s = addUsage(emptyUsage(), [{ t: now - 31 * DAY, k: 'open' }, { t: now - 29 * DAY, k: 'open' }, { t: now, k: 'open' }], now);
  assert.equal(s.events.length, 2);
});

test('usage stays under its size limit by dropping the oldest', () => {
  const many: UsageEvent[] = Array.from({ length: 5000 }, (_, i) => ({ t: now - 5000 + i, k: 'act', p: 'events', what: 'button.ev-row' }));
  const s = addUsage(emptyUsage(), many, now, 50_000);
  assert.ok(JSON.stringify(s).length <= 50_000);
  assert.equal(s.events.at(-1)!.t, now - 1, 'the newest are kept');
});

test('sites are numbered by first sight, never named', () => {
  const s = emptyUsage();
  assert.equal(siteNumber(s, 'aaaa1111'), 1);
  assert.equal(siteNumber(s, 'bbbb2222'), 2);
  assert.equal(siteNumber(s, 'aaaa1111'), 1);
  assert.equal(siteNumber(s, null), 0);
  const out = usageExport(addUsage(s, [{ t: now, k: 'page', p: 'home', to: 'qa', ms: 4000, s: 2 }], now), '0.7.40', now);
  assert.equal((out.events[0] as { s: string }).s, 'Site 2');
  assert.ok(!JSON.stringify(out).includes('aaaa1111'), 'the hashes stay home');
});

test('the summary counts pages, back and forth, dead clicks, stalls and jumps', () => {
  const ev: UsageEvent[] = [
    { t: now, k: 'page', p: 'home', to: 'qa', ms: 5000 },
    { t: now + 1, k: 'page', p: 'qa', to: 'identity', ms: 2000 },
    { t: now + 2, k: 'page', p: 'identity', to: 'qa', ms: 3000 },
    { t: now + 3, k: 'back', p: 'identity', to: 'qa' },
    { t: now + 4, k: 'dead', p: 'events', what: 'span.ev-meta' },
    { t: now + 5, k: 'dead', p: 'events', what: 'span.ev-meta' },
    { t: now + 6, k: 'stall', p: 'qa', v: 2 },
    { t: now + 7, k: 'jump', p: 'home', v: 0.02 },
    { t: now + 8, k: 'jump', p: 'home', v: 0.05 },
  ];
  const s = summarizeUsage(addUsage(emptyUsage(), ev, now + 10));
  assert.deepEqual(s.pages.map((p) => [p.page, p.opens, p.ms]), [['home', 0, 5000], ['identity', 1, 3000], ['qa', 2, 2000]]);
  assert.deepEqual(s.back, [{ between: 'identity ↔ qa', n: 1 }]);
  assert.deepEqual(s.dead, [{ what: 'span.ev-meta', page: 'events', n: 2 }]);
  assert.equal(s.stalls, 1);
  assert.deepEqual(s.jumps, [{ page: 'home', worst: 0.05, total: 0.07, n: 2 }]);
  assert.equal(s.days, 1);
});

test('a Wrong? pack carries the last 30 minutes only', () => {
  const s = addUsage(emptyUsage(), [{ t: now - 31 * 60_000, k: 'open' }, { t: now - 29 * 60_000, k: 'open' }], now);
  assert.equal(recentUsage(s, now).length, 1);
});

test('Back up leaves the usage trail out, and Restore never brings one in', () => {
  const local = { iaUsage: { v: 1, sites: [], events: [{ t: now, k: 'open' }] }, qaRuns: [] };
  const b = makeBackup(local, {}, '0.7.40', now);
  assert.ok(!('iaUsage' in b.local));
  const plan = restorePlan({}, {}, { ...b, local });
  assert.ok(!('iaUsage' in plan.local));
});

test('a damaged store reads as empty, and the file is named by day', () => {
  assert.deepEqual(readUsage('nonsense'), emptyUsage());
  assert.equal(usageFileName(now), 'ia-usage-2026-12-16.json');
});
