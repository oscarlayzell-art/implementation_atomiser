import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorsReport, FIX_CONSOLE, FIX_CSP, FIX_CSP_API, FIX_FAILED_REQUEST, FIX_RETRY, policiesOf } from '../src/checks/errors.ts';
import { groupByPage, type LogEntry, type PageCsp, type PageEntry } from '../src/shared/log.ts';
import { CHOOSE_URL, DYN, load, note, req, SITE, STAT, T0 } from './fixtures.ts';

const at = (ms: number) => T0 + ms;
const find = (log: LogEntry[], id: string) => errorsReport(log).checks.find((c) => c.id === id);

/** One load whose page response carried these policies (from build 0.4.0 on). */
function withCsp(log: LogEntry[], csp: PageCsp): LogEntry[] {
  (log[0] as PageEntry).csp = csp;
  return log;
}

const consoleError = (ms: number, message: string, frames = [`${STAT}:21:3`], level = 'error') =>
  note(at(ms), 'console', { level, message, frames, by: frames.length ? 'stack' : 'text' });

test('an error DY’s code logged differs, naming its file', () => {
  const log = load({ extra: [() => consoleError(600, "TypeError: Cannot read properties of null (reading 'appendChild')")] });
  const r = errorsReport(log);
  assert.equal(r.errors.length, 1);
  assert.deepEqual({ source: r.errors[0].source, file: r.errors[0].file, at: r.errors[0].at }, { source: 'console', file: 'api_static.js', at: 600 });
  const c = find(log, 'errors.console')!;
  assert.equal(c.status, 'differs');
  assert.equal(c.detail, "1 error on this page load. The first: “TypeError: Cannot read properties of null (reading 'appendChild')” in api_static.js.");
  assert.equal(c.fix, FIX_CONSOLE);
});

test('warnings are listed but don’t count, and hidden errors are said', () => {
  const log = load({
    extra: [
      () => consoleError(600, 'DY: deprecated call', [`${STAT}:9:1`], 'warn'),
      () => note(at(650), 'page-error', { hidden: true }),
    ],
  });
  const r = errorsReport(log);
  assert.equal(r.errors.length, 1);
  assert.equal(r.hidden, 1);
  const c = find(log, 'errors.console')!;
  assert.equal(c.status, 'ok');
  assert.match(c.detail, /Chrome hid the details of 1 error from scripts on other hosts/);
});

test('a DY request an ad blocker stopped is counted once, not again as its tag’s error', () => {
  const log = load({ blocked: 'net::ERR_BLOCKED_BY_CLIENT' });
  const r = errorsReport(log);
  assert.equal(r.failed.length, 1);
  assert.deepEqual({ what: r.failed[0].what, how: r.failed[0].how, url: r.failed[0].url }, { what: 'api_dynamic.js', how: 'blocked', url: DYN });
  const c = find(log, 'errors.failed')!;
  assert.equal(c.status, 'differs');
  assert.equal(c.detail, 'api_dynamic.js: blocked by an extension in this browser, such as an ad blocker.');
  assert.equal(c.fix, FIX_FAILED_REQUEST);
});

test('HTTP errors fail, aborted requests and 304s don’t', () => {
  const log = load({
    extra: [
      () => req(at(700), 'https://rcom-eu.dynamicyield.com/v3/recommend/9876543', { type: 'xmlhttprequest', status: 503 }),
      () => req(at(710), 'https://async-px-eu.dynamicyield.com/dpx?cnst=1', { type: 'ping', error: 'net::ERR_ABORTED' }),
      () => req(at(720), DYN, { status: 304 }),
    ],
  });
  const r = errorsReport(log);
  assert.deepEqual(r.failed.map((f) => `${f.what}: ${f.reason}`), ['Recommendations (rcom): HTTP 503']);
});

