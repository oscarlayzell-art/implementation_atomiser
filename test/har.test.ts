import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiReport } from '../src/checks/api.ts';
import { contextReport } from '../src/checks/context.ts';
import { dashboardReport } from '../src/checks/dashboard.ts';
import { errorsReport } from '../src/checks/errors.ts';
import { reportsOf } from '../src/checks/findings.ts';
import { eventsReport } from '../src/checks/events.ts';
import { identityReport } from '../src/checks/identity.ts';
import { currentLoad, isHarLoad, setupReport } from '../src/checks/setup.ts';
import { logFromExport, logFromHar, openFile } from '../src/shared/har.ts';
import { headOf, tagsOf } from '../src/shared/html-head.ts';
import { groupByPage, type LogEntry, type NoteEntry, type PageEntry } from '../src/shared/log.ts';
import { answer, decision, decisionIdFor, DYID, DYN, SECTION, SITE, STAT, T0, YEAR_S } from './fixtures.ts';

// ---- A HAR as Chrome's DevTools saves it ----------------------------------------------------------

type Headers = Array<{ name: string; value: string }>;

interface EntryOptions {
  method?: string;
  status?: number;
  mime?: string;
  text?: string;
  base64?: boolean;
  type?: string;
  initiator?: string;
  dest?: string;
  purpose?: string;
  cookie?: string;
  setCookie?: string[];
  location?: string;
  post?: string;
  ms?: number;
  page?: string;
  error?: string;
}

function at(ms: number): string {
  return new Date(T0 + ms).toISOString();
}

function entry(ms: number, url: string, o: EntryOptions = {}): Record<string, unknown> {
  const req: Headers = [];
  if (o.dest) req.push({ name: 'Sec-Fetch-Dest', value: o.dest });
  if (o.purpose) req.push({ name: 'Sec-Purpose', value: o.purpose });
  if (o.cookie) req.push({ name: 'Cookie', value: o.cookie });
  const res: Headers = [{ name: 'Content-Type', value: o.mime ?? 'text/plain' }];
  for (const c of o.setCookie ?? []) res.push({ name: 'Set-Cookie', value: c });
  if (o.location) res.push({ name: 'Location', value: o.location });
  const text = o.text ?? '';
  return {
    startedDateTime: at(ms),
    time: o.ms ?? 50,
    pageref: o.page ?? 'page_1',
    _resourceType: o.type ?? 'other',
    _initiator: { type: o.initiator ?? 'other' },
    request: {
      method: o.method ?? 'GET',
      url,
      headers: req,
      cookies: [],
      ...(o.post !== undefined ? { postData: { mimeType: 'application/json', text: o.post } } : {}),
    },
    response: {
      status: o.status ?? 200,
      headers: res,
      cookies: [],
      content: { size: text.length, mimeType: o.mime ?? 'text/plain', ...(text ? { text: o.base64 ? Buffer.from(text).toString('base64') : text } : {}), ...(o.base64 ? { encoding: 'base64' } : {}) },
      redirectURL: o.location ?? '',
      _error: o.error ?? null,
    },
    timings: { blocked: 1, dns: -1, connect: -1, send: 1, wait: (o.ms ?? 50) - 10, receive: 8 },
  };
}

function har(entries: Array<Record<string, unknown>>, pages: Array<{ id: string; url: string; ms: number; ready?: number }> = [{ id: 'page_1', url: `${SITE}/`, ms: 0, ready: 400 }]): unknown {
  return {
    log: {
      version: '1.2',
      creator: { name: 'WebInspector', version: '537.36' },
      pages: pages.map((p) => ({ startedDateTime: at(p.ms), id: p.id, title: p.url, pageTimings: { onContentLoad: p.ready ?? 400, onLoad: (p.ready ?? 400) + 200 } })),
      entries,
    },
  };
}

const PRE = (host: string) => `<link rel="preconnect" href="//${host}.dynamicyield.com">`;
const SNIPPET = [
  '<meta charset="utf-8">',
  PRE('cdn-eu'),
  PRE('st-eu'),
  PRE('rcom-eu'),
  '<script>window.DY = window.DY || {}; DY.recommendationContext = { type: "HOMEPAGE" };</script>',
  `<script src="//cdn-eu.dynamicyield.com/api/${SECTION}/api_dynamic.js"></script>`,
  `<script src="//cdn-eu.dynamicyield.com/api/${SECTION}/api_static.js"></script>`,
].join('\n');

function html(head: string, body = '<p>Hello</p>'): string {
  return `<!doctype html><html lang="en-GB"><head>${head}<title>Shop</title></head><body>${body}</body></html>`;
}

