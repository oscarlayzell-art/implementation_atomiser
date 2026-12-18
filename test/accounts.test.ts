import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  accountOfHost,
  accountOfSite,
  addAccount,
  addCandidates,
  addUrl,
  agoText,
  brandOf,
  buildAccounts,
  colleaguesOf,
  countsOf,
  filterAccounts,
  guessLabel,
  hostsFromLog,
  matchAccount,
  mergeAccounts,
  moveOut,
  noteHost,
  readSection,
  readUrl,
  setMeta,
  setOwner,
  setTypedSection,
  sitesOf,
  sortAccounts,
  sortColleagues,
  totalsOf,
  typedSection,
  type AccountsInput,
  type HostsSeen,
} from '../src/checks/accounts.ts';
import type { QaRun, Triage } from '../src/checks/qa-runs.ts';
import type { SiteVisits } from '../src/shared/visits.ts';
import { page, req, T0 } from './fixtures.ts';

const DAY = 86_400_000;
const NOW = T0 + 40 * DAY;

function run(site: string, host: string, section: string | null, until: number, fixes: string[], extra: Partial<QaRun> = {}): QaRun {
  return {
    id: `${site}-${until - 1000}`,
    site,
    since: until - 1000,
    until,
    endedBy: 'button',
    skipped: [],
    version: '0.7.22',
    loads: 5,
    done: 6,
    total: 8,
    steps: [],
    fixes: { host, sectionId: section, fixes: fixes.map((id) => ({ id, checks: [] })) } as unknown as QaRun['fixes'],
    coverage: {},
    firstSeen: {},
    ...extra,
  };
}

function input(o: Partial<AccountsInput>): AccountsInput {
  return { hosts: {}, runs: {}, triage: {}, visits: {}, store: {}, now: NOW, ...o };
}

let hosts: HostsSeen = {};
hosts = noteHost(hosts, 'www.shop.com', '9876543', T0 + 30 * DAY);
hosts = noteHost(hosts, 'www.shop.ie', '9876543', T0 + 31 * DAY);
hosts = noteHost(hosts, 'www.shop.de', '9876544', T0 + 32 * DAY);
hosts = noteHost(hosts, 'staging.shop.com', '9876545', T0 + 20 * DAY);
hosts = noteHost(hosts, 'www.other.co.uk', '8123456', T0 + 10 * DAY);

test('a host keeps its section when a later page shows none, and the oldest go past the cap', () => {
  let h = noteHost({}, 'WWW.Shop.com', '9876543', T0);
  h = noteHost(h, 'www.shop.com', null, T0 + 5);
  assert.deepEqual(h['www.shop.com'], { site: 'shop.com', section: '9876543', first: T0, last: T0 + 5 });
  h = noteHost(h, 'a.shop.com', null, T0 + 10, 2);
  h = noteHost(h, 'b.shop.com', null, T0 + 20, 2);
  assert.deepEqual(Object.keys(h).sort(), ['a.shop.com', 'b.shop.com']);
});

test('sites are grouped into accounts by section ID', () => {
  const list = buildAccounts(input({ hosts }));
  const bySection = list.map((a) => [a.id, a.sections.map((s) => s.id), a.sections.flatMap((s) => s.hosts.map((h) => h.host))]);
  assert.deepEqual(bySection.sort(), [
    ['sec:8123456', ['8123456'], ['www.other.co.uk']],
    ['sec:9876543', ['9876543'], ['www.shop.ie', 'www.shop.com']],
    ['sec:9876544', ['9876544'], ['www.shop.de']],
    ['sec:9876545', ['9876545'], ['staging.shop.com']],
  ]);
  const staging = list.find((a) => a.id === 'sec:9876545')!;
  assert.equal(staging.sections[0].label, 'Staging');
  assert.equal(list.find((a) => a.id === 'sec:8123456')!.sections[0].region, 'US');
});

