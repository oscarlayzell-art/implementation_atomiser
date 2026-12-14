// Switching tabs (src/panel/tabs.ts): which tabs' panels are kept, and which one is on screen.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepTabs, shownTab, type TabRef } from '../src/panel/tabs.ts';

const tab = (tabId: number, url: string | null = `https://site${tabId}.example/`): TabRef => ({ tabId, url });
const ids = (kept: readonly TabRef[]) => kept.map((t) => t.tabId);
const none = new Set<number>();

test('keepTabs: the followed tab first, then the others newest first, at most four', () => {
  let kept: readonly TabRef[] = [];
  for (const id of [1, 2, 3, 4, 5]) kept = keepTabs(kept, tab(id), null, none);
  assert.deepEqual(ids(kept), [5, 4, 3, 2]);
  kept = keepTabs(kept, tab(3), null, none);
  assert.deepEqual(ids(kept), [3, 5, 4, 2]);
});

test('keepTabs: the same list when nothing changed; the latest address when it did', () => {
  const kept = keepTabs([], tab(1), null, none);
  assert.equal(keepTabs(kept, tab(1), 1, none), kept);
  const moved = keepTabs(kept, tab(1, 'https://other.example/'), 1, none);
  assert.notEqual(moved, kept);
  assert.equal(moved[0].url, 'https://other.example/');
});

test('keepTabs: never drops the panel on screen, which stays until the next one is ready', () => {
  let kept: readonly TabRef[] = [tab(1)];
  for (const id of [2, 3, 4, 5, 6]) kept = keepTabs(kept, tab(id), 1, none);
  assert.deepEqual(ids(kept), [6, 5, 4, 1]);
});

test('keepTabs: a closed tab goes once it is off screen', () => {
  const kept = [tab(2), tab(1)];
  const closed = new Set([2]);
  assert.deepEqual(ids(keepTabs(kept, null, 2, closed)), [2, 1], 'still on screen: kept');
  assert.deepEqual(ids(keepTabs(kept, tab(1), 1, closed)), [1], 'the next tab is shown: gone');
});

test('shownTab: the followed tab once ready, else the one shown last while it reads', () => {
  const kept = [tab(1), tab(2)];
  assert.equal(shownTab(2, new Set([1, 2]), 1, kept), 2);
  assert.equal(shownTab(2, new Set([1]), 1, kept), 1, 'tab 2 still reading: tab 1 stays');
  assert.equal(shownTab(null, new Set([1]), 1, kept), 1);
  assert.equal(shownTab(2, new Set([1]), null, kept), null, 'nothing shown yet: nothing');
  assert.equal(shownTab(3, new Set([1, 3]), 1, kept), 1, 'not kept yet: not shown');
  assert.equal(shownTab(2, new Set([1]), 9, kept), null, 'the last one is gone');
});
