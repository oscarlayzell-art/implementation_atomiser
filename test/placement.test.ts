import assert from 'node:assert/strict';
import { test } from 'node:test';
import { imageKey, normText, pathKey, placeKey, placementGroups } from '../src/shared/placement.ts';

test('placement: a recs answer gives each product’s link, image and name', () => {
  const groups = placementGroups({
    choices: [
      {
        name: 'PDP Recs', type: 'RECS_DECISION', decisionId: 'dec-1',
        variations: [{ payload: { type: 'RECS', data: { slots: [
          { sku: 'A1', slotId: 's1', productData: { url: 'https://shop.example/Products/Away-Shirt/', image_url: 'https://cdn.example/img/away-shirt-front.jpg?w=400', name: 'Away  shirt 26/27' } },
          { sku: 'A2', slotId: 's2', productData: { price: 10 } },
        ] } } }],
      },
    ],
  });
  assert.deepEqual(groups, [{ key: 'dec-1', name: 'PDP Recs', kind: 'products', items: [{ path: '/products/away-shirt', image: 'away-shirt-front.jpg', text: 'away shirt 26/27' }] }]);
});

test('placement: custom code gives its text, links and images, never its IDs', () => {
  const [g] = placementGroups({
    choices: [
      {
        name: 'Hero', type: 'DECISION', decisionId: 'dec-2',
        variations: [{ payload: { type: 'CUSTOM_JSON', data: {
          id: 'abcdefghijklmnop qr', title: 'Free delivery over £50', short: 'Sale now',
          html: '<div><a href="/sale/winter">Shop the winter sale today</a><img src="https://cdn.example/banner-winter.webp"></div>',
          colour: '#ffffff', nested: { cta: '“Shop now” — for members only' },
        } } }],
      },
      { name: 'Nothing', type: 'NO_DECISION', decisionId: null, variations: [] },
    ],
  });
  assert.equal(g.kind, 'content');
  assert.equal(g.key, 'dec-2');
  assert.deepEqual(g.items, [
    { text: 'free delivery over £50' },
    { path: '/sale/winter' },
    { image: 'banner-winter.webp' },
    { text: 'shop the winter sale today' },
    { text: '"shop now" - for members only' },
  ]);
});

test('placement: keys and normal forms', () => {
  assert.equal(pathKey('/'), null);
  assert.equal(pathKey('https://a.example/x/Y/?q=1'), '/x/y');
  assert.equal(imageKey('https://a.example/a.jpg'), null);
  assert.equal(normText('  Two\n words '), 'two words');
  assert.equal(placeKey({ decisionId: null, name: 'PDP Recs' }), 'PDP Recs');
  assert.deepEqual(placementGroups({ cookies: [] }), []);
});

test('placement: a product link matches with a language prefix or inside a collection', async () => {
  const { pathForms } = await import('../src/shared/placement.ts');
  assert.deepEqual(pathForms('/en-gb/collections/kits/products/away'), ['/en-gb/collections/kits/products/away', '/collections/kits/products/away', '/products/away']);
  assert.deepEqual(pathForms('/products/away'), ['/products/away']);
});