const UIA = 'https://async-px-eu.dynamicyield.com/uia?cnst=1&sec=' + SECTION;
const DPX = 'https://async-px-eu.dynamicyield.com/dpx?cnst=1';
const CHOOSE = 'https://direct.dy-api.eu/v2/serve/user/choose';

function homeLoad(o: { cookie?: string; setCookie?: string[]; body?: string } = {}): Array<Record<string, unknown>> {
  const chooseBody = JSON.stringify({ user: { dyid: DYID, dyid_server: DYID }, session: { dy: 'sess-1' }, context: { page: { type: 'HOMEPAGE', data: [] } }, selector: { names: ['Hero banner'] } });
  return [
    entry(0, `${SITE}/`, { type: 'document', dest: 'document', mime: 'text/html', text: html(SNIPPET, o.body), cookie: o.cookie, setCookie: o.setCookie, ms: 120 }),
    entry(130, DYN, { type: 'script', initiator: 'parser', mime: 'application/javascript', ms: 30 }),
    entry(135, STAT, { type: 'script', initiator: 'parser', mime: 'application/javascript', ms: 40 }),
    entry(300, UIA, { method: 'POST', type: 'xhr', post: JSON.stringify({ ctx: { type: 'HOMEPAGE', data: [] }, url: `${SITE}/` }), mime: 'application/json', text: '{}' }),
    entry(500, CHOOSE, { method: 'POST', type: 'fetch', post: chooseBody, mime: 'application/json', text: JSON.stringify(answer([decision('Hero banner', decisionIdFor([2000001]))])), ms: 80 }),
  ];
}

function only<T extends LogEntry['k']>(log: LogEntry[], k: T): Array<Extract<LogEntry, { k: T }>> {
  return log.filter((e): e is Extract<LogEntry, { k: T }> => e.k === k);
}

function opened(file: unknown): LogEntry[] {
  const r = logFromHar(file);
  assert.ok(r.ok, r.ok ? '' : r.error);
  return r.log;
}

// ---- The page, its requests and its HTML ------------------------------------------------------

test('a Chrome HAR becomes page loads and DY requests, with a summary of the file', () => {
  const r = logFromHar(har(homeLoad({ cookie: `_dyid=${DYID}; _dyid_server=${DYID}; other=1` })));
  assert.ok(r.ok);
  assert.equal(r.summary.kind, 'har');
  assert.equal(r.summary.savedBy, 'Chrome');
  assert.equal(r.summary.site, 'example.com');
  assert.equal(r.summary.pages, 1);
  assert.equal(r.summary.requests, 5);
  assert.equal(r.summary.dyRequests, 4);
  assert.equal(r.summary.noCookies, false);
  const pages = only(r.log, 'page');
  assert.equal(pages.length, 1);
  assert.equal(pages[0].from, 'har');
  assert.deepEqual(pages[0].sentDyCookies, ['_dyid', '_dyid_server']);
  assert.deepEqual(only(r.log, 'dy').map((e) => e.kind), ['script-dynamic', 'script-static', 'pageview', 'choose']);
  assert.ok(isHarLoad(currentLoad(groupByPage(r.log))));
});

test('the page’s HTML stands in for the watcher: DY’s tags, the head’s layout and the context above the scripts', () => {
  const log = opened(har(homeLoad()));
  const tags = only(log, 'note').filter((n) => n.kind === 'script-tag');
  assert.equal(tags.length, 2);
  for (const n of tags) {
    const d = n.data as Record<string, unknown>;
    assert.equal(d.insertedBy, null);
    assert.equal(d.inHead, true);
    assert.equal(d.async, false);
  }
  const ready = only(log, 'note').find((n) => n.kind === 'dom-ready')!;
  assert.equal(ready.t, T0 + 400, 'DOMContentLoaded from the HAR’s page timings');
  const head = (ready.data as { head: { context: number; dy: Array<{ index: number }> } }).head;
  assert.ok(head.context < head.dy[0].index);
  const setup = setupReport(currentLoad(groupByPage(log))!);
  const status = (id: string) => setup.checks.find((c) => c.id === id)?.status;
  assert.equal(status('setup.found'), 'ok');
  assert.equal(status('setup.context-first'), 'ok');
  assert.equal(status('setup.objects'), 'unknown');
});

