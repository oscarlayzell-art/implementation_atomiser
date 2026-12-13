import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activeConsentOf,
  adminUrl,
  classifyDyUrl,
  isDyHost,
  isDyName,
  regionOfSection,
  sectionIdFromScriptUrl,
  tagOf,
} from '../src/shared/dy.ts';

test('classifies each kind of DY request', () => {
  const cases: Array<[string, string, string]> = [
    ['https://cdn-eu.dynamicyield.com/api/9876543/api_dynamic.js', 'script-dynamic', 'EU'],
    ['https://cdn.dynamicyield.com/api/8765432/api_static.js', 'script-static', 'US'],
    ['https://cdn.dynamicyield.com/scripts/1.0/dy-coll-min.js', 'cdn', 'US'],
    ['https://st-eu.dynamicyield.com/st?sec=9876543', 'script-data', 'EU'],
    ['https://async-px-eu.dynamicyield.com/uia?cnst=1', 'pageview', 'EU'],
    ['https://async-px.dynamicyield.com/dpx?cnst=1', 'event', 'US'],
    ['https://async-px.dynamicyield.com/var?x=1', 'engagement', 'US'],
    ['https://async-px.dynamicyield.com/imp', 'monitored', 'US'],
    ['https://async-px.dynamicyield.com/rimp', 'monitored', 'US'],
    ['https://async-px.dynamicyield.com/ac', 'monitored', 'US'],
    ['https://async-px-eu.dynamicyield.com/batch?cnst=1', 'batch', 'EU'],
    ['https://async-px.dynamicyield.com/something', 'px-other', 'US'],
    ['https://rcom-eu.dynamicyield.com/v3/recommend/9876543', 'recommend', 'EU'],
    ['https://rcom.dynamicyield.com/recommend/8765432', 'recommend', 'US'],
    ['https://direct.dy-api.com/v2/serve/user/choose', 'choose', 'US'],
    ['https://direct.dy-api.eu/v2/serve/user/choose', 'choose', 'EU'],
    ['https://direct-collect.dy-api.com/v2/collect/user/engagement', 'engagement-api', 'US'],
    ['https://direct-collect.dy-api.eu/v2/collect/user/event', 'collect-api', 'EU'],
    ['https://new-thing.dynamicyield.com/x', 'dy-other', 'US'],
  ];
  for (const [url, kind, region] of cases) {
    const info = classifyDyUrl(url);
    assert.ok(info, url);
    assert.equal(info.kind, kind, url);
    assert.equal(info.region, region, url);
  }
});

test('ignores the admin site, other sites and bad URLs', () => {
  assert.equal(classifyDyUrl('https://adm.dynamicyield.com/bridge#/sites/1/features'), null);
  assert.equal(classifyDyUrl('https://www.example.com/dynamicyield.com/uia'), null);
  assert.equal(classifyDyUrl('not a url'), null);
  assert.equal(isDyHost('adm.dynamicyield.eu'), false);
  assert.equal(isDyHost('evil-dynamicyield.com'), false);
  assert.equal(isDyHost('cdn.dynamicyield.com'), true);
});

test('reads the section ID and its region', () => {
  assert.equal(sectionIdFromScriptUrl('https://cdn-eu.dynamicyield.com/api/9876543/api_dynamic.js'), '9876543');
  assert.equal(sectionIdFromScriptUrl('https://cdn.dynamicyield.com/api/8765432/api_static.js?v=2'), '8765432');
  assert.equal(sectionIdFromScriptUrl('https://cdn.dynamicyield.com/scripts/x.js'), null);
  assert.equal(regionOfSection('9876543'), 'EU');
  assert.equal(regionOfSection('8765432'), 'US');
  assert.equal(regionOfSection('1234567'), null);
  assert.equal(adminUrl('9876543'), 'https://adm.dynamicyield.eu/bridge#/sites/9876543/features');
  assert.equal(adminUrl('8765432'), 'https://adm.dynamicyield.com/bridge#/sites/8765432/features');
});

test('knows DY cookie names and log tags', () => {
  for (const name of ['_dyid', '_dyid_server', '_dyjsession', '_dycst', 'dy_fs_page', ' _dyfs']) assert.ok(isDyName(name), name);
  for (const name of ['_ga', 'session', 'body']) assert.ok(!isDyName(name), name);
  assert.equal(tagOf('event'), 'dpx');
  assert.equal(tagOf('pageview'), 'uia');
  assert.equal(tagOf('engagement-api'), 'engagement');
  assert.equal(tagOf('dy-other'), 'dy');
});

test('Active Cookie Consent from DYO.sectionFeatures: DY gives { enabled }, a bare boolean is read too', () => {
  assert.equal(activeConsentOf({ enabled: true }), true);
  assert.equal(activeConsentOf({ enabled: false }), false);
  assert.equal(activeConsentOf(true), true);
  assert.equal(activeConsentOf(false), false);
  assert.equal(activeConsentOf('true'), true);
  // Not there, or a shape it can't read: unknown, never No.
  assert.equal(activeConsentOf(undefined), null);
  assert.equal(activeConsentOf({}), null);
  assert.equal(activeConsentOf({ enabled: 1 }), null);
});
