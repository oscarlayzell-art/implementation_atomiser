import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decisionHash, findDyIds, normId, readDyId } from '../src/shared/dyids.ts';
import { hash53 } from '../src/shared/hash.ts';
import { decisionIdFor, pack, slotIdFor } from './fixtures.ts';

const DECISION = decisionIdFor([2000001]);
const SLOT = slotIdFor('SKU-1', DECISION);

test('a decision ID is base64 of one MessagePack array, and names its variations', () => {
  const d = readDyId(DECISION)!;
  assert.equal(d.kind, 'decision');
  assert.equal(d.hash, hash53(DECISION));
  assert.equal(d.decision, decisionHash(DECISION));
  assert.deepEqual(d.variations, [2000001]);
  assert.equal(d.sku, null);
});

test('a slot ID is two of them joined by *, the second its decision’s ID', () => {
  const s = readDyId(SLOT)!;
  assert.equal(s.kind, 'slot');
  assert.equal(s.hash, hash53(SLOT));
  assert.equal(s.decision, decisionHash(DECISION));
  assert.equal(s.sku, 'SKU-1');
  assert.deepEqual(s.variations, [2000001]);
});

test('the URL-safe alphabet and missing padding name the same decision', () => {
  const urlSafe = DECISION.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  assert.equal(readDyId(urlSafe)?.decision, decisionHash(DECISION));
  assert.equal(normId(urlSafe), normId(DECISION));
});

test('anything else is not a DY ID', () => {
  const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64');
  const random = b64(Array.from({ length: 120 }, (_, i) => (i * 73 + 41) % 256));
  const map = b64([...pack({ a: 'x'.repeat(40), b: 1, c: 2, d: 3 })]);
  const short = b64([...pack([1, 2, 3])]);
  const cut = DECISION.slice(0, 100);
  const png = `iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==`;
  const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  // Arrays that unpack whole but name no variation IDs where a decision keeps them: on real pages,
  // a script's file name and a link did.
  const decisionLike = (fifth: unknown, size = 13) => b64([...pack(Array.from({ length: size }, (_, i) => (i === 5 ? fifth : i === 0 ? 'x'.repeat(20) : i)))]);
  const noVariations = decisionLike([]);
  const smallNumbers = decisionLike([1, 2]);
  const notAList = decisionLike('2000001');
  const tooShort = b64([...pack(['x'.repeat(40), 1, 2, 3, 4])]);
  const slotOfNothing = `${SLOT.split('*')[0]}*${noVariations}`;
  const cases = { random, map, short, cut, png, jwt, hex: 'a'.repeat(64), badSlot: `${SLOT.split('*')[0]}*${random}`, noVariations, smallNumbers, notAList, tooShort, slotOfNothing };
  for (const [name, v] of Object.entries(cases)) {
    assert.equal(readDyId(v), null, name);
  }
  assert.ok(readDyId(decisionLike([2000001, 2000002])), 'the same array naming variation IDs is one');
  assert.deepEqual(findDyIds(`<img src="data:image/png;base64,${png}"> ${jwt} ${random}`), []);
});

test('finds IDs in HTML, JSON with escaped slashes, and encoded URLs, once each', () => {
  const html = `<div id="recs" data-decision="${DECISION}"><a href="/p/1?dySlot=${encodeURIComponent(SLOT)}" data-slot-id="${SLOT}">1</a></div>`;
  const found = findDyIds(html);
  assert.deepEqual(found.map((x) => x.kind).sort(), ['decision', 'slot']);
  const json = JSON.stringify({ recs: [{ slotId: SLOT, sku: 'SKU-1' }], decisionId: DECISION }).replace(/\//g, '\\/');
  assert.deepEqual(findDyIds(json).map((x) => x.hash).sort(), [hash53(DECISION), hash53(SLOT)].sort());
  // An ID joined to a path before it.
  assert.equal(findDyIds(`/recs/track/${DECISION}`)[0]?.hash, hash53(DECISION));
});
