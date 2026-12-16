import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupReport, type LoadTiming } from '../src/checks/setup.ts';
import { groupByPage } from '../src/shared/log.ts';
import { SITE, load, note, type LoadOptions } from './fixtures.ts';

function timing(o: LoadOptions = {}): LoadTiming {
  return setupReport(groupByPage(load(o))[0]).timing;
}
const rows = (t: LoadTiming) => t.events.map((e) => `${e.label}@${e.at}${e.id === 'script' ? `/${e.downloaded}/${e.ran}` : ''}`);

test('the Load timeline puts every moment on one clock, in time order', () => {
  const t = timing();
  assert.equal(t.fromNavigation, true);
  assert.deepEqual(rows(t), [
    'Preconnect tags seen@10', 'Context set@20', 'api_dynamic.js@32/80/90', 'api_static.js@33/120/130',
    'Page view sent@200', 'DOM ready@300', 'Page load@500',
  ]);
});

test('DY ready is when both scripts had run, DY starts when the first was asked for', () => {
  const t = timing();
  assert.equal(t.ready, 130);
  assert.equal(t.starts, 32);
  assert.equal(t.downloaded, 120);
  assert.equal(t.domReady, 300);
  assert.equal(t.pageLoad, 500);
  assert.equal(timing({ files: ['dynamic'] }).ready, null, 'one script is not ready');
});

test('scripts from the memory cache download in no time', () => {
  const t = timing({ memory: true });
  assert.deepEqual(rows(t).filter((r) => r.startsWith('api_')), ['api_dynamic.js@25/25/90', 'api_static.js@25/25/130']);
  assert.equal(t.downloaded, 25);
});

test('Consent set is a row only when Active Cookie Consent is on', () => {
  const on = (v: boolean) => (t0: number) => note(t0 + 450, 'objects', { activeConsent: v }, `${SITE}/`);
  assert.ok(!rows(timing()).some((r) => r.startsWith('Consent set')), 'not known: no row');
  assert.ok(!rows(timing({ extra: [on(false)] })).some((r) => r.startsWith('Consent set')), 'off: no row');
  const t = timing({ extra: [on(true)] });
  assert.equal(t.activeConsent, true);
  assert.deepEqual(rows(t).slice(0, 3), ['Preconnect tags seen@10', 'Consent set@15', 'Context set@20']);
});

test('times count from navigation start when the page clock began earlier', () => {
  // The page's navigation started 40 ms before the watcher's first entry for it.
  const entries = load().map((e) => (e.k === 'note' && e.kind === 'start' ? { ...e, data: { ...(e.data as object), timeOrigin: (e.data as { timeOrigin: number }).timeOrigin - 40 } } : e));
  const t = setupReport(groupByPage(entries)[0]).timing;
  assert.equal(t.ready, 170);
  assert.equal(t.starts, 72);
});