test('counts: open fixes of each section’s latest run, no priority counted apart, done and left out not counted', () => {
  const triage: Triage = { a: { priority: 'high' }, b: { priority: 'medium' }, c: {}, d: { done: { t: 1, by: 'manual' } }, e: { excluded: true }, f: { priority: 'low' } };
  assert.deepEqual(countsOf(run('shop.com', 'www.shop.com', '9876543', T0, ['a', 'b', 'c', 'd', 'e', 'f']), triage), { high: 1, medium: 1, unset: 1, low: 1 });
  const runs = {
    'shop.com': [run('shop.com', 'www.shop.com', '9876543', T0 + 30 * DAY, ['a', 'c']), run('shop.com', 'www.shop.com', '9876543', T0 + 20 * DAY, ['a', 'b', 'c'])],
    'shop.de': [run('shop.de', 'www.shop.de', '9876544', T0 + 32 * DAY, ['b', 'c'])],
  };
  // The German store's section merged into the shop's account.
  const store = mergeAccounts({}, buildAccounts(input({ hosts })).find((a) => a.id === 'sec:9876544')!, 'sec:9876543', NOW);
  const list = buildAccounts(input({ hosts, runs, triage: { 'shop.com': triage, 'shop.de': triage }, store }));
  const shop = list.find((a) => a.id === 'sec:9876543')!;
  assert.deepEqual(shop.sections.map((s) => s.id), ['9876544', '9876543']);
  assert.deepEqual(shop.counts, { high: 1, medium: 1, unset: 2, low: 0 });
  assert.equal(shop.validated, T0 + 32 * DAY);
  assert.equal(shop.runs.length, 3);
  assert.equal(shop.openUrl, 'https://www.shop.de/');
  assert.equal(list.some((a) => a.id === 'sec:9876544'), false);
});

test('order: pinned, then High, then Medium (no priority counts as Medium), then the longest since validated', () => {
  const triage: Record<string, Triage> = { 'a.com': { x: { priority: 'high' } }, 'b.com': {}, 'c.com': { x: { priority: 'low' } }, 'd.com': { x: { priority: 'medium' } } };
  const h: HostsSeen = {
    'www.a.com': { site: 'a.com', section: '91', first: 0, last: T0 },
    'www.b.com': { site: 'b.com', section: '92', first: 0, last: T0 },
    'www.c.com': { site: 'c.com', section: '93', first: 0, last: T0 },
    'www.d.com': { site: 'd.com', section: '94', first: 0, last: T0 },
    'www.e.com': { site: 'e.com', section: '95', first: 0, last: T0 + 39 * DAY },
  };
  const runs = {
    'a.com': [run('a.com', 'www.a.com', '91', T0 + 10 * DAY, ['x'])],
    'b.com': [run('b.com', 'www.b.com', '92', T0 + 5 * DAY, ['x'])],
    'c.com': [run('c.com', 'www.c.com', '93', T0 + 1 * DAY, ['x'])],
    'd.com': [run('d.com', 'www.d.com', '94', T0 + 9 * DAY, ['x'])],
  };
  const store = setMeta({}, 'sec:93', { pinned: true }, NOW);
  const list = buildAccounts(input({ hosts: h, runs, triage, store }));
  assert.deepEqual(sortAccounts(list, 'priority').map((a) => a.name), ['c.com', 'a.com', 'b.com', 'd.com', 'e.com']);
  assert.deepEqual(sortAccounts(list, 'validated').map((a) => a.name), ['c.com', 'b.com', 'd.com', 'a.com', 'e.com']);
  const t = totalsOf(list);
  assert.deepEqual(t, { high: 1, highAccounts: 1, medium: 2, mediumAccounts: 2, noRun: 1 });
  assert.deepEqual(filterAccounts(list, 'medium').map((a) => a.name).sort(), ['b.com', 'd.com']);
  assert.deepEqual(filterAccounts(list, 'no-run').map((a) => a.name), ['e.com']);
  // Over 30 days since its run: Due.
  assert.equal(list.find((a) => a.name === 'c.com')!.due, true);
  assert.equal(list.find((a) => a.name === 'a.com')!.due, false);
});

test('a visit counts as looked at, not validated; a hidden account comes back once its site is checked again', () => {
  const visits: Record<string, SiteVisits> = { 'shop.com': { site: 'shop.com', visits: [{ id: 'v', site: 'shop.com', tabId: 1, incognito: false, since: T0, until: T0 + 35 * DAY, pages: 1, dyRequests: 1, entries: 1, version: '0.7.22', start: 'r' }] } };
  let store = setMeta({}, 'sec:9876543', { hiddenAt: T0 + 33 * DAY }, NOW);
  let shop = buildAccounts(input({ hosts, visits, store })).find((a) => a.id === 'sec:9876543')!;
  assert.equal(shop.validated, null);
  assert.equal(shop.lastLooked, T0 + 35 * DAY);
  assert.equal(shop.hidden, false);
  store = setMeta(store, 'sec:9876543', { hiddenAt: T0 + 36 * DAY }, NOW);
  shop = buildAccounts(input({ hosts, visits, store })).find((a) => a.id === 'sec:9876543')!;
  assert.equal(shop.hidden, true);
});

