import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newTestOf, newTestTitle } from '../src/checks/new-tests.ts';

test('tests not merged yet carry their catalogue ID, for the panel badge', () => {
  assert.equal(newTestOf('identity.stable')?.ref, 'N9');
  assert.equal(newTestOf('event.prop.cuid')?.ref, 'N10');
  assert.equal(newTestOf('event.cuid')?.kind, 'changed');
  assert.equal(newTestOf('setup.found'), null);
  assert.match(newTestTitle(newTestOf('api.consent')!), /^New test N2 \(0\.7\.39, not merged yet\): .*Find N2 in the Atomiser test catalogue\.$/);
});
