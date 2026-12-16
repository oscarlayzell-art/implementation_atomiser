import assert from 'node:assert/strict';
import { test } from 'node:test';
import { midCut } from '../src/shared/text.ts';

test('midCut leaves a path that fits as it is', () => {
  assert.equal(midCut('/product/socks', 20), '/product/socks');
});

test('midCut keeps the start and the last part of a long path', () => {
  const cut = midCut('/de/damen/bekleidung/jacken/winter/jacke-1234.html', 32);
  assert.equal(cut, '/de/damen/bekle…/jacke-1234.html');
  assert.equal(cut.length, 32);
});

test('midCut cuts both ends when the last part is too long', () => {
  const cut = midCut('/p/a-very-long-product-name-that-goes-on-and-on-1234', 24);
  assert.equal(cut.length, 24);
  assert.ok(cut.startsWith('/p/a-very-'), cut);
  assert.ok(cut.endsWith('and-on-1234'), cut);
});

test('midCut with very little room ends with an ellipsis', () => {
  assert.equal(midCut('/category/socks', 4), '/ca…');
});
