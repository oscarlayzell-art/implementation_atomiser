import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hostOf, hostOnSite, patternSite, siteOf, sitePatterns } from '../src/shared/site.ts';

test('finds the site a host belongs to', () => {
  assert.equal(siteOf('www.example.com'), 'example.com');
  assert.equal(siteOf('checkout.shop.example.co.uk'), 'example.co.uk');
  assert.equal(siteOf('example.com.au'), 'example.com.au');
  assert.equal(siteOf('WWW.Example.COM.'), 'example.com');
  assert.equal(siteOf('brand-a.myshopify.com'), 'brand-a.myshopify.com');
  assert.equal(siteOf('dev01-eu.demandware.net'), 'dev01-eu.demandware.net');
  assert.equal(siteOf('store.my.site.com'), 'store.my.site.com');
  assert.equal(siteOf('localhost'), 'localhost');
  assert.equal(siteOf('192.168.1.20'), '192.168.1.20');
});

test('asks for the whole site, over https and http', () => {
  assert.deepEqual(sitePatterns('www.example.com'), ['https://*.example.com/*', 'http://*.example.com/*']);
  assert.deepEqual(sitePatterns('localhost'), ['https://localhost/*', 'http://localhost/*']);
  assert.equal(patternSite('https://*.example.com/*'), 'example.com');
  assert.equal(patternSite('http://shop.example.com/*'), 'shop.example.com');
  assert.equal(patternSite('https://*/*'), null);
  assert.equal(patternSite('<all_urls>'), null);
});

test('matches hosts to sites', () => {
  assert.ok(hostOnSite('example.com', 'example.com'));
  assert.ok(hostOnSite('www.example.com', 'example.com'));
  assert.ok(!hostOnSite('badexample.com', 'example.com'));
  assert.equal(hostOf('https://www.example.com/p?q=1'), 'www.example.com');
  assert.equal(hostOf('chrome://extensions'), null);
  assert.equal(hostOf('nope'), null);
});
