import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockedBy, dyCspVerdict, governing, keepForDy, listHas, missText, parsePolicy, sourceAllows } from '../src/checks/csp.ts';

const PAGE = new URL('https://www.example.com/basket');
const allows = (source: string, url: string, page = PAGE) => sourceAllows(source, new URL(url), page);

// What DY's docs list, as a site would write it.
const DY_POLICY = [
  "default-src 'self'",
  "script-src 'self' https://*.dynamicyield.com 'unsafe-inline' 'unsafe-eval'",
  "connect-src 'self' https://*.dynamicyield.com https://*.dy-api.com",
  "style-src 'self' https://*.dynamicyield.com 'unsafe-inline'",
  "img-src 'self' https://*.dynamicyield.com data:",
].join('; ');

test('parsePolicy reads directives, and the first of a repeated one counts', () => {
  const p = parsePolicy("Default-Src 'self';  connect-src https://a.example ;; connect-src *");
  assert.deepEqual(p.get('default-src'), ["'self'"]);
  assert.deepEqual(p.get('connect-src'), ['https://a.example']);
});

test('keepForDy keeps only the directives DY needs, one string per policy', () => {
  const kept = keepForDy("default-src 'self'; frame-ancestors 'none'; report-uri /csp, connect-src https://x.example; upgrade-insecure-requests");
  assert.deepEqual(kept, ["default-src 'self'", 'connect-src https://x.example']);
  assert.deepEqual(keepForDy('frame-ancestors https://a.example'), []);
});

test('governing falls back from script-src-elem to script-src to default-src', () => {
  assert.equal(governing(parsePolicy("default-src 'self'"), 'script-src-elem')?.name, 'default-src');
  assert.equal(governing(parsePolicy("default-src 'self'; script-src *"), 'script-src-elem')?.name, 'script-src');
  assert.equal(governing(parsePolicy("img-src 'self'"), 'connect-src'), null);
});

test('host sources: wildcards match subdomains, not the bare domain', () => {
  assert.ok(allows('https://*.dynamicyield.com', 'https://async-px.dynamicyield.com/uia'));
  assert.ok(allows('*.dynamicyield.com', 'https://cdn.dynamicyield.com/api/1/api_static.js'));
  assert.ok(!allows('https://*.dynamicyield.com', 'https://dynamicyield.com/'));
  assert.ok(!allows('https://*.dynamicyield.com', 'https://direct.dy-api.com/v2/serve/user/choose'));
  assert.ok(allows('cdn.dynamicyield.com', 'https://cdn.dynamicyield.com/x.js'));
  assert.ok(!allows('cdn.dynamicyield.com', 'https://cdn-eu.dynamicyield.com/x.js'));
});

test('schemes, self, ports and paths', () => {
  assert.ok(allows('https:', 'https://anything.example/'));
  assert.ok(!allows('https:', 'http://anything.example/'));
  assert.ok(allows('http:', 'https://anything.example/'), 'http: allows the https upgrade');
  assert.ok(allows("'self'", 'https://www.example.com/api'));
  assert.ok(!allows("'self'", 'https://cdn.example.com/api'));
  assert.ok(allows('*', 'https://direct.dy-api.com/'));
  assert.ok(!allows("'none'", 'https://www.example.com/'));
  assert.ok(!allows("'nonce-abc'", 'https://www.example.com/'));
  assert.ok(!allows('https://cdn.dynamicyield.com:8443', 'https://cdn.dynamicyield.com/'));
  assert.ok(allows('https://cdn.dynamicyield.com:*', 'https://cdn.dynamicyield.com:8443/'));
  assert.ok(allows('https://cdn.dynamicyield.com/api/', 'https://cdn.dynamicyield.com/api/1/api_static.js'));
  assert.ok(!allows('https://cdn.dynamicyield.com/api/', 'https://cdn.dynamicyield.com/scripts/x.js'));
  assert.ok(allows('https://cdn.dynamicyield.com/api/1/api_static.js', 'https://cdn.dynamicyield.com/api/1/api_static.js'));
  // No scheme: the page's own, or https from an http page.
  const httpPage = new URL('http://localhost:3000/');
  assert.ok(allows('*.dynamicyield.com', 'https://st.dynamicyield.com/', httpPage));
});

