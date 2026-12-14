import assert from 'node:assert/strict';
import { test } from 'node:test';
import { qaReport } from '../src/checks/qa.ts';
import { validationTicket, validationTicketHtml, validationTicketText, type ValidationTicket } from '../src/checks/validation-ticket.ts';
import type { LogEntry } from '../src/shared/log.ts';
import { answer, choose, decision, note, SECTION, SITE, T0 } from './fixtures.ts';
import { ADD, journey, LINE, MINUTE, shopLoad, SYNC } from './journey.ts';

const GTM = 'https://www.googletagmanager.com/gtm.js?id=GTM-TEST1:1:2000';
const O = { version: '0.7.6' };
const ticket = (log: LogEntry[]) => validationTicket(log, { ...O, qa: qaReport(log, T0 - 1, []) });
const field = (t: ValidationTicket, name: string) => {
  const f = t.fields.find((x) => x.name === name);
  assert.ok(f, `no field ${name}`);
  return f;
};

const cart = [LINE('100245')];
const product = (at: number, o: Parameters<typeof shopLoad>[4] = {}) =>
  shopLoad(at, '/p/100245', { type: 'PRODUCT', data: ['100245'], lng: 'en_GB' }, [SYNC([]), [1500, 'Add to Cart', ADD('100245', cart)]], o);
/** What the watcher reads off DY's objects once its scripts have run. */
const objects = (at: number, x: Record<string, unknown>, path = '/') => note(T0 + at + 700, 'objects', { hasDY: true, hasDYO: true, dyKeys: [], globals: [], ...x }, `${SITE}${path}`);
/** The page's own facts at DOMContentLoaded, with the languages it links to. */
const facts = (at: number, page: Record<string, unknown>, path = '/') => note(T0 + at + 310, 'dom-ready', { head: { count: 30, dy: [], links: [] }, page: { breadcrumb: [], ...page } }, `${SITE}${path}`);

