import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DyRequestEntry, LogEntry, PageGroup } from '../src/shared/log.ts';
import {
  callerLabel,
  describeChoose,
  describeEngagement,
  describeResponse,
  guessEventName,
  isNoise,
  lifeLabel,
  pageFacts,
  summarize,
} from '../src/panel/summary.ts';
import {
  entryKey,
  exportFileName,
  exportText,
  formatOffset,
  matchesFilter,
  panelState,
} from '../src/panel/view.ts';

function dy(kind: DyRequestEntry['kind'], url: string, extra: Partial<DyRequestEntry> = {}): DyRequestEntry {
  const u = new URL(url);
  return {
    k: 'dy', t: 100, id: `r-${kind}`, url, method: 'POST', kind, host: u.hostname, path: u.pathname,
    region: u.hostname.includes('-eu') || u.hostname.endsWith('.eu') ? 'EU' : 'US', type: 'xmlhttprequest', params: {}, body: null, ...extra,
  };
}

const json = (value: unknown) => ({ format: 'json' as const, value, text: JSON.stringify(value), bytes: 10, truncated: false });

test('summarises DY requests', () => {
  const pv = summarize(dy('pageview', 'https://async-px-eu.dynamicyield.com/uia', { status: 200, tEnd: 185 }));
  assert.equal(pv.tag, 'uia');
  assert.equal(pv.style, 'uia');
  assert.equal(pv.text, 'Page view');
  assert.match(pv.sub ?? '', /200 · 85 ms$/);

  const ev = summarize(dy('event', 'https://async-px.dynamicyield.com/dpx', { body: json({ name: 'Add to Cart', properties: { dyType: 'add-to-cart-v1' } }) }));
  assert.equal(ev.style, 'dpx');
  assert.equal(ev.text, 'Event Add to Cart');

  const blocked = summarize(dy('event', 'https://async-px.dynamicyield.com/dpx', { error: 'net::ERR_BLOCKED_BY_CLIENT' }));
  assert.match(blocked.sub ?? '', /ERR_BLOCKED_BY_CLIENT/);

  const choose = summarize(
    dy('choose', 'https://direct.dy-api.com/v2/serve/user/choose', {
      body: json({ user: { dyid: '1', dyid_server: '1' }, session: { dy: 's' }, selector: { names: ['PDP Recs', 'Banner'] }, context: { page: { type: 'PRODUCT' } } }),
    }),
  );
  assert.equal(choose.style, 'api');
  assert.equal(choose.text, 'Choose: 2 selectors · PRODUCT · sent dyid, dyid_server, session dy');

  const eng = summarize(dy('engagement-api', 'https://direct-collect.dy-api.com/v2/collect/user/engagement', { body: json({ engagements: [{ type: 'SLOT_CLICK' }] }) }));
  assert.equal(eng.text, 'Engagement: SLOT_CLICK');

  const script = summarize(dy('script-dynamic', 'https://cdn-eu.dynamicyield.com/api/9876543/api_dynamic.js', { method: 'GET', fromCache: true }));
  assert.equal(script.text, 'api_dynamic.js (from cache)');
  assert.equal(script.style, 'plain');
});

test('describes Choose calls that send no IDs', () => {
  assert.equal(describeChoose({ selector: { names: ['A'] } }), 'Choose: 1 selector · sent no IDs');
  assert.equal(describeChoose('nonsense'), 'Choose');
  assert.equal(describeEngagement({}), 'Engagement');
});

test('finds event names wherever the body keeps them', () => {
  assert.equal(guessEventName({ events: [{ eventName: 'Purchase' }] }), 'Purchase');
  assert.equal(guessEventName({ a: { b: { c: { d: { e: { name: 'too deep' } } } } } }), null);
  assert.equal(guessEventName(null), null);
});

