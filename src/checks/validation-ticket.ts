// The implementation validation ticket: the request DY's QA team works from, filled from a Go-live
// QA run where the browser shows the answer, marked for the account manager where it can't (13 Dec
// 2026). Field names and order are the TAM's own. Pure, so it's tested in Node.

import { adminUrl } from '../shared/dy.ts';
import { groupByPage, type LogEntry, type NoteEntry } from '../shared/log.ts';
import { hostText } from '../shared/text.ts';
import { reportsOf, type Reports } from './findings.ts';
import type { QaReport } from './qa.ts';
import { isKnownLoad, notesOf, setByPage, setupReport } from './setup.ts';
import { dataOf } from './types.ts';

/** run: read from the run. check: the tool's best reading, to confirm. you: the account manager fills it in. */
export type TicketSource = 'run' | 'check' | 'you';

export interface TicketField {
  name: string;
  value: string;
  source: TicketSource;
}

export interface ValidationTicket {
  host: string | null;
  from: number | null;
  to: number | null;
  tool: string;
  fields: TicketField[];
}

/** DY's standard events, by dyType, as its docs name them. */
const EVENT_NAMES: Record<string, string> = {
  'add-to-cart-v1': 'Add to Cart',
  'purchase-v1': 'Purchase',
  'login-v1': 'Login',
  'signup-v1': 'Signup',
  'sync-cart-v1': 'Sync Cart',
  'remove-from-cart-v1': 'Remove from Cart',
  'add-to-wishlist-v1': 'Add to Wishlist',
  'newsletter-subscription-v1': 'Newsletter Subscription',
  'identify-v1': 'Identify User',
  'keyword-search-v1': 'Keyword Search',
  'filter-items-v1': 'Filter Items',
  'sort-items-v1': 'Sort Items',
  'change-attribute-v1': 'Change Attribute',
  'promo-code-entered-v1': 'Promo Code Entered',
  'message-optin-v1': 'Message Opt-in',
  'information-request-v1': 'Information Request',
  'video-watch-v1': 'Video Watch',
};
/** Always listed, seen or not: the events a go-live check expects. */
const CORE = ['add-to-cart-v1', 'purchase-v1', 'login-v1', 'signup-v1'];

/** A host name that reads like a test environment. */
const TEST_HOST = /(^|[.-])(stag(e|ing)?|stg|uat|dev|develop|test|qa|preprod|pre-prod|sandbox)(\d*)([.-]|$)/i;

/** DY's Shopify app's theme extension, as it shows in a stack. */
const SHOPIFY_APP = /cdn\.shopify\.com\/extensions\/[^/]+\/dynamic-yield/i;
/** The settings DY's Shopify app leaves on the page. */
const SHOPIFY_GLOBALS = ['_dy_minicart_enabled', '_dy_minicart_selector', '_dy_sku_attribute'];

/** The scripts a note says did it, as their URLs or stack lines. */
function byOf(n: NoteEntry): string[] {
  const by = dataOf(n.data).by;
  return Array.isArray(by) ? by.map(String) : typeof by === 'string' ? [by] : [];
}

/** DY's Shopify app runs on the pages: its theme extension shows in the stack of something it did. */
export function shopifyAppOn(log: LogEntry[]): boolean {
  return log.some((e) => e.k === 'note' && byOf(e).some((b) => SHOPIFY_APP.test(b)));
}

const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function originOf(url: string): string | null {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return null;
  }
}

