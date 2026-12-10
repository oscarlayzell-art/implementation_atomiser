import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CookieFilter, parseCookieWrite } from '../src/shared/cookies.ts';

test('reads what a document.cookie write does', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  assert.deepEqual(parseCookieWrite('_dyid=-42; path=/; domain=.Example.com; max-age=31536000', now), {
    name: '_dyid', value: '-42', domain: '.example.com', path: '/', deleted: false,
  });
  assert.equal(parseCookieWrite('_dyjsession=; max-age=0', now)?.deleted, true);
  assert.equal(parseCookieWrite('_dyjsession=x; expires=Thu, 01 Jan 1970 00:00:00 GMT', now)?.deleted, true);
  assert.equal(parseCookieWrite('_dyjsession=x; expires=Fri, 01 Jan 2100 00:00:00 GMT', now)?.deleted, false);
  assert.equal(parseCookieWrite('flag', now)?.value, '');
  assert.equal(parseCookieWrite('=x', now), null);
});

test('keeps identity cookies on every change and others once a page', () => {
  const f = new CookieFilter();
  // _dyid: every new value, never the same value twice in a row.
  assert.equal(f.keep('_dyid', '.example.com', '/', '-1', false), true);
  assert.equal(f.keep('_dyid', 'example.com', '/', '-1', false), false, 'same cookie, same value');
  assert.equal(f.keep('_dyid', '.example.com', '/', '-2', false), true);
  assert.equal(f.keep('_dyid', '.example.com', '/', '-2', true), true, 'removal is a change');
  // _dy_soct: rewritten with a new value hundreds of times a page, kept once.
  assert.equal(f.keep('_dy_soct', '.example.com', '/', 'a', false), true);
  assert.equal(f.keep('_dy_soct', '.example.com', '/', 'b', false), false);
  assert.equal(f.keep('_dy_soct', '.example.com', '/', 'c', false), false);
  f.newPage();
  assert.equal(f.keep('_dy_soct', '.example.com', '/', 'd', false), true, 'once more on a new page');
  assert.equal(f.keep('_dyid', '.example.com', '/', '-2', true), true, 'and identity cookies too, so a refresh on each load shows');
  assert.equal(f.keep('_dyid', '.example.com', '/', '-2', true), false);
});