test('a ticket lists the TAM’s fields in their order, with every one the run can’t know marked for the account manager', () => {
  const log = [...shopLoad(0, '/', { type: 'HOMEPAGE', data: [''], lng: 'en_GB' }, [SYNC([])]), ...product(MINUTE)];
  const t = ticket(log);
  assert.deepEqual(t.fields.map((f) => f.name), [
    'Type of Validation', 'Full Account Name', 'Billing Info', 'Section Number', 'Site URL', 'Locale', 'Location', 'Username/Password', 'Environment',
    'Script Implementation', 'Additional Events', 'SPA', 'Known Product Feed Issues', 'Active Cookie Consent', 'ITP Solution', 'Multi-language',
    'Purchase Credentials', 'Other Notes',
  ]);
  for (const name of ['Full Account Name', 'Billing Info', 'Known Product Feed Issues', 'Purchase Credentials', 'Username/Password']) assert.equal(field(t, name).source, 'you', name);
  // A saved run keeps the ticket: never the test login, which goes in only as it's copied.
  assert.equal(field(t, 'Username/Password').value, 'If the site requires a login');
  assert.equal(t.host, 'www.example.com');

  assert.deepEqual(field(t, 'Type of Validation'), { name: 'Type of Validation', value: 'Client-side (DY’s script, no Experience API calls seen)', source: 'check' });
  assert.equal(field(t, 'Section Number').value, `${SECTION} + https://adm.dynamicyield.eu/bridge#/sites/${SECTION}/features`);
  assert.equal(field(t, 'Site URL').value, 'https://www.example.com/');
  assert.match(field(t, 'Locale').value, /^en_GB \(the page context’s lng/);
  assert.deepEqual(field(t, 'Environment'), { name: 'Environment', value: 'Production (from the host name)', source: 'check' });
  assert.equal(field(t, 'Script Implementation').value, 'Direct in head');
  assert.equal(field(t, 'Additional Events').value, 'Add to Cart (OK); Purchase (not seen in this run); Login (not seen in this run); Signup (not seen in this run); Sync Cart (OK)');
  assert.equal(field(t, 'SPA').source, 'you');
  assert.match(field(t, 'ITP Solution').value, /^Always tested\. Identity step: Seen pass\. In this run: _dyid_server set by the server/);
  assert.match(field(t, 'Active Cookie Consent').value, /^Yes or No: check DYO\.sectionFeatures\.ACTIVE_CONSENT/);

  // The TAM's format, for a Jira description: one "* Field: value" line per field, nothing else.
  const text = validationTicketText(t, { timeZone: 'Europe/London' });
  const lines = text.split('\n');
  assert.equal(lines.length, 18);
  assert.ok(lines.every((l) => l.startsWith('* ')));
  assert.equal(lines[0], '* Type of Validation: Client-side (DY’s script, no Experience API calls seen) [check]');
  assert.ok(lines.includes('* Full Account Name: [Add yourself]'));
  assert.ok(lines.includes('* Billing Info: [Add yourself] Core Implementation, Onboarding or Other'));
  assert.ok(lines.includes(`* Section Number: ${SECTION} + https://adm.dynamicyield.eu/bridge#/sites/${SECTION}/features`));
  assert.ok(lines.includes('* Username/Password: [Add yourself] If the site requires a login'));
  assert.match(lines.at(-1)!, /^\* Other Notes: Go-live QA with Implementation Atomiser 0\.7\.6 on 10 Dec 2026, 12:00 to 12:01: 5 seen pass, 5 not tested; not tested: Category \(not reached in this run\), Cart \(not reached in this run\), Confirmation \(not reached in this run\), Login or signup \(not reached in this run\) and Consent \(not reached in this run\)\. \[Add yourself\] anything else QA should know$/);
  // The saved test login, as the ticket is copied: only in this internal ticket.
  const withLogin = validationTicketText(t, { timeZone: 'Europe/London', login: { user: 'qa@example.com', password: 'p4ss' } });
  assert.ok(withLogin.split('\n').includes('* Username/Password: qa@example.com / p4ss'));
  // Rich text pastes into Jira Cloud as a list, escaped, with links.
  const html = validationTicketHtml(t, { timeZone: 'Europe/London', login: { user: 'a<b', password: 'x' } });
  assert.ok(html.startsWith('<ul><li>Type of Validation: ') && html.endsWith('</li></ul>'));
  assert.ok(html.includes('<li>Username/Password: a&lt;b / x</li>'));
  assert.ok(html.includes(`<a href="https://adm.dynamicyield.eu/bridge#/sites/${SECTION}/features">`));
});

test('what DY’s objects and the pages say: Active Cookie Consent, the visit’s country, the languages', () => {
  const log = [
    ...shopLoad(0, '/', { type: 'HOMEPAGE', data: [''], lng: 'en_GB' }, [SYNC([])]),
    objects(0, { activeConsent: true, geo: 'GB', userLang: 'en-GB' }),
    facts(0, { lang: 'en-GB', hreflang: ['en-GB', 'fr-FR', 'de-DE', 'x-default'] }),
  ];
  const t = ticket(log);
  assert.deepEqual(field(t, 'Active Cookie Consent'), { name: 'Active Cookie Consent', value: 'Yes (DYO.sectionFeatures.ACTIVE_CONSENT is enabled; the site sets DY.userActiveConsent)', source: 'run' });
  assert.deepEqual(field(t, 'Location'), { name: 'Location', value: 'GB (where DY placed this visit)', source: 'check' });
  assert.equal(field(t, 'Multi-language').value, 'Probably: the pages list en-GB, fr-FR and de-DE (hreflang), while the page context sent en_GB. List the languages QA should test');

  // Off is a fact too; one language in two markets isn't multi-language.
  const off = ticket([
    ...shopLoad(0, '/', { type: 'HOMEPAGE', data: [''], lng: 'en_GB' }, [SYNC([])]),
    objects(0, { activeConsent: false }),
    ...shopLoad(MINUTE, '/es/', { type: 'HOMEPAGE', data: [''], lng: 'en_ES' }, [SYNC([])]),
  ]);
  assert.match(field(off, 'Active Cookie Consent').value, /^No \(DYO\.sectionFeatures\.ACTIVE_CONSENT is not enabled/);
  assert.equal(field(off, 'Multi-language').value, 'No other language seen; one language in 2 locales: the page context sent en_GB and en_ES');
  const two = ticket([
    ...shopLoad(0, '/', { type: 'HOMEPAGE', data: [''], lng: 'en_GB' }, [SYNC([])]),
    ...shopLoad(MINUTE, '/fr/', { type: 'HOMEPAGE', data: [''], lng: 'fr_FR' }, [SYNC([])]),
  ]);
  assert.deepEqual(field(two, 'Multi-language'), { name: 'Multi-language', value: 'Yes: the page context sent en_GB and fr_FR', source: 'check' });
});

test('how DY was added: GTM with its container, or DY’s Shopify app', () => {
  const gtm = ticket(product(0, { tag: { async: true, insertedBy: [GTM] }, contextBy: GTM }));
  assert.deepEqual(field(gtm, 'Script Implementation'), { name: 'Script Implementation', value: 'GTM (GTM-TEST1)', source: 'run' });

  // The app's theme extension writes DY's cookies: its URL is in the stack.
  const app = 'https://cdn.shopify.com/extensions/0199aaaa-bbbb/dynamic-yield-3-0/assets/dy-scripts.min.js:1:2000';
  const shop = ticket([...product(0), note(T0 + 160, 'cookie-write', { raw: '_dy_csc_ses=t; path=/', by: [app] }, `${SITE}/p/100245`)]);
  assert.deepEqual(field(shop, 'Script Implementation'), { name: 'Script Implementation', value: 'Shopify Plugin (DY’s Shopify app runs on the pages)', source: 'run' });
  // Or only its settings are on the page.
  const settings = ticket([...product(0), objects(0, { globals: ['DYO', '_dy_minicart_enabled', '_dy_sku_attribute'] }, '/p/100245')]);
  assert.equal(field(settings, 'Script Implementation').source, 'check');
});

test('Hybrid once Choose calls go out; SPA once the page moves or its context changes without a load', () => {
  const log = [
    ...product(0),
    ...choose(T0 + 900, { answer: answer([decision('Hero banner', 'dec-1')]), url: `${SITE}/p/100245`, pageType: 'PRODUCT' }),
    note(T0 + 3000, 'url-change', { how: 'pushState', url: `${SITE}/p/100246` }, `${SITE}/p/100245`),
  ];
  const t = ticket(log);
  assert.match(field(t, 'Type of Validation').value, /^Hybrid \(DY’s script, plus Choose calls from the browser\)$/);
  assert.deepEqual(field(t, 'SPA'), { name: 'SPA', value: 'Yes: 1 move to a new page without a page load (/p/100245 → /p/100246)', source: 'check' });

  // A minicart or a SKU change: the page sets a new context after its load event.
  const sku = ticket([...product(0), note(T0 + 4000, 'context', { value: { type: 'PRODUCT', data: ['100246'], lng: 'en_GB' }, by: [`${SITE}/p/100245:40:2`], script: { src: null, inHead: false } }, `${SITE}/p/100245`)]);
  assert.equal(field(sku, 'SPA').value, 'Yes: the page context changed in the page 1 time (on /p/100245)');
});

test('a test host reads as staging; what differs on an event is named; the notes carry the QA result', () => {
  const log = product(0).map((e) => JSON.parse(JSON.stringify(e).replaceAll('www.example.com', 'uat.example.com')) as LogEntry);
  assert.equal(field(ticket(log), 'Environment').value, 'Staging or UAT (the host name has “uat”)');

  const bad = ticket(shopLoad(0, '/p/100245', { type: 'PRODUCT', data: ['100245'] }, [[1500, 'Add to Cart', { ...ADD('100245', cart), value: '25' }]]));
  assert.match(field(bad, 'Additional Events').value, /^Add to Cart \(differs: value\)/);
  assert.match(field(bad, 'Other Notes').value, /^\d+ seen pass, 1 differs, \d+ not tested; needs work: Product \(differs\); not tested: /);
});

test('the ticket never disagrees with the steps: ITP, the events and the notes carry each step’s status, and the notes list the fixes', () => {
  // _dyid_server is set by the server, but on the first page only: the Identity step differs.
  const log = journey().filter((e) => !((e.k === 'site-set-cookie' || (e.k === 'cookie-change' && e.cookie.name === '_dyid_server')) && e.t > T0 + MINUTE));
  const qa = qaReport(log, T0 - 1);
  const t = validationTicket(log, { ...O, qa });
  assert.match(field(t, 'ITP Solution').value, /^Always tested\. Identity step: Differs\. In this run: _dyid_server set by the server; it differs on: Set on every load \(1 of 6 loads\./);
  assert.equal(field(t, 'Other Notes').value, '8 seen pass, 1 differs, 1 not tested; needs work: Identity (differs); not tested: Consent (not reached in this run)');
  // The fixes join as the ticket is copied, so a saved run's ticket follows the priorities set since.
  const text = validationTicketText(t, { timeZone: 'Europe/London', fixes: [{ title: 'Set `_dyid_server` on every page response', priority: 'high' }, { title: 'Add Secure', priority: null }] });
  assert.equal(text.split('\n').length, 18);
  assert.ok(text.endsWith('not tested: Consent (not reached in this run); fixes for the customer (2): 1. Set _dyid_server on every page response [High]; 2. Add Secure. [Add yourself] anything else QA should know'));
  assert.ok(validationTicketText(t, { fixes: [] }).includes('; no fixes for the customer. [Add yourself]'));

  // A login form sent with no Login event: "tried, DY saw nothing", as the step says, not "not seen". No test order: the reason given.
  const sent = note(T0 + 5 * MINUTE + 3000, 'user-login', { fields: 2, passwords: 1, password: { selector: '#password' }, user: { selector: '#email' }, submit: { selector: 'button' } }, `${SITE}/account/login`);
  const quiet = [
    ...shopLoad(0, '/', { type: 'HOMEPAGE' }, [SYNC([]), [900, 'Wishlist opened', { list: 'main' }]]),
    ...shopLoad(5 * MINUTE, '/account/login', null).filter((e) => !(e.k === 'dy' && /uia/.test(e.url))),
    sent,
    ...shopLoad(5 * MINUTE + 4000, '/account/', { type: 'OTHER' }),
  ];
  const q = validationTicket(quiet, { ...O, qa: qaReport(quiet, T0 - 1, { notTested: { confirmation: 'No test card' } }) });
  assert.equal(
    field(q, 'Additional Events').value,
    'Add to Cart (not seen in this run); Purchase (not tested: no test card); Login (tried, DY saw nothing); Signup (tried, DY saw nothing); Sync Cart (OK); seen, not validated: Wishlist opened',
  );
  assert.match(field(q, 'Other Notes').value, /needs work: .*Login or signup \(tried, DY saw nothing\); not tested: .*Confirmation \(no test card\)/);
});
