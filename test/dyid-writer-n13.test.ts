// N13 (0.7.57): only DY's script writes _dyid. identity.stable's row also differs when the site's own
// code or server writes it, even with the same value. A script that writes _dyid_server too is one
// fix, so its _dyid write joins the _dyid_server ticket; otherwise it has a ticket of its own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixList } from '../src/checks/fixes.ts';
import { identityReport } from '../src/checks/identity.ts';
import { ticketOf } from '../src/checks/tickets.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { DYID, SECTION, SITE, T0, load, scriptWrites } from './fixtures.ts';

const DY_SCRIPT = `https://cdn-eu.dynamicyield.com/api/${SECTION}/api_static.js:1:2000`;
const stable = (log: LogEntry[]) => identityReport(log).checks.find((c) => c.id === 'identity.stable');

test('only DY’s script writing _dyid passes', () => {
  const c = stable([...load({ t0: T0 }), ...scriptWrites(T0 + 300, `_dyid=${DYID};max-age=31536000;path=/`, DY_SCRIPT)])!;
  assert.equal(c.status, 'ok');
});

test('the page’s own code writing _dyid with the same value differs, with a ticket of its own', () => {
  const log = [
    ...load({ t0: T0 }),
    ...scriptWrites(T0 + 300, `_dyid=${DYID};max-age=31536000;path=/`, DY_SCRIPT),
    ...scriptWrites(T0 + 744, `_dyid=${DYID};max-age=604800;path=/`, `${SITE}/:96:4`),
  ];
  const c = stable(log)!;
  assert.equal(c.status, 'differs');
  assert.match(c.detail, /^_dyid was written by an inline script \(line 96\) at \+744 ms on \/, with a life of 7 days\. Only DY’s script writes _dyid/);
  assert.match(c.fix ?? '', /^Remove the code that writes _dyid/);
  const f = fixList(log, { version: 'test' }).fixes.find((x) => x.checks.includes('identity.stable'))!;
  assert.equal(f.id, 'identity.stable');
  const t = ticketOf(f);
  assert.equal(t.title, 'Stop writing _dyid from the page');
  assert.equal(t.component, 'ITP');
});

test('a changed value still reads as a changed value, not as a site write', () => {
  const c = stable([
    ...load({ t0: T0 }),
    ...scriptWrites(T0 + 300, `_dyid=${DYID};max-age=31536000;path=/`, DY_SCRIPT),
    ...scriptWrites(T0 + 744, '_dyid=999;max-age=604800;path=/', `${SITE}/:96:4`),
  ])!;
  assert.equal(c.status, 'differs');
  assert.match(c.detail, /^_dyid changed from/);
});

test('one script writing both _dyid and _dyid_server: one _dyid_server ticket that names both', () => {
  const log = [
    ...load({ t0: T0 }),
    ...scriptWrites(T0 + 300, `_dyid=${DYID};max-age=31536000;path=/`, DY_SCRIPT),
    ...scriptWrites(T0 + 744, `_dyid=${DYID};max-age=604800;path=/`, `${SITE}/:96:4`),
    ...scriptWrites(T0 + 745, `_dyid_server=${DYID};max-age=31536000;path=/;domain=.example.com;secure`, `${SITE}/:97:4`),
  ];
  const fixes = fixList(log, { version: 'test' }).fixes;
  assert.equal(fixes.filter((x) => x.checks.includes('identity.stable')).length, 1);
  const f = fixes.find((x) => x.checks.includes('identity.stable'))!;
  assert.equal(f.id, 'dyid-server');
  const t = f.ticket ?? ticketOf(f);
  assert.ok(t.saw.includes('The same script writes _dyid too, which only DY’s script should write.'));
  assert.match(t.fix?.[0].text ?? '', /stop the script that writes _dyid_server and _dyid:$/);
});