test('a site with no section seen is its own account, and joins its section’s account once one shows', () => {
  const runs = { 'api-only.com': [run('api-only.com', 'www.api-only.com', null, T0, ['x'])] };
  let list = buildAccounts(input({ runs }));
  assert.deepEqual(list.map((a) => [a.id, a.name, a.sections[0].id]), [['site:api-only.com', 'api-only.com', null]]);
  const h = noteHost({}, 'shop.api-only.com', '9000001', T0 + 1);
  list = buildAccounts(input({ runs, hosts: noteHost(h, 'www.api-only.com', null, T0 + 2) }));
  // Its pages with no script seen go with the site's section.
  assert.deepEqual(list.map((a) => [a.id, a.sections.map((s) => [s.id, s.hosts.map((x) => x.host), s.latest?.site])]), [
    ['sec:9000001', [['9000001', ['www.api-only.com', 'shop.api-only.com'], 'api-only.com']]],
  ]);
});

test('an account added by hand shows before it’s checked, and takes the section its URL shows later', () => {
  const added = addAccount({}, { name: 'New customer', url: 'https://www.new-customer.com/', section: null }, NOW);
  let list = buildAccounts(input({ store: added.store }));
  assert.deepEqual(list.map((a) => [a.id, a.name, a.counts, a.openUrl]), [[added.id, 'New customer', null, 'https://www.new-customer.com/']]);
  const h = noteHost({}, 'www.new-customer.com', '9111111', NOW);
  list = buildAccounts(input({ store: added.store, hosts: h }));
  assert.equal(list.length, 1);
  assert.equal(list[0].id, added.id);
  assert.deepEqual(list[0].sections.map((s) => [s.id, s.unconfirmed]), [['9111111', false]]);
  // A staging URL added with its section, not visited yet.
  const store = addUrl(added.store, added.id, { url: 'https://staging.new-customer.com/', section: '9111112' }, NOW);
  list = buildAccounts(input({ store, hosts: h }));
  assert.deepEqual(list[0].sections.map((s) => [s.id, s.label, s.unconfirmed]).sort(), [['9111111', 'Production', false], ['9111112', 'Staging', true]]);
});

test('reading what the TAM types, labels, and how long ago', () => {
  assert.deepEqual(readUrl(' shop.com/en '), { url: 'https://shop.com/en', host: 'shop.com' });
  assert.deepEqual(readUrl('http://Shop.com'), { url: 'http://Shop.com', host: 'shop.com' });
  assert.equal(readUrl('not a url'), null);
  assert.equal(readSection(' 9876543 '), '9876543');
  assert.equal(readSection('98a'), null);
  assert.equal(guessLabel(['uat.shop.com', 'stage-2.shop.com']), 'Staging');
  assert.equal(guessLabel(['www.shop.com', 'uat.shop.com']), 'Production');
  assert.equal(guessLabel(['www.latest.com']), 'Production');
  assert.equal(guessLabel(['www.shop.test', 'dev.shop.dev']), 'Production');
  assert.equal(guessLabel(['shop-staging.example.com']), 'Staging');
  const noon = new Date(2026, 11, 14, 12).getTime();
  assert.equal(agoText(noon - 3600_000, noon), 'today');
  assert.equal(agoText(noon - DAY, noon), 'yesterday');
  assert.equal(agoText(noon - 3 * DAY, noon), '3 days ago');
  assert.equal(agoText(noon - 21 * DAY, noon), '3 weeks ago');
});

test('a saved log gives the hosts DY’s script ran on, for sites saved before accounts', () => {
  const log = [page(T0, 'https://www.shop.com/'), req(T0 + 10, 'https://cdn-eu.dynamicyield.com/api/9876543/api_dynamic.js'), page(T0 + 100, 'https://checkout.shop.com/')];
  assert.deepEqual(hostsFromLog(log), [
    { host: 'www.shop.com', section: '9876543', t: T0 + 10 },
    { host: 'checkout.shop.com', section: null, t: T0 + 100 },
  ]);
});