test('a Choose the page’s policy stopped: no request left, so the policy names the cause', () => {
  const log = withCsp(
    load({
      extra: [
        () => note(at(600), 'fetch-error', { url: CHOOSE_URL, method: 'POST', error: 'TypeError: Failed to fetch' }),
        // DY's code left the promise to fail: the same failure, not counted again.
        () => note(at(602), 'page-error', { message: 'TypeError: Failed to fetch', frames: [`${STAT}:21:3`], rejection: true }),
      ],
    }),
    { enforce: ["connect-src 'self' https://*.dynamicyield.com"], report: [] },
  );
  const r = errorsReport(log);
  assert.equal(r.errors.length, 0);
  assert.equal(r.failed.length, 1);
  assert.deepEqual({ what: r.failed[0].what, how: r.failed[0].how, url: r.failed[0].url }, { what: 'Choose', how: 'csp', url: CHOOSE_URL });
  assert.equal(find(log, 'errors.failed')?.detail, 'Choose: blocked by the page’s Content Security Policy: connect-src doesn’t allow direct.dy-api.eu.');
  assert.equal(find(log, 'errors.console')?.status, 'ok');
});

test('a fetch that failed with no request and no policy to blame was stopped in the page', () => {
  const log = withCsp(load({ extra: [() => note(at(600), 'fetch-error', { url: CHOOSE_URL, method: 'POST', error: 'TypeError: Failed to fetch' })] }), { enforce: [], report: [] });
  assert.equal(errorsReport(log).failed[0]?.reason, 'Stopped before it left the page: no request reached the network');
});

test('DY answered but the page couldn’t read it: CORS. Aborts are left out', () => {
  const log = load({
    extra: [
      () => req(at(590), CHOOSE_URL, { method: 'POST', type: 'xmlhttprequest', status: 200, tEnd: at(640) }),
      () => note(at(641), 'fetch-error', { url: CHOOSE_URL, method: 'POST', error: 'TypeError: Failed to fetch' }),
      () => note(at(700), 'xhr-error', { url: 'https://direct-collect.dy-api.eu/v2/collect/user/engagement', method: 'POST', error: 'AbortError: The user aborted a request.' }),
    ],
  });
  const r = errorsReport(log);
  assert.deepEqual(r.failed.map((f) => `${f.what}: ${f.reason}`), ['Choose: DY answered (HTTP 200), but the browser kept the answer from the page (CORS)']);
});

test('a policy violation Chrome did report counts once, before the failed fetch', () => {
  const log = withCsp(
    load({
      extra: [
        () => note(at(600), 'fetch-error', { url: CHOOSE_URL, method: 'POST', error: 'TypeError: Failed to fetch' }),
        () => note(at(601), 'csp', { blocked: CHOOSE_URL, directive: 'connect-src', disposition: 'enforce', source: '', line: 0 }),
      ],
    }),
    { enforce: ["connect-src 'self'"], report: [] },
  );
  const r = errorsReport(log);
  assert.deepEqual(r.failed.map((f) => f.reason), ['Blocked by the page’s Content Security Policy (connect-src)']);
});

test('the page’s policy against DY’s list: unknown before 0.4.0, ok without one, differs when it blocks', () => {
  assert.equal(find(load(), 'errors.csp')?.status, 'unknown');
  assert.equal(find(load(), 'errors.csp')?.detail, 'This log is from a build before 0.4.0, which didn’t read the policy.');
  const none = withCsp(load(), { enforce: [], report: [] });
  assert.deepEqual([find(none, 'errors.csp')?.status, find(none, 'errors.csp')?.detail], ['ok', 'The page sets no Content Security Policy.']);
  const strict = withCsp(load(), { enforce: ["default-src 'self'; script-src 'self' https://*.dynamicyield.com 'unsafe-inline' 'unsafe-eval'; style-src * 'unsafe-inline'; img-src * data:"], report: [] });
  const c = find(strict, 'errors.csp')!;
  assert.equal(c.status, 'differs');
  assert.equal(c.detail, 'default-src doesn’t allow async-px-eu.dynamicyield.com, st-eu.dynamicyield.com or rcom-eu.dynamicyield.com.');
  assert.equal(c.fix, FIX_CSP);
});

