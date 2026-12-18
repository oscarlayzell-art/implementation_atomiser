import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixList } from '../src/checks/fixes.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { note, SITE, T0 } from './fixtures.ts';
import { shopLoad } from './journey.ts';

const O = { version: '0.7.54', timeZone: 'Europe/London' };

// R9 (0.7.54): a page-view burst has its own ticket; the general page-view ticket lists only the
// loads no burst covers (a real log listed the burst’s page on both).
test('a burst and a page that loaded itself again: each ticket lists only its own page', () => {
  const ctxs = [{ type: 'HOMEPAGE' }, { type: 'OTHER', data: [] }];
  const log: LogEntry[] = shopLoad(0, '/', { type: 'HOMEPAGE' }).concat(
    ctxs.slice(1).map((ctx, i) => ({ ...shopLoad(0, '/', ctx).find((e) => e.k === 'dy' && e.kind === 'pageview')!, t: T0 + 400 + i * 200, id: `burst-${i}` }) as LogEntry),
    ctxs.slice(1).map((ctx, i) => note(T0 + 390 + i * 200, 'context', { value: ctx, by: [`${SITE}/:12:5`], script: { src: null, inHead: true } })),
    // The next load starts with no click, a moment after the burst's last page view.
    shopLoad(1200, '/again', { type: 'HOMEPAGE' }),
  );
  const l = fixList(log, O);
  const burst = l.fixes.find((f) => f.id === 'page-views-burst');
  const views = l.fixes.find((f) => f.id === 'event.views');
  assert.ok(burst, l.fixes.map((f) => f.id).join(', '));
  assert.deepEqual(burst.paths, ['/']);
  assert.ok(views, l.fixes.map((f) => f.id).join(", "));
  assert.deepEqual(views.paths, ["/again"]);
});