export function validationTicket(log: LogEntry[], o: { version: string; qa: Pick<QaReport, 'steps' | 'done' | 'total'>; reports?: Reports }): ValidationTicket {
  const r = o.reports ?? reportsOf(log);
  const groups = groupByPage(log).filter((g) => g.page && isKnownLoad(g));
  const setups = groups.map((g) => ({ group: g, report: setupReport(g) }));
  const withScripts = setups.filter((s) => s.report.scripts.length);
  const firstUrl = groups[0]?.page?.url ?? null;
  const host = firstUrl ? hostText(firstUrl) : null;
  const notes = log.filter((e): e is NoteEntry => e.k === 'note');
  const times = log.map((e) => e.t).filter((t) => Number.isFinite(t));
  const fields: TicketField[] = [];
  const add = (name: string, value: string, source: TicketSource) => fields.push({ name, value, source });
  const step = (id: string) => o.qa.steps.find((s) => s.id === id);

  // ---- Type of Validation ----------------------------------------------------------------------
  const scripts = withScripts.length > 0;
  const choose = r.api.counts.choose > 0;
  const server = r.api.server.length > 0;
  if (scripts && (choose || server)) {
    const how = [choose ? 'Choose calls from the browser' : null, server ? 'content chosen by Choose on the site’s server' : null].filter((x): x is string => !!x);
    add('Type of Validation', `Hybrid (DY’s script, plus ${list(how)})`, 'check');
  } else if (scripts) add('Type of Validation', 'Client-side (DY’s script, no Experience API calls seen)', 'check');
  else if (choose || r.api.counts.engagement > 0) add('Type of Validation', 'Pure API (API calls, no DY script)', 'check');
  else add('Type of Validation', 'Client-side, Hybrid, Pure API, or Mobile App iOS/Android (the run saw neither DY’s script nor API calls)', 'you');

  add('Full Account Name', '', 'you');
  add('Billing Info', 'Core Implementation, Onboarding or Other', 'you');

  // ---- Section and site --------------------------------------------------------------------------
  const sectionId = setups.find((s) => s.report.sectionId)?.report.sectionId ?? null;
  // The TAM's format: [section id] + [section link].
  if (sectionId) add('Section Number', `${sectionId} + ${adminUrl(sectionId)}`, 'run');
  else add('Section Number', 'the run saw no DY script with a section ID', 'you');
  const site = firstUrl ? originOf(firstUrl) : null;
  add('Site URL', site ?? '', site ? 'run' : 'you');

  // ---- Locale, location, languages ---------------------------------------------------------------
  const lngs = [...new Set(notesOf(log, 'context').filter(setByPage).map((n) => dataOf(dataOf(n.data).value).lng).filter((x): x is string => typeof x === 'string' && !!x))];
  const facts = notes.filter((n) => n.kind === 'dom-ready').map((n) => dataOf(dataOf(n.data).page));
  const pageLangs = [...new Set(facts.map((f) => f.lang).filter((x): x is string => typeof x === 'string' && !!x))];
  const objects = notes.filter((n) => n.kind === 'objects' || n.kind === 'load').map((n) => dataOf(n.data));
  const userLang = objects.map((x) => x.userLang).filter((x): x is string => typeof x === 'string' && !!x).at(-1) ?? null;
  if (lngs.length) add('Locale', `${lngs.join(', ')} (the page context’s lng${pageLangs.length ? `; page language ${pageLangs.join(', ')}` : ''})`, 'run');
  else if (pageLangs.length || userLang) add('Locale', `${pageLangs.length ? `page language ${pageLangs.join(', ')}` : ''}${userLang ? `${pageLangs.length ? '; ' : ''}DY’s language ${userLang}` : ''} (no lng in the page context)`, 'check');
  else add('Locale', '', 'you');

  const geo = objects.map((x) => x.geo).filter((x): x is string => typeof x === 'string' && !!x).at(-1) ?? null;
  add('Location', geo ? `${geo} (where DY placed this visit)` : 'VPN or location QA should use', geo ? 'check' : 'you');

  // ---- Login, environment, how DY is added --------------------------------------------------------
  const login = step('login');
  const loginPage = login?.page ? pathOf(login.page.url) : null;
  const triedLogin = !!login && (login.status === 'ok' || login.status === 'differs' || login.status === 'missed');
  // The saved test login goes in only as the ticket is copied (validationTicketText's login), never into a saved run.
  add('Username/Password', triedLogin ? `Login needed: yes${loginPage ? ` (login form at ${loginPage})` : ''}` : 'If the site requires a login', 'you');

  if (host) {
    const test = TEST_HOST.exec(host);
    add('Environment', test ? `Staging or UAT (the host name has “${test[2]}”)` : 'Production (from the host name)', 'check');
  } else add('Environment', 'Production, Staging or UAT', 'you');

  // DY's Shopify app: its theme extension (cdn.shopify.com/extensions/…/dynamic-yield-…) writes DY's
  // cookies and sets the consent, and it leaves its settings as _dy_minicart_* globals.
  const shopifyApp = shopifyAppOn(log);
  const shopifySettings = objects.some((x) => Array.isArray(x.globals) && x.globals.some((g) => SHOPIFY_GLOBALS.includes(String(g))));
  const own = withScripts.filter((s) => s.report.checks.some((c) => c.id === 'setup.own-code' && c.status === 'differs'));
  const adder = own.flatMap((s) => s.report.scripts).map((s) => s.copies.find((c) => c && !c.inline)).find((a) => a) ?? null;
  const inHtml = withScripts.filter((s) => s.report.checks.some((c) => c.id === 'setup.own-code' && c.status === 'ok'));
  if (shopifyApp) add('Script Implementation', 'Shopify Plugin (DY’s Shopify app runs on the pages)', 'run');
  else if (shopifySettings) add('Script Implementation', 'Shopify Plugin (the pages carry the app’s _dy_minicart settings)', 'check');
  else if (adder?.manager) add('Script Implementation', `${adder.manager.replace(/^Google Tag Manager/, 'GTM')}${own.length < withScripts.length ? ` (on ${own.length} of ${withScripts.length} page loads)` : ''}`, 'run');
  else if (own.length) add('Script Implementation', `Other: added by ${adder?.where ?? adder?.label ?? 'another script'}`, 'check');
  else if (inHtml.length) {
    const head = inHtml.every((s) => s.report.scripts.every((x) => x.inHead !== false));
    add('Script Implementation', head ? 'Direct in head' : 'In the page’s HTML, outside the head', 'run');
  } else add('Script Implementation', 'GTM, direct in head, Shopify Plugin, or other', 'you');

  // ---- Events ------------------------------------------------------------------------------------
  const rows = r.events.groups.flatMap((g) => g.rows);
  const seen = new Map<string, { ok: number; differs: string[] }>();
  for (const row of rows) {
    if (!row.dyType || !EVENT_NAMES[row.dyType]) continue;
    const e = seen.get(row.dyType) ?? { ok: 0, differs: [] };
    if (row.status === 'differs') e.differs.push(...row.props.filter((p) => p.status === 'differs').map((p) => p.key), ...row.checks.filter((c) => c.status === 'differs').map((c) => c.label));
    else e.ok++;
    seen.set(row.dyType, e);
  }
  // The go-live events first, seen or not, then the others the run saw, in DY's order.
  const events = [...CORE, ...Object.keys(EVENT_NAMES).filter((t) => !CORE.includes(t) && seen.has(t))].map((t) => {
    const e = seen.get(t);
    return `${EVENT_NAMES[t]} (${!e ? 'not seen in this run' : e.differs.length ? `differs: ${list([...new Set(e.differs)].slice(0, 3))}` : 'OK'})`;
  });
  add('Additional Events', events.join('; '), 'run');

  // ---- SPA ----------------------------------------------------------------------------------------
  let moves = 0;
  let firstMove: string | null = null;
  let inPage = 0;
  let firstInPage: string | null = null;
  for (const g of groups) {
    let last = pathOf(g.page!.url);
    for (const n of notesOf(g.entries, 'url-change')) {
      const path = pathOf(String(dataOf(n.data).url ?? ''));
      if (path && path !== last) {
        moves++;
        firstMove ??= `${last} → ${path}`;
        last = path;
      }
    }
    // The context changed in the page after the page's load event: a minicart, a SKU change.
    const loaded = notesOf(g.entries, 'load')[0]?.t ?? null;
    const ctx = notesOf(g.entries, 'context').filter(setByPage);
    const values = ctx.map((n) => JSON.stringify(dataOf(n.data).value ?? null));
    for (let i = 1; i < ctx.length; i++) {
      if (loaded === null || ctx[i].t <= loaded || values[i] === values[i - 1]) continue;
      inPage++;
      firstInPage ??= pathOf(g.page!.url);
    }
  }
  if (moves || inPage) {
    const what = [moves ? `${moves} move${moves === 1 ? '' : 's'} to a new page without a page load (${firstMove})` : null, inPage ? `the page context changed in the page ${inPage} time${inPage === 1 ? '' : 's'} (on ${firstInPage})` : null].filter((x): x is string => !!x);
    add('SPA', `Yes: ${list(what)}`, 'check');
  } else add('SPA', 'Not seen in this run: check minicart open, a product page SKU change and cart changes', 'you');

  add('Known Product Feed Issues', 'Yes or No (the Atomiser can’t see the product feed)', 'you');

  // ---- Consent, ITP, languages --------------------------------------------------------------------
  const flags = objects.map((x) => x.activeConsent).filter((x): x is boolean => typeof x === 'boolean');
  const usesConsent = r.identity.consent.used;
  const consentNote = usesConsent ? 'the site sets DY.userActiveConsent' : 'the site doesn’t set DY.userActiveConsent';
  // A section setting: any page that read it on says it's on.
  const on = flags.includes(true);
  if (flags.length) add('Active Cookie Consent', `${on ? 'Yes' : 'No'} (DYO.sectionFeatures.ACTIVE_CONSENT is ${on ? 'enabled' : 'not enabled'}; ${consentNote})`, 'run');
  else add('Active Cookie Consent', `Yes or No: check DYO.sectionFeatures.ACTIVE_CONSENT in the Console (not read in this run; ${consentNote})`, 'you');

  const identity = r.identity.checks.find((c) => c.id === 'identity.server') ?? null;
  const every = r.identity.checks.find((c) => c.id === 'identity.every-load') ?? null;
  const itp = identity
    ? identity.status === 'ok'
      ? `_dyid_server set by the server${every?.status === 'ok' ? ` on ${every.detail}` : ''}`
      : `_dyid_server: ${identity.detail.replace(/\.$/, '')}`
    : r.identity.checks.find((c) => c.id === 'identity.present')?.detail ?? null;
  add('ITP Solution', `Always tested.${itp ? ` In this run: ${itp}${r.identity.before ? ' (before the opt-out)' : ''}.` : ''}`, 'run');

  // A language is the part before the region: en_GB and en_ES are one language in two markets.
  const langOf = (x: string) => x.split(/[-_]/)[0].toLowerCase();
  const alternates = [...new Set(facts.flatMap((f) => (Array.isArray(f.hreflang) ? f.hreflang.map(String) : [])).filter((x) => x.toLowerCase() !== 'x-default'))];
  const sent = [...new Set(lngs.map(langOf))];
  const listed = [...new Set(alternates.map(langOf))];
  const hreflangText = alternates.length ? `; the pages list ${list(alternates.slice(0, 12))}${alternates.length > 12 ? ' and more' : ''} (hreflang)` : '';
  if (sent.length > 1) add('Multi-language', `Yes: the page context sent ${list(lngs)}${hreflangText}`, 'check');
  else if (listed.length > 1) add('Multi-language', `Probably: the pages list ${list(alternates.slice(0, 12))}${alternates.length > 12 ? ' and more' : ''} (hreflang), while the page context sent ${lngs.length ? list(lngs) : 'no lng'}. List the languages QA should test`, 'check');
  else if (lngs.length > 1) add('Multi-language', `No other language seen; one language in ${lngs.length} locales: the page context sent ${list(lngs)}${hreflangText}`, 'check');
  else if (lngs.length || alternates.length) add('Multi-language', `No other language seen (${[...lngs, ...alternates].slice(0, 4).join(', ')})`, 'check');
  else add('Multi-language', 'Yes or No, and the languages', 'you');

  // ---- Purchase, notes ---------------------------------------------------------------------------
  const ordered = seen.has('purchase-v1');
  add('Purchase Credentials', `Name, card number, expiry and CVV if available${ordered ? ' (an order was placed in this run)' : ''}`, 'you');

  const open = o.qa.steps.filter((s) => !s.skipped && (s.status === 'differs' || s.status === 'missed'));
  // The renderer adds the tool and when: "Go-live QA with Implementation Atomiser 0.7.6 on …: ".
  add('Other Notes', `${o.qa.done} of ${o.qa.total} steps seen pass${open.length ? `; ${list(open.map((s) => s.title))} ${open.length === 1 ? 'needs' : 'need'} work` : ''}`, 'run');

  return {
    host,
    from: times.length ? Math.min(...times) : null,
    to: times.length ? Math.max(...times) : null,
    tool: `Implementation Atomiser ${o.version}`,
    fields,
  };
}