test('a report-only policy blocks nothing: no failed request, and the CSP check notes it (0.7.37)', () => {
  const STATIC = 'https://cdn-eu.dynamicyield.com/api/9876543/api_static.js';
  const reported = withCsp(
    load({ extra: [() => note(at(150), 'csp', { blocked: STATIC, directive: 'script-src-elem', disposition: 'report', source: '', line: 0 })] }),
    { enforce: [], report: [] },
  );
  const r = errorsReport(reported);
  assert.deepEqual(r.failed, [], 'the request went through');
  assert.equal(find(reported, 'errors.failed')?.status, 'ok');
  assert.deepEqual([find(reported, 'errors.csp')?.status, find(reported, 'errors.csp')?.detail], [
    'na',
    'The page enforces no Content Security Policy, so nothing of DY’s is blocked. A report-only policy reported api_static.js (script-src-elem): it only reports it for now, and would block it if the site enforced the policy.',
  ]);
  // Only the report-only header, no report raised yet: read against DY's list.
  const header = withCsp(load(), { enforce: [], report: ["default-src 'self'"] });
  assert.equal(find(header, 'errors.csp')?.status, 'na');
  assert.match(find(header, 'errors.csp')?.detail ?? '', /^The page enforces no Content Security Policy, so nothing of DY’s is blocked\. A report-only policy would block DY if enforced: default-src doesn’t allow /);
  assert.equal(find(header, 'errors.csp')?.fix, undefined, 'a note, not a fix');
});

test('the API hosts are checked once the site calls the API from the browser, and a <meta> policy counts', () => {
  const log = withCsp(
    load({
      extra: [
        () => req(at(590), CHOOSE_URL, { method: 'POST', type: 'xmlhttprequest', status: 200 }),
        () => note(at(300), 'dom-ready', { page: { lang: 'en', breadcrumb: [], csp: ["connect-src 'self' https://*.dynamicyield.com"] } }),
      ],
    }),
    { enforce: [], report: [] },
  );
  assert.deepEqual(policiesOf(groupByPage(log)[0]), ["connect-src 'self' https://*.dynamicyield.com"]);
  const c = find(log, 'errors.csp')!;
  assert.equal(c.status, 'differs');
  assert.equal(c.detail, 'connect-src doesn’t allow direct.dy-api.eu or direct-collect.dy-api.eu.');
  assert.equal(c.fix, `${FIX_CSP}${FIX_CSP_API}`);
});

test('engagements DY kept to send again', () => {
  const kept = (retry: unknown) => load({ storage: { local: ['_dyrc'], session: [], ...(retry === undefined ? {} : { retry }) } as never });
  assert.equal(find(kept(undefined), 'errors.retry')?.status, 'unknown');
  assert.equal(find(kept({}), 'errors.retry')?.status, 'ok');
  const c = find(kept({ _dyrc: { bytes: 420, items: 2 } }), 'errors.retry')!;
  assert.equal(c.status, 'differs');
  assert.equal(c.detail, 'DY kept 2 items in _dyrc in local storage, to send again after a request failed.');
  assert.equal(c.fix, FIX_RETRY);
});

test('speed: script times, the first Choose and the page view, newest load first', () => {
  const first = load();
  const second = load({ t0: T0 + 60_000, url: `${SITE}/p/1`, extra: [(t0) => req(t0 + 250, CHOOSE_URL, { method: 'POST', type: 'xmlhttprequest', status: 200, tEnd: t0 + 330 })] });
  const r = errorsReport([...first, ...second]);
  assert.equal(r.speed.length, 2);
  assert.equal(r.speed[0].url, `${SITE}/p/1`);
  assert.deepEqual(r.speed[0].scripts.map((s) => [s.file, s.ms, s.start]), [['api_dynamic.js', 48, 32], ['api_static.js', 87, 33]]);
  assert.deepEqual(r.speed[0].choose, { sent: 250, answered: 330 });
  assert.equal(r.speed[0].pageView, 200);
  assert.equal(r.speed[1].choose, null);
});
