// N14 (0.7.56): _dyjsession lasts about 30 minutes, whoever writes it. A site may write it (an
// API-first site copies it from Choose's answer), but not with a longer life, or none at all.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixList } from '../src/checks/fixes.ts';
import { identityReport } from '../src/checks/identity.ts';
import { newTestOf } from '../src/checks/new-tests.ts';
import { ticketOf } from '../src/checks/tickets.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { SECTION, SITE, T0, answer, choose, decision, load, scriptWrites } from './fixtures.ts';

const DY_SCRIPT = `https://cdn-eu.dynamicyield.com/api/${SECTION}/api_static.js:1:2000`;
const INLINE = `${SITE}/:95:12`;
const SESSION = 'abcdefghijklmnopqrstuvwxyz012345';
const life = (log: LogEntry[]) => identityReport(log).checks.find((c) => c.id === 'identity.session-life');

test('DY’s script and the site’s server both giving it 30 minutes passes', () => {
  const log: LogEntry[] = [
    ...load({ t0: T0 }),
    ...scriptWrites(T0 + 300, `_dyjsession=${SESSION};max-age=1800;path=/`, DY_SCRIPT),
    { k: 'site-set-cookie', t: T0 + 60_000, url: `${SITE}/next`, type: 'main_frame', status: 200, cookies: [{ name: '_dyjsession', value: SESSION, maxAge: 1800, secure: true, httpOnly: false }] },
  ];
  const c = life(log)!;
  assert.equal(c.status, 'ok');
  assert.match(c.detail, /^Every write gave it about 30 minutes \(1 by DY’s script, 1 by the site’s server\)\.$/);
});

test('the page’s own code giving it 7 days differs, naming the script, and gets its own ticket', () => {
  const log = [...load({ t0: T0 }), ...scriptWrites(T0 + 744, `_dyjsession=${SESSION};max-age=604800;path=/`, INLINE)];
  const c = life(log)!;
  assert.equal(c.status, 'differs');
  assert.match(c.detail, /^_dyjsession was written by an inline script \(line 95\) at \+744 ms on \/ with a life of 7 days\. A DY session lasts about 30 minutes, as DY’s script gives it\.$/);
  assert.match(c.fix ?? '', /Max-Age=1800/);
  // Its own ticket, not part of the _dyid_server one.
  const fixes = fixList(log, { version: 'test' }).fixes;
  const f = fixes.find((x) => x.checks.includes('identity.session-life'))!;
  assert.equal(f.id, 'identity.session-life');
  const t = ticketOf(f);
  assert.equal(t.title, 'Give _dyjsession 30 minutes');
  assert.equal(t.component, 'ITP');
  assert.equal(t.done, 'In Application › Cookies, after each page: _dyjsession expires 30 minutes ahead.');
});

test('a session cookie written by the site differs: it lasts until the browser closes', () => {
  const c = life([...load({ t0: T0 }), ...scriptWrites(T0 + 500, `_dyjsession=${SESSION};path=/`, INLINE)])!;
  assert.equal(c.status, 'differs');
  assert.match(c.detail, /no expiry, so it lasts until the browser closes/);
});

test('a value Choose returned: too short is API calls’ finding, too long is this one’s', () => {
  const returned = choose(T0 + 200, { answer: answer([decision('Hero banner', 'dec-1')], [{ name: '_dyjsession', value: SESSION, maxAge: 1800 }]) });
  // Set as a session cookie: api.cookies-set says so, not this check.
  const short = life([...load({ t0: T0 }), ...returned, ...scriptWrites(T0 + 400, `_dyjsession=${SESSION};path=/`, INLINE)])!;
  assert.equal(short.status, 'ok');
  // Set for a week: longer than Choose's maxAge.
  const long = life([...load({ t0: T0 }), ...returned, ...scriptWrites(T0 + 400, `_dyjsession=${SESSION};max-age=604800;path=/`, INLINE)])!;
  assert.equal(long.status, 'differs');
  assert.match(long.detail, /as Choose’s maxAge \(30 min\) said\.$/);
});

test('no _dyjsession write: no row; and the row is marked as unmerged test N14', () => {
  assert.equal(life(load({ t0: T0 }).filter((e) => !JSON.stringify(e).includes('_dyjsession'))), undefined);
  assert.equal(newTestOf('identity.session-life')?.ref, 'N14');
  assert.equal(newTestOf('identity.session-life')?.kind, 'new');
});