test('a DOMContentLoaded the HAR puts after the next page load falls back to when the page arrived', () => {
  const second = homeLoad().map((e) => ({ ...e, startedDateTime: new Date(Date.parse(String(e.startedDateTime)) + 5000).toISOString() }));
  const ready = (file: unknown) => only(opened(file), 'note').filter((n) => n.kind === 'dom-ready').map((n) => n.t - T0);
  // One tab's two page loads under one HAR page, which says DOMContentLoaded fired 9 s in (as Playwright saves them).
  assert.deepEqual(ready(har([...homeLoad(), ...second], [{ id: 'page_1', url: `${SITE}/`, ms: 0, ready: 9000 }])), [120, 5120]);
  // Chrome's own times are kept.
  assert.deepEqual(ready(har(homeLoad())), [400]);
});

test('a HAR without the page’s HTML says so instead of judging the snippet', () => {
  const entries = homeLoad();
  (entries[0].response as { content: Record<string, unknown> }).content = { size: 0, mimeType: 'text/html' };
  const log = opened(har(entries));
  const setup = setupReport(currentLoad(groupByPage(log))!);
  const own = setup.checks.find((c) => c.id === 'setup.own-code');
  assert.equal(own?.status, 'unknown');
  assert.match(own!.detail, /no copy of the page’s HTML/);
});

test('HTML saved as base64 is read too', () => {
  const entries = homeLoad();
  entries[0] = entry(0, `${SITE}/`, { type: 'document', dest: 'document', mime: 'text/html', text: html(SNIPPET), base64: true, ms: 120 });
  const log = opened(har(entries));
  assert.equal(only(log, 'note').filter((n) => n.kind === 'script-tag').length, 2);
});

test('a server redirect is one page load; frames and pages loaded ahead aren’t loads', () => {
  const log = opened(har([
    entry(0, 'http://example.com/', { type: 'document', dest: 'document', status: 301, location: `${SITE}/`, ms: 20 }),
    ...homeLoad().map((e) => ({ ...e, startedDateTime: at(Date.parse(String(e.startedDateTime)) - T0 + 30) })),
    entry(700, `${SITE}/frame.html`, { type: 'document', dest: 'iframe', initiator: 'parser', mime: 'text/html', text: html('') }),
    entry(800, `${SITE}/products/1`, { type: 'document', dest: 'document', purpose: 'prefetch', mime: 'text/html', text: html('') }),
  ]));
  const pages = only(log, 'page');
  assert.equal(pages.length, 2);
  assert.equal(pages[0].url, `${SITE}/`);
  assert.equal(pages[0].redirectedFrom, 'http://example.com/');
  assert.equal(pages[1].speculative, 'prefetch');
  const r = logFromHar(har([entry(0, `${SITE}/`, { type: 'document', dest: 'document', mime: 'text/html', text: html('') })]));
  assert.ok(r.ok && r.summary.pages === 1);
});

test('an Experience API call keeps its answer, so the API checks read the campaigns', () => {
  const log = opened(har(homeLoad()));
  const api = apiReport(log);
  assert.equal(api.counts.choose, 1);
  assert.equal(api.calls[0].answer?.choices.length, 1);
  assert.equal(api.checks.find((c) => c.id === 'api.failed')?.status, 'ok');
});

test('a failed DY request keeps Chrome’s error', () => {
  const entries = homeLoad();
  entries.push(entry(900, DPX, { method: 'POST', type: 'ping', status: 0, error: 'net::ERR_BLOCKED_BY_CLIENT', post: JSON.stringify({ name: 'Add to Cart', props: '{}' }) }));
  const log = opened(har(entries));
  const dpx = only(log, 'dy').find((e) => e.kind === 'event')!;
  assert.equal(dpx.error, 'net::ERR_BLOCKED_BY_CLIENT');
  const errors = errorsReport(log);
  assert.equal(errors.checks.find((c) => c.id === 'errors.failed')?.status, 'differs');
  assert.equal(errors.checks.find((c) => c.id === 'errors.console')?.status, 'unknown');
});

// ---- Cookies -------------------------------------------------------------------------------------

test('Home from a HAR: no failed DY request rather than nothing broken (no console), and the context set in the HTML', () => {
  const d = dashboardReport(reportsOf(opened(har(homeLoad({ cookie: `_dyid=${DYID}` })))));
  const broken = d.answers.find((a) => a.id === 'broken');
  assert.deepEqual([broken?.answer, broken?.sub, broken?.status], ['No failed DY requests', 'A HAR doesn’t hold the console, so script errors can’t be seen', 'unknown']);
  // No watcher, so no time: the context tile says the HTML set it.
  assert.deepEqual([d.context?.at, d.context?.inHtml, d.context?.status], [null, true, 'ok']);
});