test("'unsafe-inline' doesn't count beside a nonce, a hash or 'strict-dynamic'", () => {
  assert.ok(listHas(["'self'", "'unsafe-inline'"], "'unsafe-inline'"));
  assert.ok(!listHas(["'unsafe-inline'", "'nonce-r4nd0m'"], "'unsafe-inline'"));
  assert.ok(!listHas(["'unsafe-inline'", "'sha256-abc='"], "'unsafe-inline'"));
  assert.ok(listHas(["'unsafe-eval'", "'nonce-r4nd0m'"], "'unsafe-eval'"));
});

test('blockedBy names the directive and host, across every enforced policy', () => {
  const page = 'https://www.example.com/';
  assert.deepEqual(blockedBy(["connect-src 'self' https://*.dynamicyield.com"], 'connect-src', 'https://direct.dy-api.com/v2/serve/user/choose', page), { directive: 'connect-src', host: 'direct.dy-api.com' });
  assert.deepEqual(blockedBy(["default-src 'self'"], 'connect-src', 'https://async-px.dynamicyield.com/uia', page), { directive: 'default-src', host: 'async-px.dynamicyield.com' });
  assert.equal(blockedBy(['connect-src *', "img-src 'self'"], 'connect-src', 'https://direct.dy-api.com/', page), null);
  // Two policies: both must allow it.
  assert.deepEqual(blockedBy(['connect-src *', "connect-src 'self'"], 'connect-src', 'https://direct.dy-api.com/', page)?.directive, 'connect-src');
  assert.equal(blockedBy([], 'connect-src', 'https://direct.dy-api.com/', page), null);
});

test("dyCspVerdict: DY's own list passes, for script and API sites", () => {
  const v = dyCspVerdict([DY_POLICY], PAGE.href, 'US', true);
  assert.deepEqual(v, { none: false, misses: [], open: [] });
  assert.deepEqual(dyCspVerdict([], PAGE.href, 'US', false), { none: true, misses: [], open: [] });
});

test('dyCspVerdict names what a strict policy leaves out', () => {
  const v = dyCspVerdict(["default-src 'self'; script-src 'self' https://cdn.dynamicyield.com 'unsafe-inline'; img-src *"], PAGE.href, 'US', false);
  assert.equal(
    missText(v.misses),
    "script-src lacks 'unsafe-eval'; default-src doesn’t allow async-px.dynamicyield.com, st.dynamicyield.com, rcom.dynamicyield.com or cdn.dynamicyield.com and lacks 'unsafe-inline'; img-src lacks data:",
  );
  assert.deepEqual(v.open, []);
});

test('dyCspVerdict checks the API hosts only for sites that call the API from the browser, by data centre', () => {
  const policy = "connect-src 'self' https://*.dynamicyield.com";
  assert.deepEqual(dyCspVerdict([policy], PAGE.href, 'EU', false).misses, []);
  assert.equal(missText(dyCspVerdict([policy], PAGE.href, 'EU', true).misses), 'connect-src doesn’t allow direct.dy-api.eu or direct-collect.dy-api.eu');
  assert.equal(missText(dyCspVerdict([policy], PAGE.href, 'US', true).misses), 'connect-src doesn’t allow direct.dy-api.com or direct-collect.dy-api.com');
});

test("dyCspVerdict leaves 'strict-dynamic' and nonces open rather than guess", () => {
  const v = dyCspVerdict(["script-src 'nonce-r4nd0m' 'strict-dynamic' 'unsafe-inline' 'unsafe-eval' https:"], PAGE.href, 'US', false);
  assert.deepEqual(v.misses, []);
  assert.equal(v.open.length, 2);
  assert.match(v.open[0], /^script-src uses 'strict-dynamic'/);
  assert.match(v.open[1], /^script-src has 'unsafe-inline', but its nonce, hash or 'strict-dynamic' turns that off/);
});