test('summarises cookies and page notes', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const set = summarize(
    { k: 'site-set-cookie', t: 1, url: 'https://www.example.com/', type: 'main_frame', cookies: [{ name: '_dyid_server', value: '1', maxAge: 31536000, secure: true, httpOnly: false, domain: '.example.com' }] },
    now,
  );
  assert.equal(set.text, "Site's server set _dyid_server (Secure, 365 days, .example.com)");
  assert.equal(set.sub, 'page response /');

  const snap = summarize(
    { k: 'cookies', t: 1, url: 'https://www.example.com/', cookies: [{ name: '_dyjsession', value: 'x', domain: '.example.com', path: '/', secure: false, httpOnly: false, sameSite: 'lax', session: true }] },
    now,
  );
  assert.equal(snap.text, 'DY cookies now: _dyjsession');
  assert.equal(snap.sub, '_dyjsession not Secure, session');

  const page = 'https://www.example.com/p/socks';
  const ctx = summarize({ k: 'note', t: 1, url: page, kind: 'context', data: { value: { type: 'PRODUCT', data: ['SKU1'] }, by: ['https://www.example.com/app.js:12:5'] } });
  assert.equal(ctx.text, 'Context set: PRODUCT [SKU1]');
  assert.equal(ctx.sub, 'by app.js (line 12)');

  const change = summarize({ k: 'cookie-change', t: 1, removed: false, cause: 'explicit', cookie: { name: '_dyjsession', value: 'x', domain: '.example.com', path: '/', secure: true, httpOnly: false, sameSite: 'lax', session: false, expirationDate: now / 1000 + 1800 } }, now);
  assert.equal(change.text, '_dyjsession set, Secure');
  assert.equal(change.sub, '30 min left');

  const tag = summarize({ k: 'note', t: 1, url: '', kind: 'script-tag', data: { src: 'https://cdn.dynamicyield.com/api/8765432/api_static.js', async: true, inHead: true, headIndex: 2, headCount: 30 } });
  assert.equal(tag.text, 'api_static.js tag added (in head, 3 of 30, async)');

  const unknown = summarize({ k: 'note', t: 1, url: '', kind: 'mystery', data: { a: 1 } });
  assert.equal(unknown.text, '{"a":1}');
});

test('hides rows that repeat what webRequest logged', () => {
  const known: LogEntry = { k: 'note', t: 1, url: '', kind: 'resource', data: { url: 'https://async-px.dynamicyield.com/uia' } };
  const other: LogEntry = { k: 'note', t: 1, url: '', kind: 'resource', data: { url: 'https://new.dynamicyield.com/x' } };
  const fetchNote: LogEntry = { k: 'note', t: 1, url: '', kind: 'fetch', data: { url: 'https://direct.dy-api.com/v2/serve/user/choose' } };
  const response: LogEntry = { k: 'note', t: 1, url: '', kind: 'fetch-response', data: { url: 'https://direct.dy-api.com/v2/serve/user/choose' } };
  assert.equal(isNoise(known), true);
  assert.equal(isNoise(other), false);
  assert.equal(isNoise(fetchNote), true);
  assert.equal(isNoise(fetchNote, true), false);
  assert.equal(isNoise(response), true, 'an empty answer is hidden');
  const answered: LogEntry = { k: 'note', t: 1, url: '', kind: 'fetch-response', data: { url: 'https://direct.dy-api.com/v2/serve/user/choose', body: '{"choices":[]}' } };
  assert.equal(isNoise(answered), false);
  assert.equal(isNoise(response, true), false);
});

test('names who made a change', () => {
  const page = 'https://www.example.com/p/socks#top';
  assert.equal(callerLabel('https://www.example.com/p/socks:5:13', page), 'by an inline script (line 5)');
  assert.equal(callerLabel('https://www.googletagmanager.com/gtm.js:3:900', page), 'by gtm.js from www.googletagmanager.com (line 3)');
  assert.equal(callerLabel('https://www.example.com/static/app.js', page), 'by app.js');
});