test('a Set-Cookie for _dyid_server is judged as the watcher judges it', () => {
  const sc = `_dyid_server=${DYID}; Max-Age=${YEAR_S}; Domain=.example.com; Path=/; Secure; SameSite=Lax`;
  const log = opened(har(homeLoad({ cookie: `_dyid=${DYID}`, setCookie: [sc] })));
  const r = identityReport(log);
  assert.equal(r.har, true);
  const status = (id: string) => r.checks.find((c) => c.id === id)?.status;
  assert.equal(status('identity.match'), 'ok');
  assert.equal(status('identity.server'), 'ok');
  assert.equal(status('identity.expiry'), 'ok');
  assert.equal(status('identity.scope'), 'ok');
  assert.equal(status('identity.secure'), 'ok');
  assert.equal(status('identity.same-site'), 'ok');
  assert.equal(status('identity.every-load'), 'ok');
  assert.equal(r.dyidServer?.unknown, undefined);
});

test('a cookie seen only in a Cookie header has a value and nothing else, never a session cookie', () => {
  const log = opened(har(homeLoad({ cookie: `_dyid=${DYID}; _dyid_server=${DYID}` })));
  const r = identityReport(log);
  assert.equal(r.dyidServer?.unknown, true);
  const check = (id: string) => r.checks.find((c) => c.id === id)!;
  assert.equal(check('identity.match').status, 'ok');
  for (const id of ['identity.server', 'identity.expiry', 'identity.scope', 'identity.secure', 'identity.same-site', 'identity.every-load']) {
    assert.equal(check(id).status, 'unknown', id);
  }
  assert.doesNotMatch(check('identity.expiry').detail, /session/i);
  assert.match(r.dyidServerBy ?? '', /Cookie header/);
});

test('a HAR saved without cookies says how to save one with them', () => {
  const log = opened(har(homeLoad()));
  const r = identityReport(log);
  const present = r.checks.find((c) => c.id === 'identity.present')!;
  assert.equal(present.status, 'unknown');
  assert.match(present.detail, /Allow to generate HAR with sensitive data/);
  const ids = apiReport(log).checks.find((c) => c.id === 'api.ids-match');
  assert.notEqual(ids?.status, 'differs');
});

test('consent and opt-out are never judged from a HAR', () => {
  const log = opened(har(homeLoad({ cookie: `_dyid=${DYID}` })));
  const r = identityReport(log);
  assert.equal(r.consent.checks.length, 1);
  assert.equal(r.consent.checks[0].status, 'unknown');
  assert.equal(r.checks.find((c) => c.id === 'identity.opt-out')?.status, 'unknown');
});

test('an ID a call sent that differs from the last Cookie header counts only once the next page still had the old one', () => {
  const other = '9999999999999999999';
  const chooseWith = (ms: number, dyid: string) => entry(ms, CHOOSE, {
    method: 'POST', type: 'fetch', mime: 'application/json', text: JSON.stringify(answer([])),
    post: JSON.stringify({ user: { dyid, dyid_server: dyid }, session: { dy: 's' }, context: { page: { type: 'HOMEPAGE', data: [] } }, selector: { names: ['x'] } }),
  });
  // The page may have changed the cookie between the page request and the call: not known.
  const alone = apiReport(opened(har([...homeLoad({ cookie: `_dyid=${DYID}` }).slice(0, 4), chooseWith(500, other)])));
  assert.equal(alone.calls[0].idRows.find((r) => r.field === 'user.dyid')?.status, 'unknown');
  // The next page request still carried the old value: the call sent another ID than the page had.
  const pages = [{ id: 'page_1', url: `${SITE}/`, ms: 0 }, { id: 'page_2', url: `${SITE}/p`, ms: 2000 }];
  const kept = apiReport(opened(har([
    ...homeLoad({ cookie: `_dyid=${DYID}` }).slice(0, 4),
    chooseWith(500, other),
    entry(2000, `${SITE}/p`, { type: 'document', dest: 'document', mime: 'text/html', text: html(''), cookie: `_dyid=${DYID}`, page: 'page_2' }),
  ], pages)));
  assert.equal(kept.calls[0].idRows.find((r) => r.field === 'user.dyid')?.status, 'differs');
});

// ---- What a HAR can't show ------------------------------------------------------------------------

