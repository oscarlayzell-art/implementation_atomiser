import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_TEXT,
  daysToExpiry,
  decodeRequestBody,
  decodeText,
  maybeJson,
  parseSetCookie,
  queryParams,
} from '../src/shared/decode.ts';

test('decodes JSON, form, text and empty bodies', () => {
  const json = decodeText('{"name":"Add to Cart","properties":{"value":49.99}}');
  assert.equal(json.format, 'json');
  assert.deepEqual(json.value, { name: 'Add to Cart', properties: { value: 49.99 } });

  const form = decodeText('a=1&b=%7B%22x%22%3A2%7D&a=3');
  assert.equal(form.format, 'form');
  assert.deepEqual(form.value, { a: ['1', '3'], b: { x: 2 } });

  assert.equal(decodeText('hello world').format, 'text');
  assert.equal(decodeText('   ').format, 'empty');
  assert.equal(decodeText('{not json').format, 'text');
});

test('cuts long bodies and keeps the byte count', () => {
  const long = 'x'.repeat(MAX_TEXT + 10);
  const d = decodeText(long);
  assert.equal(d.truncated, true);
  assert.equal(d.text.length, MAX_TEXT);
  assert.equal(d.bytes, MAX_TEXT + 10);
});

test('decodes webRequest bodies', () => {
  const form = decodeRequestBody({ formData: { ev: ['{"name":"Purchase"}'], n: ['1'] } });
  assert.ok(form);
  assert.equal(form.format, 'form');
  assert.deepEqual(form.value, { ev: { name: 'Purchase' }, n: '1' });

  const bytes = new TextEncoder().encode('{"a":1}');
  const raw = decodeRequestBody({ raw: [{ bytes: bytes.buffer.slice(0) as ArrayBuffer }] });
  assert.ok(raw);
  assert.deepEqual(raw.value, { a: 1 });

  assert.equal(decodeRequestBody(undefined), null);
  assert.equal(decodeRequestBody({ error: 'Unknown error.' })?.value, '(Unknown error.)');
});

test('reads query parameters, unpacking JSON values', () => {
  assert.deepEqual(queryParams('https://async-px.dynamicyield.com/uia?sec=1&ctx=%7B%22type%22%3A%22HOMEPAGE%22%7D'), {
    sec: '1',
    ctx: { type: 'HOMEPAGE' },
  });
  assert.deepEqual(queryParams('nonsense'), {});
  assert.equal(maybeJson('[1,2'), '[1,2');
});

test('parses Set-Cookie headers and their lifetime', () => {
  const c = parseSetCookie('_dyid_server=-123; Max-Age=31540000; Domain=.example.com; Path=/; Secure; SameSite=Lax');
  assert.ok(c);
  assert.equal(c.name, '_dyid_server');
  assert.equal(c.value, '-123');
  assert.equal(c.domain, '.example.com');
  assert.equal(c.secure, true);
  assert.equal(c.httpOnly, false);
  assert.equal(c.sameSite, 'Lax');
  assert.equal(Math.round(daysToExpiry(c, Date.now()) ?? 0), 365);

  const now = Date.parse('2026-12-10T12:00:00Z');
  const e = parseSetCookie('_dyjsession=abc; Expires=Thu, 10 Dec 2026 12:30:00 GMT; HttpOnly');
  assert.ok(e);
  assert.equal(e.httpOnly, true);
  assert.equal(e.secure, false);
  assert.ok(Math.abs((daysToExpiry(e, now) ?? 0) - 1 / 48) < 1e-9);

  assert.equal(daysToExpiry({ name: 's', value: '', secure: false, httpOnly: false }, now), null);
  assert.equal(parseSetCookie('=nothing'), null);
});
