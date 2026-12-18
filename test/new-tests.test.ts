import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newTestOf, newTestTitle } from '../src/checks/new-tests.ts';

test('every catalogue test is merged, so no check carries the not-merged badge', () => {
  for (const id of ['identity.stable', 'event.prop.cuid', 'event.cuid', 'api.consent', 'consent.accept', 'setup.found']) {
    assert.equal(newTestOf(id), null);
  }
});

test('the badge tooltip still names the catalogue ID, for the next unmerged test', () => {
  assert.match(
    newTestTitle({ ref: 'N99', version: '9.9.9', kind: 'new', what: 'example' }),
    /^New test N99 \(9\.9\.9, not merged yet\): example\. .*Find N99 in the Atomiser test catalogue\.$/,
  );
});