// ---- Whose it is (0.7.26) ---------------------------------------------------------------------

const ASK = T0 + 25 * DAY;

test('an account first seen since asking began is new until answered; older ones and ones added by hand are not', () => {
  const store0 = addAccount({}, { name: 'Typed in', url: 'https://www.typed.com/', section: null }, NOW).store;
  const list = buildAccounts(input({ hosts, store: store0, askFrom: ASK }));
  const isNew = (id: string) => list.find((a) => a.id === id)!.isNew;
  assert.equal(isNew('sec:9876543'), true); // first seen day 30
  assert.equal(isNew('sec:8123456'), false); // day 10, before asking began
  assert.equal(isNew('sec:9876545'), false); // day 20
  assert.equal(list.find((a) => a.name === 'Typed in')!.isNew, false);
  // No askFrom (not yet set): nothing is new.
  assert.equal(buildAccounts(input({ hosts })).some((a) => a.isNew), false);
  // Answered: not new; a colleague's carries the name and is never Due.
  let store = setOwner({}, 'sec:9876543', 'colleague', ' Priya ', NOW);
  const runs = { 'shop.com': [run('shop.com', 'www.shop.com', '9876543', T0, ['x'])] };
  let shop = buildAccounts(input({ hosts, runs, store, askFrom: ASK })).find((a) => a.id === 'sec:9876543')!;
  assert.deepEqual([shop.isNew, shop.owner, shop.colleague, shop.due], [false, 'colleague', 'Priya', false]);
  store = setOwner(store, 'sec:9876543', 'mine', 'Priya', NOW);
  shop = buildAccounts(input({ hosts, runs, store, askFrom: ASK })).find((a) => a.id === 'sec:9876543')!;
  assert.deepEqual([shop.owner, shop.colleague, shop.due], ['mine', null, true]);
});

test('a new site whose name matches an account is offered that account; Part of… joins it and Move out undoes it', () => {
  let h = noteHost({}, 'www.peak.com', '7000001', T0);
  h = noteHost(h, 'www.peak.fr', '7000002', T0 + 30 * DAY);
  h = noteHost(h, 'www.other.com', '7000003', T0 + 31 * DAY);
  let list = buildAccounts(input({ hosts: h, askFrom: ASK }));
  const fr = list.find((a) => a.id === 'sec:7000002')!;
  assert.equal(brandOf('www.peak.co.uk'), 'peak');
  assert.equal(fr.isNew, true);
  assert.equal(matchAccount(fr, list)?.id, 'sec:7000001');
  assert.equal(matchAccount(list.find((a) => a.id === 'sec:7000003')!, list), null);
  // A name typed by the TAM counts too.
  const named = setMeta({}, 'sec:7000003', { name: 'Peak' }, NOW);
  assert.ok(matchAccount(fr, buildAccounts(input({ hosts: h, askFrom: ASK, store: named }))));
  // Add a site: the matching account comes first.
  const peak = list.find((a) => a.id === 'sec:7000001')!;
  assert.deepEqual(addCandidates(peak, list, '').map((x) => [x.a.id, x.suggested]), [['sec:7000002', true], ['sec:7000003', false]]);
  assert.deepEqual(addCandidates(peak, list, 'other').map((x) => x.a.id), ['sec:7000003']);
  // Joined: one account, two sections, the joined one movable.
  let store = setOwner({}, 'sec:7000001', 'mine', null, NOW);
  store = mergeAccounts(store, fr, 'sec:7000001', NOW);
  list = buildAccounts(input({ hosts: h, askFrom: ASK, store }));
  const joined = list.find((a) => a.id === 'sec:7000001')!;
  assert.deepEqual(joined.sections.map((s) => [s.id, s.movable]).sort(), [['7000001', false], ['7000002', true]]);
  assert.equal(accountOfHost(list, 'WWW.PEAK.FR')?.id, 'sec:7000001');
  assert.equal(list.some((a) => a.isNew && a.id === 'sec:7000002'), false);
  // Moved out: its own account again, kept as the TAM's, not asked about again.
  store = moveOut(store, joined, '7000002', h, NOW);
  list = buildAccounts(input({ hosts: h, askFrom: ASK, store }));
  const back = list.find((a) => a.id === 'sec:7000002')!;
  assert.deepEqual([back.owner, back.isNew, back.sections.length], ['mine', false, 1]);
  assert.deepEqual(list.find((a) => a.id === 'sec:7000001')!.sections.map((s) => s.id), ['7000001']);
});

