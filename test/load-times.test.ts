import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_SAMPLES, accountSites, comparison, medianLoad, sampleOf, withSample, type LoadSample, type LoadTimes } from '../src/shared/load-times.ts';

const s = (at: number, total: number, wait = total - 20, download = 5): LoadSample => ({ at, total, wait, download, run: total - wait - download });
const site = (section: string | null, totals: number[]) => ({ section, last: totals.length, samples: totals.map((t, i) => s(i + 1, t)) });

test('a sample needs DY ready, its start and download, on the navigation clock', () => {
  const t = { fromNavigation: true, ready: 400, starts: 300, downloaded: 330 };
  assert.deepEqual(sampleOf(t, 9), { at: 9, total: 400, wait: 300, download: 30, run: 70 });
  assert.equal(sampleOf({ ...t, ready: null }, 9), null);
  assert.equal(sampleOf({ ...t, fromNavigation: false }, 9), null);
});

test('one page load is kept once, and only the newest samples stay', () => {
  let st: LoadTimes = {};
  st = withSample(st, 'a.com', 'S1', s(1, 300))!;
  assert.equal(withSample(st, 'a.com', 'S1', s(1, 300)), null, 'same load again');
  for (let i = 2; i <= MAX_SAMPLES + 5; i++) st = withSample(st, 'a.com', null, s(i, 300 + i))!;
  assert.equal(st['a.com'].samples.length, MAX_SAMPLES);
  assert.equal(st['a.com'].samples[0].at, 6);
  assert.equal(st['a.com'].section, 'S1', 'a load with no section keeps the one seen');
});

test("a site's median is its middle load, with that load's own split", () => {
  const m = medianLoad([s(1, 900, 800, 0), s(2, 300, 250, 10), s(3, 500, 400, 50)])!;
  assert.deepEqual(m, { at: 3, total: 500, wait: 400, download: 50, run: 50 });
  assert.equal(m.wait + m.download + m.run, m.total);
  assert.equal(medianLoad([]), null);
});

test('the account is the sites with the same section plus those My accounts joined', () => {
  const st: LoadTimes = { 'a.com': site('S1', [1]), 'a.de': site('S1', [1]), 'stage-a.com': site('S2', [1]), 'b.com': site('S3', [1]) };
  assert.deepEqual([...accountSites(st, 'a.com', null)].sort(), ['a.com', 'a.de']);
  assert.deepEqual([...accountSites(st, 'a.com', ['stage-a.com'])].sort(), ['a.com', 'a.de', 'stage-a.com']);
});

test('the comparison keeps this site and its account, then spreads the rest across the range', () => {
  const st: LoadTimes = { me: site('S1', [700]), mate: site('S1', [1500]) };
  for (let i = 0; i < 10; i++) st[`o${i}`] = site(`X${i}`, [100 * (i + 1)]);
  const c = comparison(st, 'me', accountSites(st, 'me', null), 6);
  assert.deepEqual(c.rows.map((r) => r.site), ['o0', 'o3', 'me', 'o6', 'o9', 'mate']);
  assert.ok(c.rows.find((r) => r.site === 'me')!.me);
  assert.ok(c.rows.find((r) => r.site === 'mate')!.mine);
  assert.equal(c.hidden, 6);
  assert.equal(c.sites, 12);
  assert.equal(c.allMedian, 600, 'median of every site, the hidden ones too');
  const all = comparison(st, 'me', accountSites(st, 'me', null), 20);
  assert.equal(all.rows.length, 12);
  assert.equal(all.hidden, 0);
});