test('says what Choose answered and how long cookies live', () => {
  const body = JSON.stringify({ choices: [{ name: 'PDP Recs' }], cookies: [{ name: '_dyid_server' }, { name: '_dyjsession' }] });
  assert.equal(
    describeResponse({ url: 'https://direct.dy-api.com/v2/serve/user/choose', status: 200, body }),
    'Choose answered: 1 choice (PDP Recs) · cookies to set: _dyid_server, _dyjsession',
  );
  assert.equal(describeResponse({ url: 'https://async-px.dynamicyield.com/dpx', status: 200, body: '' }), 'dpx answered with no body');
  assert.equal(lifeLabel(30 * 60000), '30 min');
  assert.equal(lifeLabel(5 * 3600000), '5 h');
  assert.equal(lifeLabel(365 * 86400000), '365 days');
  assert.equal(lifeLabel(-1), 'expired');
});

test('collects quick facts for a page load', () => {
  const entries: LogEntry[] = [
    dy('script-dynamic', 'https://cdn-eu.dynamicyield.com/api/9876543/api_dynamic.js'),
    dy('pageview', 'https://async-px-eu.dynamicyield.com/uia'),
    dy('event', 'https://async-px-eu.dynamicyield.com/dpx'),
    dy('event', 'https://async-px-eu.dynamicyield.com/dpx'),
    dy('choose', 'https://direct.dy-api.com/v2/serve/user/choose'),
    { k: 'note', t: 1, url: '', kind: 'context', data: { value: { type: 'CART' } } },
  ];
  const f = pageFacts(entries);
  assert.equal(f.sectionId, '9876543');
  assert.equal(f.region, 'EU');
  assert.deepEqual(f.hostRegions, ['EU', 'US']);
  assert.equal(f.context, 'CART');
  assert.deepEqual([f.pageviews, f.events, f.chooses], [1, 2, 1]);
});

test('filters, keys and times', () => {
  const setCookie = dy('choose', 'https://direct.dy-api.com/v2/serve/user/choose', { setCookies: [{ name: '_dyid_server', value: '1', secure: true, httpOnly: false }] });
  assert.ok(matchesFilter(setCookie, 'cookies'));
  assert.ok(matchesFilter(setCookie, 'dy'));
  assert.ok(!matchesFilter(setCookie, 'notes'));
  assert.ok(matchesFilter({ k: 'note', t: 1, url: '', kind: 'cookie-write', data: {} }, 'cookies'));
  assert.equal(entryKey(setCookie), 'dy:r-choose');
  assert.equal(formatOffset(85.4), '+85 ms');
  assert.equal(formatOffset(1240), '+1.24 s');
  assert.equal(formatOffset(-12), '−12 ms');
});

test('works out what the panel should show', () => {
  const start: LogEntry = { k: 'note', t: 1050, url: '', kind: 'start', data: {} };
  const pageAt = (t: number): PageGroup => ({ page: { k: 'page', t, url: 'https://www.example.com/', sentDyCookies: [] }, entries: [] });
  assert.equal(panelState(null, null, [], 0), 'no-site');
  assert.equal(panelState('www.example.com', null, [], 0), 'checking');
  assert.equal(panelState('www.example.com', false, [], 0), 'ask');
  assert.equal(panelState('www.example.com', true, [], 0), 'reload');
  assert.equal(panelState('www.example.com', true, [pageAt(1000)], 2000), 'watching');
  assert.equal(panelState('www.example.com', true, [pageAt(1000)], 9000), 'reload');
  assert.equal(panelState('www.example.com', true, [{ ...pageAt(1000), entries: [start] }], 9000), 'watching');
});

test('exports the log as one JSON file', () => {
  const at = new Date(2026, 11, 10, 14, 3);
  const text = exportText('0.0.1', 'https://www.example.com/', [], at);
  const file = JSON.parse(text);
  assert.equal(file.tool, 'Implementation Atomiser');
  assert.equal(file.version, '0.0.1');
  assert.deepEqual(file.entries, []);
  assert.equal(exportFileName('example.com', at), 'atomiser-log-example.com-2026-12-10-1403.json');
  assert.equal(exportFileName(null, at), 'atomiser-log-site-2026-12-10-1403.json');
});