test('accounts checked for colleagues: by colleague, newest first', () => {
  const h: HostsSeen = {
    'www.a.com': { site: 'a.com', section: '81', first: T0, last: T0 + 1 * DAY },
    'www.b.com': { site: 'b.com', section: '82', first: T0, last: T0 + 3 * DAY },
    'www.c.com': { site: 'c.com', section: '83', first: T0, last: T0 + 2 * DAY },
  };
  let store = setOwner({}, 'sec:81', 'colleague', 'Priya', NOW);
  store = setOwner(store, 'sec:82', 'colleague', 'Priya', NOW);
  store = setOwner(store, 'sec:83', 'colleague', '', NOW);
  const list = buildAccounts(input({ hosts: h, store }));
  assert.deepEqual(colleaguesOf(list), [{ name: 'Priya', n: 2 }, { name: null, n: 1 }]);
  assert.deepEqual(sortColleagues(list).map((a) => a.name), ['b.com', 'c.com', 'a.com']);
  assert.equal(totalsOf(list.filter((a) => a.owner === 'mine')).noRun, 0);
});

test('Home finds the account a site is in, and how many sites it holds', () => {
  const accounts = buildAccounts(input({ hosts }));
  // www.shop.com and www.shop.ie share section 9876543; staging.shop.com has a section of its own,
  // so the page's section, else its host, says which of the site's accounts it is.
  assert.equal(accountOfSite(accounts, 'shop.com', { section: '9876543', host: 'www.shop.com' })!.id, 'sec:9876543');
  assert.equal(accountOfSite(accounts, 'shop.com', { section: '9876545', host: 'staging.shop.com' })!.id, 'sec:9876545');
  assert.equal(accountOfSite(accounts, 'shop.com', { section: null, host: 'STAGING.shop.com' })!.id, 'sec:9876545');
  assert.match(accountOfSite(accounts, 'shop.com')!.id, /^sec:987654[35]$/);
  assert.equal(accountOfSite(accounts, 'shop.ie')!.id, 'sec:9876543');
  assert.equal(sitesOf(accountOfSite(accounts, 'shop.ie')!), 2);
  assert.equal(accountOfSite(accounts, 'other.co.uk')!.id, 'sec:8123456');
  assert.equal(sitesOf(accountOfSite(accounts, 'other.co.uk')!), 1);
  assert.equal(accountOfSite(accounts, 'nowhere.example'), null);
});

test('a section typed on Home for a Pure API site is kept on its account, and a later one replaces it', () => {
  // A site whose pages never name a section: its own account.
  const api = noteHost({}, 'app.pure.example', null, T0 + 5 * DAY);
  const before = accountOfSite(buildAccounts(input({ hosts: api })), 'pure.example')!;
  assert.equal(before.id, 'site:pure.example');
  assert.equal(typedSection(before), null);
  assert.equal(typedSection(null), null);

  let store = setTypedSection({}, before, 'pure.example', '9111111', NOW);
  const typed = accountOfSite(buildAccounts(input({ hosts: api, store })), 'pure.example')!;
  assert.equal(typed.id, 'site:pure.example');
  assert.equal(typedSection(typed), '9111111');

  store = setTypedSection(store, typed, 'pure.example', '9222222', NOW + 1);
  const changed = accountOfSite(buildAccounts(input({ hosts: api, store })), 'pure.example')!;
  assert.equal(typedSection(changed), '9222222');
  assert.deepEqual(store['site:pure.example'].sections, ['9222222']);

  // With no account built yet, it is saved for the site's own.
  assert.deepEqual(setTypedSection({}, null, 'new.example', '8333333', NOW)['site:new.example'].sections, ['8333333']);
  // Once a page shows the account's section, that one is used and the typed one isn't read.
  assert.equal(typedSection(accountOfSite(buildAccounts(input({ hosts })), 'shop.com')), null);
});
