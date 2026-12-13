import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DyRequestEntry, LogEntry, PageGroup } from '../src/shared/log.ts';
import {
  callerLabel,
  describeBatch,
  describeChoose,
  describeEngagement,
  describeImp,
  describeResponse,
  describeVar,
  guessEventName,
  isNoise,
  keyField,
  lifeLabel,
  oneLine,
  pageFacts,
  summarize,
} from '../src/panel/summary.ts';
import {
  entryKey,
  eventsAfter,
  exportFileName,
  exportText,
  formatOffset,
  lastUserClick,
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

test('describes the beacons DY sends for impressions', () => {
  // Shapes from script 2.105 on two live sites.
  assert.equal(
    describeBatch({ md: { rurl: 'https://www.example.com/' }, data: [{ type: 'imp' }, { type: 'imp' }, { type: 'rcom' }, { type: 'strategy_imp' }] }),
    'Batch: imp ×2, rcom ×1, strategy_imp ×1',
  );
  assert.equal(describeBatch({}), 'Batch');
  assert.equal(describeVar({ t: 'ri', e: 1676556, va: '[102280259]', ve: '105848955' }), 'var ri: experience 1676556, variation 102280259');
  assert.equal(describeVar(null), 'Engagement with DY content');
  assert.equal(describeImp({ exps: JSON.stringify([['1676556', '105848955'], ['1680180', '106016594']]) }), 'imp: 2 experiences');
  assert.equal(describeImp({}), 'Engagement with monitored content');
  const batch = summarize(dy('batch', 'https://async-px-eu.dynamicyield.com/batch', { body: json({ data: [{ type: 'imp' }] }) }));
  assert.equal(batch.tag, 'batch');
  assert.equal(batch.text, 'Batch: imp ×1');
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

  const click = summarize({ k: 'note', t: 1, url: page, kind: 'user-click', data: { selector: '#atc', tag: 'button', text: 'Add to basket' } });
  assert.equal(click.text, 'You clicked button "Add to basket"');
  assert.equal(click.style, 'click');
  const scripted = summarize({ k: 'note', t: 1, url: page, kind: 'click-test', data: { selector: '#atc', found: true, tag: 'button', text: 'Add to basket', shown: false } });
  assert.equal(scripted.text, 'Scripted click on button "Add to basket" (hidden element)');
  const missing = summarize({ k: 'note', t: 1, url: page, kind: 'click-test', data: { selector: '#nope', found: false } });
  assert.equal(missing.text, 'Scripted click: nothing matches #nope');

  const redirected = summarize({ k: 'page', t: 1, url: 'https://www.example.com/en/', redirectedFrom: 'https://www.example.com/', sentDyCookies: [] });
  assert.equal(redirected.text, 'Page load, redirected from /');

  const cached = summarize({ k: 'note', t: 1, url: page, kind: 'resource', data: { url: 'https://cdn-eu.dynamicyield.com/api/9880743/api_dynamic.js', initiatorType: 'script', startTime: 1199, responseEnd: 1199, duration: 0, transferSize: 0 } });
  assert.equal(cached.text, 'api_dynamic.js came from the memory cache');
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
  assert.deepEqual(f.eventNames, [['unnamed', 2]]);

  // Scripts from the memory cache never reach Chrome's request log: the tags still count.
  const named = pageFacts([
    { k: 'note', t: 1, url: '', kind: 'script-tag', data: { src: 'https://cdn-eu.dynamicyield.com/api/9880743/api_dynamic.js' } },
    { k: 'note', t: 1, url: '', kind: 'script-tag', data: { src: 'https://st-eu.dynamicyield.com/st?sec=9880743' } },
    dy('event', 'https://async-px-eu.dynamicyield.com/dpx', { body: json({ name: 'Add to Cart' }) }),
    dy('event', 'https://async-px-eu.dynamicyield.com/dpx', { body: json({ name: 'PDP View' }) }),
    dy('event', 'https://async-px-eu.dynamicyield.com/dpx', { body: json({ name: 'Add to Cart' }) }),
  ]);
  assert.equal(named.sectionId, '9880743');
  assert.deepEqual(named.scripts, ['api_dynamic.js']);
  assert.deepEqual(named.eventNames, [['Add to Cart', 2], ['PDP View', 1]]);
});

test('filters, keys and times', () => {
  const setCookie = dy('choose', 'https://direct.dy-api.com/v2/serve/user/choose', { setCookies: [{ name: '_dyid_server', value: '1', secure: true, httpOnly: false }] });
  assert.ok(matchesFilter(setCookie, 'cookies'));
  assert.ok(matchesFilter(setCookie, 'dy'));
  assert.ok(!matchesFilter(setCookie, 'notes'));
  assert.ok(matchesFilter({ k: 'note', t: 1, url: '', kind: 'cookie-write', data: {} }, 'cookies'));
  assert.equal(entryKey(setCookie), 'dy:r-choose');
  assert.ok(matchesFilter(setCookie, 'events'), 'API calls are events');
  assert.ok(matchesFilter(dy('event', 'https://async-px.dynamicyield.com/dpx'), 'events'));
  assert.ok(!matchesFilter(dy('engagement', 'https://async-px.dynamicyield.com/var'), 'events'), 'impression reports are not');
  assert.ok(!matchesFilter(dy('batch', 'https://async-px.dynamicyield.com/batch'), 'events'));
  assert.ok(matchesFilter({ k: 'note', t: 1, url: '', kind: 'user-click', data: {} }, 'events'));
  assert.ok(!matchesFilter({ k: 'note', t: 1, url: '', kind: 'cookie-write', data: {} }, 'events'));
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

test('finds the last click and what DY sent after a scripted one', () => {
  const click = (t: number, text: string): LogEntry => ({ k: 'note', t, url: '', kind: 'user-click', data: { selector: `#b${t}`, tag: 'button', text } });
  const log: LogEntry[] = [
    click(100, 'Size M'),
    click(200, 'Add to basket'),
    { ...dy('event', 'https://async-px.dynamicyield.com/dpx'), t: 250 },
    { k: 'note', t: 300, url: '', kind: 'load', data: {} },
  ];
  assert.equal(lastUserClick(log)?.data.text, 'Add to basket');
  assert.equal(lastUserClick([]), null);
  const later: LogEntry[] = [
    { ...dy('recommend', 'https://rcom.dynamicyield.com/v3/recommend/8765432'), t: 1100 },
    { ...dy('event', 'https://async-px.dynamicyield.com/dpx'), id: 'a', t: 1300 },
    { ...dy('engagement', 'https://async-px.dynamicyield.com/var'), t: 1400 },
    { ...dy('event', 'https://async-px.dynamicyield.com/dpx'), id: 'b', t: 7000 },
  ];
  assert.deepEqual(eventsAfter(later, 1000).map((e) => (e.k === 'dy' ? e.id : '')), ['a']);
});

test('a uia page view leads with ctx and a dpx event with props, decoded', () => {
  const uia = dy('pageview', 'https://async-px-eu.dynamicyield.com/uia?cnst=1', { body: json({ ctx: { data: ['123'], type: 'PRODUCT' }, url: 'https://www.example.com/p/123' }) });
  assert.deepEqual(keyField(uia), { label: 'ctx', value: { type: 'PRODUCT', data: ['123'] } });
  assert.equal(oneLine(keyField(uia)!.value), '{ type: "PRODUCT", data: ["123"] }');

  const dpx = dy('event', 'https://async-px-eu.dynamicyield.com/dpx', { type: 'ping', body: json({ name: 'Add to Cart', props: '{"dyType":"add-to-cart-v1","value":4.5,"productId":"123"}' }) });
  assert.deepEqual(keyField(dpx), { label: 'props', value: { dyType: 'add-to-cart-v1', value: 4.5, productId: '123' } });
  assert.equal(oneLine({ a: 'x'.repeat(200) }, 20), '{ a: "xxxxxxxxxxxxx…');
  assert.equal(keyField(dy('script-static', 'https://cdn-eu.dynamicyield.com/api/9876543/api_static.js')), null);
});

test('a page load the watcher missed gets a notice, not the whole panel swapped for Reload', async () => {
  const { missedLoad } = await import('../src/panel/view.ts');
  const start: LogEntry = { k: 'note', t: 1050, url: '', kind: 'start', data: {} };
  const pageAt = (t: number, url = 'https://www.example.com/'): PageGroup => ({ page: { k: 'page', t, url, sentDyCookies: [] }, entries: [] });
  const watched = { ...pageAt(1000), entries: [start] };
  // Watched before, then a page that never started: still watching, with a notice after 4 s.
  assert.equal(panelState('www.example.com', true, [watched, pageAt(5000, 'https://www.example.com/checkout/')], 20_000), 'watching');
  assert.equal(missedLoad([watched, pageAt(5000)], 6000)?.starting, true);
  assert.equal(missedLoad([watched, pageAt(5000)], 9500)?.starting, false);
  assert.equal(missedLoad([watched], 9500), null);
  // Never watched on this site: Reload, as before.
  assert.equal(panelState('www.example.com', true, [pageAt(5000)], 20_000), 'reload');
  assert.equal(missedLoad([pageAt(5000)], 20_000), null);
  // Watched on another site only: Reload.
  assert.equal(panelState('shop.example.org', true, [watched, pageAt(5000, 'https://shop.example.org/')], 20_000), 'reload');
});
