import assert from 'node:assert/strict';
import { test } from 'node:test';
import { masker, maskJson, maskText, NO_MASK, secretsOf } from '../src/shared/mask.ts';
import { maskId } from '../src/shared/text.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { CHOOSE_URL, cookie, DYID, dpx, IDS, jsonBody, note, req, SESSION, snapshot, T0 } from './fixtures.ts';

const SERVER_ID = '-7317502948016342215';
const ORDER = 'ORDER-778899';
const CUID = 'c0ffee-4711-customer';

const log: LogEntry[] = [
  snapshot(T0, [cookie('_dyid', DYID), cookie('_dyid_server', SERVER_ID), cookie('_dyjsession', SESSION), cookie('_dy_soct', '1765450000.123')]),
  req(T0 + 100, CHOOSE_URL, { method: 'POST', body: jsonBody({ user: { dyid: DYID, dyid_server: SERVER_ID }, session: { dy: SESSION }, selector: { names: ['Hero'] } }) }),
  dpx(T0 + 200, 'Purchase', { dyType: 'purchase-v1', value: 10, currency: 'GBP', uniqueTransactionId: ORDER }),
  dpx(T0 + 300, 'Login', { dyType: 'login-v1', cuid: CUID, cuidType: 'email' }),
  note(T0 + 400, 'load', { storage: { local: [], session: [], ids: { _dyid: DYID } } }),
  // Too short to mask by value: it would match by chance elsewhere.
  snapshot(T0 + 500, [cookie('_dyid', '4242')]),
];

test('secretsOf collects the IDs from cookies, Choose, dpx and storage, longest first', () => {
  const secrets = secretsOf(log);
  assert.deepEqual(new Set(secrets), new Set([DYID, SERVER_ID, SESSION, ORDER, CUID]));
  assert.ok(secrets.every((s, i) => i === 0 || secrets[i - 1].length >= s.length));
});

test('maskText hides every secret, wherever it sits in the text', () => {
  const secrets = secretsOf(log);
  const text = `GET /uia?dyid=${DYID}&jsession=${SESSION} order ${ORDER}`;
  const masked = maskText(text, secrets);
  for (const s of [DYID, SESSION, ORDER]) assert.ok(!masked.includes(s), s);
  assert.ok(masked.includes(maskId(DYID)) && masked.includes('GET /uia?dyid='));
  assert.equal(maskText('nothing to hide', secrets), 'nothing to hide');
});

test('maskJson masks ID keys, DY cookie values by their name, and cookie lines; other values only by secret', () => {
  const secrets = secretsOf(log);
  const value = {
    user: { dyid: 'not-in-the-log-but-an-id', dyid_server: SERVER_ID },
    cookies: [{ name: '_dy_soct', value: '1765450000.123' }, { name: 'site_pref', value: 'dark' }],
    write: { raw: '_dy_soct=1765450000.123; path=/; max-age=31536000' },
    siteWrite: { raw: 'theme=dark; path=/' },
    note: `uid ${DYID}`,
    count: 3,
    decisionId: 12345678,
  };
  const m = maskJson(value, secrets);
  assert.equal(m.user.dyid, maskId('not-in-the-log-but-an-id'));
  assert.equal(m.user.dyid_server, maskId(SERVER_ID));
  assert.equal(m.cookies[0].value, maskId('1765450000.123'));
  assert.equal(m.cookies[1].value, 'dark');
  assert.equal(m.write.raw, `_dy_soct=${maskId('1765450000.123')}; path=/; max-age=31536000`);
  assert.equal(m.siteWrite.raw, 'theme=dark; path=/');
  assert.equal(m.note, `uid ${maskId(DYID)}`);
  assert.equal(m.count, 3);
  assert.equal(m.decisionId, maskId('12345678'));
  // A copy: the log itself is never changed.
  assert.equal(value.user.dyid_server, SERVER_ID);
});

test('masker: off shows everything as it is; on masks ids, text and JSON', () => {
  const secrets = secretsOf(log);
  assert.equal(NO_MASK.text(`id ${DYID}`), `id ${DYID}`);
  const off = masker(false, secrets);
  assert.equal(off.id(DYID), DYID);
  assert.deepEqual(off.json(IDS), IDS);
  const on = masker(true, secrets);
  assert.equal(on.id(DYID), maskId(DYID));
  assert.equal(on.text(`id ${DYID}`), `id ${maskId(DYID)}`);
  assert.equal(on.json({ session: { dy: SESSION } }).session.dy, maskId(SESSION));
});
