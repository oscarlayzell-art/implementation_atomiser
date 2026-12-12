// A single-page site's moves: each page the visitor saw within one load gets its own group.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { campaignKind } from '../src/checks/api.ts';
import { eventsReport } from '../src/checks/events.ts';
import { experiencesReport } from '../src/checks/experiences.ts';
import { reportsOf, eventGroupOf } from '../src/checks/findings.ts';
import { groupByPage, pagesOf, type LogEntry } from '../src/shared/log.ts';
import { SITE, T0, dpx, load, note, uia } from './fixtures.ts';

const at = (ms: number) => T0 + ms;
const move = (ms: number, path: string, how = 'pushState') => note(at(ms), 'url-change', { how, url: `${SITE}${path}` }, `${SITE}${path}`);

/** Home, then a category and a product page reached without a reload, as on a Next.js shop. */
function spa(): LogEntry[] {
  return [
    ...load({ contextValue: { type: 'HOMEPAGE' } }),
    move(900, '/', 'replaceState'),
    move(5000, '/c/sun'),
    uia(at(5400), { type: 'CATEGORY', data: ['Sun'] }, `${SITE}/c/sun`),
    move(5600, '/c/sun?sort=price'),
    // Sent naming the product page just before the site changed the URL.
    dpx(at(8900), 'PLP Product click', { sku: 'SKU-1' }, `${SITE}/p/sku-1`),
    move(9000, '/p/sku-1'),
    uia(at(9300), { type: 'PRODUCT', data: ['SKU-1'] }, `${SITE}/p/sku-1`),
    dpx(at(12000), 'Add to Cart', { dyType: 'add-to-cart-v1', value: 10, currency: 'EUR', productId: 'SKU-1', quantity: 1, cart: [{ productId: 'SKU-1', quantity: 1, itemPrice: 10 }] }, `${SITE}/p/sku-1`),
  ];
}

test('a load splits at each new path, not at replaceState or a query change', () => {
  const [g] = groupByPage(spa());
  const pages = pagesOf(g);
  assert.deepEqual(pages.map((p) => [new URL(p.url).pathname, p.moved]), [['/', false], ['/c/sun', true], ['/p/sku-1', true]]);
});

test('Events shows each page with its own page view and events', () => {
  const r = eventsReport(spa());
  const shown = r.groups.map((g) => [g.path, g.type, g.moved, g.rows.map((x) => x.name).reverse()]);
  assert.deepEqual(shown, [
    ['/p/sku-1', 'PRODUCT', true, ['PLP Product click', 'Page view', 'Add to Cart']],
    ['/c/sun', 'CATEGORY', true, ['Page view']],
    ['/', 'HOMEPAGE', false, ['Page view']],
  ]);
  // The load's checks stay on its first page.
  assert.ok(r.groups[2].checks.length > 0);
  assert.equal(r.groups[0].checks.length, 0);
});

test('Experiences names each page by its own context', () => {
  const r = experiencesReport(spa());
  assert.deepEqual(r.loads.map((l) => [new URL(l.url).pathname, l.type, l.moved]), [['/p/sku-1', 'PRODUCT', true]]);
});

test('the dashboard still reads the whole current load', () => {
  const g = eventGroupOf(reportsOf(spa()));
  assert.equal(g?.rows.length, 5);
});

test('campaign type: recs when products came back, else custom code', () => {
  const v = (slots: number, payload: string | null) => ({ id: '1', name: null, payload, slots: Array.from({ length: slots }, () => ({ sku: 'A', slot: 'x' })), slotCount: slots, experience: null, campaignName: null });
  assert.equal(campaignKind({ type: 'RECS_DECISION', variations: [v(3, 'RECS')] }), 'recs');
  assert.equal(campaignKind({ type: 'DECISION', variations: [v(0, 'CUSTOM_JSON')] }), 'custom code');
  assert.equal(campaignKind({ type: 'SORTING_DECISION', variations: [v(5, 'SORT')] }), 'recs');
  assert.equal(campaignKind({ type: 'NO_DECISION', variations: [] }), null);
});