const MARK: Record<TicketSource, (v: string) => string> = {
  run: (v) => v,
  check: (v) => `${v} [check]`,
  you: (v) => `[Add yourself]${v ? ` ${v}` : ''}`,
};

export interface TicketOptions {
  timeZone?: string;
  /** The site's saved test login (Re-check's notepad): it goes in this internal ticket only (the TAM's call, 13 Dec). */
  login?: { user: string; password: string } | null;
}

/** Each field's line as it is pasted, in the TAM's order and words. */
export function ticketLines(t: ValidationTicket, o: TicketOptions = {}): Array<{ name: string; text: string }> {
  const when = (x: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: o.timeZone }).format(x);
  const range = t.from !== null && t.to !== null ? ` on ${when(t.from)}${new Date(t.to).toDateString() === new Date(t.from).toDateString() ? ` to ${when(t.to).split(', ').at(-1)}` : ` to ${when(t.to)}`}` : '';
  return t.fields.map((f) => {
    if (f.name === 'Username/Password' && o.login?.user && o.login.password) return { name: f.name, text: `${o.login.user} / ${o.login.password}` };
    if (f.name === 'Other Notes') return { name: f.name, text: `Go-live QA with ${t.tool}${range}: ${f.value}. [Add yourself] anything else QA should know` };
    return { name: f.name, text: MARK[f.source](f.value) };
  });
}

/** The TAM's format, for a Jira description: "* Field: value" lines. Jira's wiki markup reads them as a list too. */
export function validationTicketText(t: ValidationTicket, o: TicketOptions = {}): string {
  return ticketLines(t, o).map((l) => `* ${l.name}: ${l.text}`).join('\n');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The same list as HTML, so Jira Cloud's editor pastes a bulleted list; links stay links. */
export function validationTicketHtml(t: ValidationTicket, o: TicketOptions = {}): string {
  const linked = (s: string) => esc(s).replace(/https:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);
  return `<ul>${ticketLines(t, o).map((l) => `<li>${esc(l.name)}: ${linked(l.text)}</li>`).join('')}</ul>`;
}