test('page views close together can’t be called a burst from a HAR: its clicks aren’t known', () => {
  const entries = homeLoad();
  entries.push(entry(900, UIA, { method: 'POST', type: 'xhr', post: JSON.stringify({ ctx: { type: 'OTHER', data: [] } }), mime: 'application/json', text: '{}' }));
  const log = opened(har(entries));
  const events = eventsReport(log);
  const views = events.groups.flatMap((g) => g.checks).find((c) => c.id === 'event.views');
  assert.equal(views?.status, 'unknown');
  const steady = contextReport(log).timing.find((c) => c.id === 'context.steady');
  assert.notEqual(steady?.status, 'differs');
});

test('the last page load may end before DY sent its page view', () => {
  const entries = homeLoad().filter((e) => (e.request as { url: string }).url !== UIA);
  const events = eventsReport(opened(har(entries)));
  assert.equal(events.groups.flatMap((g) => g.checks).find((c) => c.id === 'event.views')?.status, 'unknown');
});

test('DY IDs the server wrote into the page are found, as the page scan finds them', () => {
  const id = decisionIdFor([2000009], 7);
  const log = opened(har(homeLoad({ body: `<div data-dy-decision="${id}">Hi</div>` })));
  const ids = only(log, 'note').filter((n): n is NoteEntry => n.kind === 'dy-ids');
  assert.equal(ids.length, 1);
  const d = ids[0].data as { source: string; items: Array<{ where: string; variations: number[] }> };
  assert.equal(d.source, 'page');
  assert.equal(d.items[0].where, 'the page’s HTML');
  assert.deepEqual(d.items[0].variations, [2000009]);
  assert.equal(apiReport(log).server.length, 1);
});

// ---- Other files -----------------------------------------------------------------------------------

test('a log the Atomiser saved opens as it was', () => {
  const entries: LogEntry[] = [{ k: 'page', t: T0, id: 'p1', url: `${SITE}/`, sentDyCookies: [] } as PageEntry, { k: 'note', t: T0 + 5, url: `${SITE}/`, kind: 'start', data: {} }];
  const r = logFromExport({ tool: 'Implementation Atomiser', version: '0.5.0', exportedAt: new Date(T0).toISOString(), url: `${SITE}/`, entries });
  assert.ok(r.ok);
  assert.equal(r.summary.kind, 'log');
  assert.equal(r.summary.savedBy, 'Implementation Atomiser 0.5.0');
  assert.equal(r.summary.pages, 1);
  assert.equal(r.log.length, 2);
});

test('openFile tells a HAR from a saved log, and says what’s wrong with anything else', () => {
  const asHar = openFile(JSON.stringify(har(homeLoad())));
  assert.ok(asHar.ok && asHar.summary.kind === 'har');
  const asLog = openFile(JSON.stringify({ tool: 'Implementation Atomiser', version: '0.6.0', entries: [{ k: 'page', t: T0, id: 'p', url: `${SITE}/` }] }));
  assert.ok(asLog.ok && asLog.summary.kind === 'log');
  for (const bad of ['not json', '[]', '{"log":{}}', JSON.stringify({ log: { entries: [] } })]) {
    const r = openFile(bad);
    assert.equal(r.ok, false, bad);
    assert.ok(!r.ok && r.error.length > 10);
  }
});

// ---- The HTML scan ---------------------------------------------------------------------------------

test('tags in the head stay there until the body starts, and comments and scripts’ text are skipped', () => {
  const tags = tagsOf(`<!doctype html><html><head><!-- <script src="/no.js"></script> --><script>var s = "<script src='/inner.js'>";</script><link rel="preconnect" href="//cdn-eu.dynamicyield.com"></head><body><script src="/body.js"></script></body></html>`);
  const scripts = tags.filter((t) => t.name === 'script');
  assert.deepEqual(scripts.map((t) => t.attrs.src ?? null), [null, '/body.js']);
  assert.deepEqual(scripts.map((t) => t.inHead), [true, false]);
});

test('the head scan reads DY’s tags, the context, consent, base URL, language and CSP', () => {
  const h = headOf(html([
    '<base href="https://cdn.example.com/assets/">',
    '<meta http-equiv="Content-Security-Policy" content="script-src \'self\' cdn-eu.dynamicyield.com">',
    '<script>DY.userActiveConsent = { accepted: true };</script>',
    SNIPPET,
  ].join('')), `${SITE}/`);
  assert.equal(h.lang, 'en-GB');
  assert.equal(h.dy.length, 2);
  assert.ok(h.consent !== null && h.context !== null && h.consent < h.context);
  assert.ok(h.context! < h.dy[0].index);
  assert.equal(h.dyLinks.length, 3);
  assert.deepEqual(h.csp, ["script-src 'self' cdn-eu.dynamicyield.com"]);
  assert.equal(h.kinds.length, h.count);
});
