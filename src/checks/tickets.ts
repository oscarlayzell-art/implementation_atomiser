// The developer ticket: one short shape for every fix, signed off by the account manager on 15 Dec
// 2026. The core component at fault, what was seen, DY's rule, a fix only where the tool can write it
// exactly, and one line to confirm it in DevTools. At most 120 words outside the code. No check IDs,
// effort, who fixes or Atomiser lines: the developer has none of those. Pure, so it's tested in Node.

import type { Code, FixItem } from './fixes.ts';

export type Component = 'Scripts' | 'Page context' | 'Consent' | 'ITP' | 'Content security' | 'Choose API' | 'Engagement API' | 'Events';

export interface Ticket {
  component: Component;
  /** An action where the tool wrote the fix, the problem where it didn't. No component prefix. */
  title: string;
  /** One or two sentences, with the page and the count. */
  saw: string[];
  evidence: Code | null;
  /** DY's rule, one sentence. */
  rule: string;
  docs: { title: string; url: string } | null;
  /** The fix, only where the tool can write it exactly; null leaves it to the account manager or the developer. */
  fix: Array<{ text?: string; code?: Code }> | null;
  /** One line the developer confirms in DevTools. */
  done: string;
}

const CONTEXT_DOCS = { title: 'Page Context for Web', url: 'https://dy.dev/docs/page-context' };
const CONSENT_DOCS = { title: 'Active Cookie Consent Client-Side Implementation', url: 'https://dy.dev/docs/active-cookie-consent' };
const SCRIPT_DOCS = { title: 'Implement the Script', url: 'https://dy.dev/docs/implement-script' };
const COOKIE_DOCS = { title: 'Server-Side Cookies', url: 'https://dy.dev/docs/third-party-cookies-expiration' };
const CART_DOCS = { title: 'Add to Cart', url: 'https://dy.dev/docs/add-to-cart' };

/** The core component a fix belongs to, by its ID or the ID of the check it was made from. */
export function componentOf(id: string): Component {
  if (id === 'snippet' || id.startsWith('setup.')) return 'Scripts';
  if (id === 'dyid-server' || id.startsWith('identity.') || id === 'qa.identity') return 'ITP';
  if (id.startsWith('consent.') || id === 'qa.consent') return 'Consent';
  if (id === 'csp' || id === 'errors.csp') return 'Content security';
  if (id.startsWith('errors.')) return 'Scripts';
  if (id === 'api-clicks' || id === 'api.clicks' || id === 'api.engagement-ids' || id === 'qa.engagement') return 'Engagement API';
  if (id.startsWith('api.')) return 'Choose API';
  if (id.startsWith('context.') || id === 'skus-as-numbers' || id.startsWith('page-views') || id === 'event.views' || id === 'event.burst' || ['qa.home', 'qa.category', 'qa.cart'].includes(id)) return 'Page context';
  return 'Events';
}

/**
 * Ticket wording the account manager chose for a fix on the test catalogue ("Use proposed"), by fix
 * ID. It replaces the generic title, rule, fix and check line. Each entry is its own test change.
 */
interface Wording {
  title: string;
  rule: string;
  /** null: problem only, the fix is left to the developer. */
  fix: Array<{ text?: string; code?: Code }> | null;
  done: string;
  /** When the chosen wording moves the fix to another core component. */
  component?: Component;
  docs?: { title: string; url: string };
}
const WORDING: Record<string, Wording> = {};
/** Wording chosen for fixes found by what they say rather than by ID. */
const CHOSEN: Array<(fix: FixItem) => Wording | null> = [(f) => WORDING[f.id] ?? null];

// N2 (0.7.44): the API's consent matches the page's.
WORDING['api.consent'] = {
  title: 'Send Choose the same consent as the page',
  rule: 'Every API call sends `user.active_consent_accepted` as the same true or false as `DY.userActiveConsent.accepted`; a call without it counts as not opted in.',
  fix: [{ text: 'Send `user.active_consent_accepted` as the same true or false as `DY.userActiveConsent.accepted`, on every call.' }],
  done: 'In Network, filter on choose: each call’s `user.active_consent_accepted` matches `DY.userActiveConsent.accepted` in the Console.',
};

// N13 (0.7.57): only DY's script writes _dyid. Ahead of identity.stable's other wordings (N9).
CHOSEN.unshift((f) => (f.id === 'identity.stable' && f.developer.fix.some((p) => p.text?.startsWith('Remove the code that writes _dyid')) ? {
  component: 'ITP',
  title: 'Stop writing _dyid from the page',
  rule: 'Only DY’s script writes _dyid; the site copies it into _dyid_server, never the other way.',
  fix: [{ text: 'Remove the line that writes _dyid. DY’s script writes it.' }],
  done: 'In Application › Cookies, after that page: _dyid was last written by api_static.js.',
} : null));

/** Fixes whose wording the tool can write exactly: DY's own snippet, header, hosts, value or line of code. */
const WRITTEN = new Set(['snippet', 'dyid-server', 'csp', 'add-to-cart-value', 'skus-as-numbers', 'consent.accept', 'qa.product', 'qa.login', 'qa.confirmation', 'qa.home', 'qa.category', 'qa.cart', 'qa.consent']);

/** The problem, for a fix the tool can't write. */
const PROBLEM: Record<string, string> = {
  'event.views': 'DY counted more than one page view for one page load',
  'event.burst': 'DY counted more than one page view for one page load',
  'consent.wait': 'DY cookies were written before the visitor consented',
  'consent.timing': "DY.userActiveConsent is set after DY's scripts run",
  'consent.value': "DY.userActiveConsent doesn't match the visitor's choice",
  'context.received': 'DY received a different page context from the one the page set',
  'context.route': "The page context doesn't change with the URL",
  'context.cart': "The cart context and DY's cart events list different products",
  'context.steady': 'The page context switches while the page loads',
  'context.before': "The page context is set after DY's scripts run",
  'context.type': 'The page context has no type',
  'context.own': 'DY set the page context itself, as OTHER',
  'event.currency': 'Revenue events carry different currencies',
  'errors.failed': 'Requests to DY failed',
  'errors.console': "DY's scripts logged errors",
};

// N10 (0.7.44): a hashed email (hashedEmail, or a cuid with cuidType "he") is the SHA-256 of the email.
CHOSEN.push((f) => (f.id.startsWith('event.') && f.developer.fix.some((p) => p.text?.startsWith('Send hashedEmail as the SHA-256')) ? {
  title: 'Send the hashed email identifier as a SHA-256 hash',
  docs: { title: 'Login', url: 'https://dy.dev/docs/login' },
  rule: '`hashedEmail`, or `cuid` with `cuidType: "he"`, is the SHA-256 of the lowercased, trimmed email: 64 lowercase hex characters.',
  fix: [{ text: 'Hash it as DY’s own example does, after trimming spaces:' }, { code: { lang: 'js', text: 'DYO.dyhash.sha256(email.toLowerCase())' } }],
  done: 'In Network, filter on dpx: the event’s hashed email is 64 lowercase hex characters, and the Atomiser matches it to the test login.',
} : null));

/** DY's rule, for a fix made from one check. */
const RULE: Record<string, string> = {
  'event.views': 'One page view per page load, and one per route change on a single-page site.',
  'event.burst': 'One page view per page load, and one per route change on a single-page site.',
  'consent.wait': 'With Active Cookie Consent, DY writes no cookie until `DY.userActiveConsent` says the visitor accepted.',
  'consent.timing': "`DY.userActiveConsent` is set on every page before DY's api_static.js runs.",
  'consent.value': "`DY.userActiveConsent` holds the visitor's latest choice, `{ accepted: true }` or `{ accepted: false }`.",
  'context.received': "The page view carries the context the page set, set once by the page's own code.",
  'context.route': 'On a single-page site, the page context changes with every route change.',
  'context.cart': "The CART context lists the same products as DY's cart events.",
  'context.steady': 'The page context is set once per page load, not changed while the page loads.',
  'context.before': "`DY.recommendationContext` is set before DY's scripts run.",
  'context.type': 'Every page context has a type; pages with no better type use OTHER.',
  'event.currency': 'Each revenue event carries a three-letter currency code.',
};

// N4 (0.7.44): Choose sends the page's own context.
WORDING['api.context'] = {
  title: 'Send Choose the page’s own context',
  rule: 'Choose’s `context.page` carries the type and data the page set in `DY.recommendationContext`.',
  fix: [{ text: 'Send `DY.recommendationContext`’s type and data as Choose’s `context.page`, read when the call goes out (on a single-page site, after the route changes).' }],
  done: 'In Network, filter on choose: `context.page` matches `DY.recommendationContext` in the Console.',
};

// N14 (0.7.56): _dyjsession lasts about 30 minutes, whoever writes it. Its own ticket, not the _dyid_server one.
CHOSEN.push((f) => (f.id === 'identity.session-life' ? {
  title: 'Give _dyjsession 30 minutes',
  rule: 'Whoever writes _dyjsession gives it 30 minutes (max-age 1800), as DY’s script does and Choose’s maxAge says.',
  fix: [{ text: 'Where the site writes _dyjsession, set it with `Max-Age=1800`, or Choose’s maxAge, not a longer or shorter life.' }],
  done: 'In Application › Cookies, after each page: _dyjsession expires 30 minutes ahead.',
} : null));

const plainStop = (t: string): string => (/[.!?:]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);
const firstSentence = (t: string): string => {
  const m = /^(.+?[.!?])(\s|$)/.exec(t.replace(/\s+/g, ' ').trim());
  return m ? m[1] : plainStop(t);
};

// R3 (0.7.46): Add to Cart's productId is the product page's SKU. Only for that finding, not an empty one.
CHOSEN.push((f) => (f.id === 'event.productId' && f.developer.fix.some((p) => p.text?.startsWith('Check both SKUs in the feed')) ? {
  title: 'Add to Cart sends a productId that isn’t the product page’s SKU',
  rule: 'Add to Cart’s `productId` is the SKU the product page set in `DY.recommendationContext`’s data.',
  fix: null,
  done: 'Add the product to the cart: in Network, filter on dpx, and `productId` is the SKU in the product page’s context.',
} : null));

/** Its event and property from a row check's label: "Add to Cart: productId". */
function eventProp(label: string | undefined): { event: string; prop: string } | null {
  const m = /^(.+?): (\w+)$/.exec(label ?? '');
  return m ? { event: m[1], prop: m[2] } : null;
}

function doneOf(fix: FixItem, component: Component): string {
  const own = fix.developer.done.find((d) => !d.startsWith('Atomiser'));
  if (own) return own;
  const path = fix.paths?.[0];
  if (fix.id === 'consent.timing') return "Load any page: in the Console, `DY.userActiveConsent` is already set before api_static.js runs.";
  if (fix.id === 'consent.wait') return 'Before consenting, load a page: Network shows no Set-Cookie for a DY cookie, and Application › Cookies shows none.';
  if (component === 'Page context') return `Load ${path ? `\`${path}\`` : 'the page'} again: in Network, filter on uia, and its ctx is as DY's rule says.`;
  if (component === 'Events') return "Repeat the action: in Network, filter on dpx, and the event's props are as DY's rule says.";
  if (component === 'Consent') return "In the Console, `DY.userActiveConsent` is as DY's rule says on every page.";
  return "Repeat the visit: in Network, DY's requests are as DY's rule says.";
}

// R8 (0.7.46): an empty cart's Sync Cart is worth 0.
CHOSEN.push((f) => (f.id === 'event.value' && f.developer.saw.some((t) => t.includes('The cart is empty, so its value is 0')) ? {
  title: 'Send Sync Cart with value 0 when the cart is empty',
  rule: 'Sync Cart’s `value` is the total of the items in the cart, so an empty cart sends `value: 0` and an empty `cart` list.',
  fix: [{ text: 'When the cart is empty, send Sync Cart with `value: 0` and `cart: []`.' }],
  done: 'Empty the cart: in Network, filter on dpx, and Sync Cart sends `value: 0`.',
  docs: { title: 'Sync Cart', url: 'https://dy.dev/docs/sync-cart' },
} : null));

// N11 (0.7.55): opting out in the banner reaches DY on that same page.
CHOSEN.push((f) => (f.id === 'consent.accept' && f.developer.fix.some((p) => p.text?.includes('set DY.userActiveConsent = { accepted: false }')) ? {
  title: 'Tell DY straight away when the visitor opts out in the consent banner',
  rule: 'When the visitor withdraws consent, the page sets `DY.userActiveConsent` to `accepted: false` on that same page.',
  fix: [{ text: 'In the consent tool’s save callback (for OneTrust, the OneTrustGroupsUpdated event), set `DY.userActiveConsent = { accepted: false }` when DY’s group is switched off, the same way the Accept path already passes true.' }],
  done: 'Switch DY’s group off and press Set Preferences. In Application › Cookies, _dyid and _dyjsession go at once, without opening another page.',
  docs: CONSENT_DOCS,
} : null));

/** What was seen: at most two sentences, plus the pages. Lines that only say what's already right are left out. */
const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);

function sawOf(fix: FixItem): string[] {
  const lines = fix.developer.saw.filter((s) => !/^Already right/.test(s) && !/^\d+ more like it/.test(s));
  const pages = lines.filter((s) => s.startsWith('Pages:'));
  const said = lines.filter((s) => !s.startsWith('Pages:')).map(firstSentence).slice(0, 2);
  return [...said, ...pages.slice(0, 1)];
}

/** The ticket of one fix that isn't merged with others. */
export function ticketOf(fix: FixItem): Ticket {
  const component = componentOf(fix.id);
  const d = fix.developer;
  const written = WRITTEN.has(fix.id);
  const ep = eventProp(fix.checkLabel);
  let title = d.title;
  let rule = d.expects;
  let docs = d.docs;
  if (!written) {
    const viewPath = /on `([^`]+)`/.exec(d.saw[0] ?? '')?.[1] ?? fix.paths?.[0] ?? null;
    if (fix.id === 'page-views-none') title = `No page view on ${(fix.paths ?? []).slice(0, 2).join(' and ') || 'some pages'}`;
    else if (fix.id === 'page-views-burst') title = `${/^(\d+)/.exec(d.saw[0] ?? '')?.[1] ?? 'Several'} page views for one load of ${viewPath ?? 'a page'}`;
    else if (PROBLEM[fix.id]) title = PROBLEM[fix.id];
    else if (fix.id === 'event.twice') title = `${fix.checkLabel?.split(': ')[0] ?? 'An event'} is sent twice for one action`;
    else if (ep && fix.id.startsWith('event.')) {
      // "Sent "": Empty" → "sends an empty productId"; "Sent 0: …" → "sends quantity 0".
      const sent = /Sent (.*?): /.exec(d.saw.join(' '))?.[1];
      title = sent === undefined ? `${ep.event} sends a ${ep.prop} DY can't use`
        : sent === '""' || sent === '' ? `${ep.event} sends an empty ${ep.prop}`
        : sent.length <= 24 ? `${ep.event} sends ${ep.prop} as ${sent}` : `${ep.event} sends a ${ep.prop} DY can't use`;
    } else title = `Check ${fix.checkLabel ?? d.title}`;
    if (RULE[fix.id]) rule = RULE[fix.id];
    else if (fix.id === 'event.twice') rule = 'Each action sends its event once.';
    else if (ep && fix.id.startsWith('event.')) rule = `${ep.event} sends ${ep.prop} as DY's schema for the event defines it.`;
    if (!docs) docs = component === 'Page context' ? CONTEXT_DOCS : component === 'Consent' ? CONSENT_DOCS : ep?.event === 'Add to Cart' ? CART_DOCS : null;
  }
  const chosen = CHOSEN.map((f) => f(fix)).find((w) => !!w);
  if (chosen) {
    const body = ticketBody(fix, chosen.component ?? component, ep, written, title, rule, docs);
    return { ...body, title: chosen.title, rule: chosen.rule, fix: chosen.fix, done: chosen.done, docs: chosen.docs ?? body.docs };
  }
  return ticketBody(fix, component, ep, written, title, rule, docs);
}

function ticketBody(fix: FixItem, component: Component, ep: { event: string; prop: string } | null, written: boolean, title: string, rule: string, docs: Ticket['docs']): Ticket {
  const d = fix.developer;
  return {
    component,
    title,
    saw: sawOf(fix).map((line) => {
      // An event's row reads "Add to Cart: productId: Sent "": Empty": say it as a sentence.
      const m = ep && fix.id.startsWith('event.') ? /^(?:.*?: )?Sent (.*?): (.*)$/.exec(line) : null;
      if (!m) return cap(line);
      const [, sent, why] = m;
      if (sent === '""' || sent === '') return `${ep!.event} sent an empty ${ep!.prop}.`;
      const reason = why.replace(new RegExp(`^${sent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: `), '').replace(/\.$/, '');
      return `${ep!.event} sent ${ep!.prop} ${sent}: ${reason}.`;
    }),
    evidence: d.evidence,
    rule: firstSentence(rule),
    docs,
    fix: written ? d.fix.filter((p) => !(p.text && /^\(.*\)$/.test(p.text.trim()))) : null,
    done: doneOf(fix, component),
  };
}

// N9 (0.7.46): _dyid stays the same and isn't deleted, unless the visitor opts out. Its own ticket,
// not part of the _dyid_server one: a consent flip is a Consent fix, a changed _dyid is problem only.
CHOSEN.push((f) => (f.id !== 'identity.stable' ? null : f.developer.fix.some((p) => p.text?.startsWith('Set DY.userActiveConsent once per page')) ? {
  component: 'Consent',
  title: 'Keep _dyid the same, and only delete it when the visitor opts out',
  rule: 'DY deletes _dyid whenever `DY.userActiveConsent` is set to `accepted: false` when api_static.js runs.',
  fix: [{ text: 'Set `DY.userActiveConsent` once per page, before api_static.js runs, from the consent tool’s stored choice: never false first and then true.' }],
  done: 'In the Console, `DY.userActiveConsent` is set once per page load, before api_static.js; in Application › Cookies, _dyid keeps one value all visit.',
  docs: CONSENT_DOCS,
} : {
  title: '_dyid changes or is deleted during the visit',
  rule: 'Only DY’s script writes _dyid, and it keeps one value all visit; only an opt-out removes it.',
  fix: null,
  done: 'In Application › Cookies, _dyid keeps one value all visit.',
}));

// R10 (0.7.55): an Add to Cart that reached DY after the next page view: one ticket, with the fix.
CHOSEN.push((f) => ((f.id === 'event.order' || f.id === 'context.order') && f.developer.fix.some((p) => p.text?.startsWith('Send the event on the page where it happened')) ? {
  title: 'Send Add to Cart before the next page view',
  rule: 'An Add to Cart reaches DY before the next page view. Otherwise DY credits it to that next view’s campaigns, not to the product page’s.',
  fix: [{ text: 'In the add-to-cart handler, send DY’s Add to Cart event first, before any code that sets a new `DY.recommendationContext` or leads to the next page view.' }],
  done: 'In Network, filter on dpx and uia: the Add to Cart request leaves before the next uia page view.',
  docs: CART_DOCS,
} : null));

// ---- One cause, one ticket: Scripts and ITP ----------------------------------------------------------

export interface ScriptsFacts {
  /** The snippet fix, when a tag manager or another script adds DY's scripts. */
  snippet: FixItem | null;
  /** What adds DY's scripts today: "Google Tag Manager (GTM-ABC1234)", or a script's file: "loader.js". */
  adder: string | null;
  /** The snippet as DY publishes it, for this section and region. */
  code: Code;
  /** What each setup check that differs said, by check ID. */
  details: Record<string, string>;
}

/** Every Scripts finding on a site as one ticket: DY's snippet, right after <head>. */
export function scriptsTicket(f: ScriptsFacts): Ticket {
  const ids = Object.keys(f.details);
  const s = f.snippet;
  const once = f.details['setup.once'] ? /added by (.+?), and again by (.+?)(?:,| and both|\.|$)/.exec(f.details['setup.once']) : null;
  const short = (x: string) => x.replace(/ from \S+ \(line \d+\)$/, '').replace(/ \(line \d+\)$/, '');
  const sources = [...new Set([...(f.adder ? [f.adder] : []), ...(once ? [short(once[1]), short(once[2])] : [])])];
  const saw: string[] = [];
  if (s) saw.push(firstSentence(s.developer.saw[0] ?? ''));
  if (once) saw.push(`Each DY script ran twice: added by ${short(once[1])} and again by ${short(once[2])}.`);
  for (const id of ['setup.once', 'setup.head', 'setup.context-first', 'setup.preconnect', ...ids]) if (f.details[id] && !(id === 'setup.once' && once) && saw.length < 2 && !saw.includes(firstSentence(f.details[id]))) saw.push(firstSentence(f.details[id]));
  const by = f.adder && !/another script/.test(f.adder) ? f.adder : null;
  const title = s
    ? `Load DY's snippet in the page's <head>, not ${by && /Tag Manager|GTM|Tealium|Adobe|tag/i.test(by) ? `through ${by.replace(/ \(.*\)$/, '')}` : `from ${by ?? 'a script'}`}`
    : f.details['setup.once'] ? "Load DY's scripts once per page"
      : f.details['setup.preconnect'] && ids.length === 1 ? "Add DY's preconnect links to the <head>"
        : "Put DY's snippet right after <head>, in DY's order";
  const remove = sources.length ? `In the same release, remove DY's scripts from ${sources.length > 1 ? `${sources.slice(0, -1).join(', ')} and ${sources.at(-1)}` : sources[0]}, or DY loads twice.`
    : f.details['setup.once'] ? 'Keep this one copy of each DY script and remove every other.' : null;
  return {
    component: 'Scripts',
    title,
    saw,
    evidence: null,
    rule: "DY's snippet goes right after `<head>` on every page: preconnects, the page context, then api_dynamic.js and api_static.js, once each, as plain script tags.",
    docs: SCRIPT_DOCS,
    fix: [{ text: 'Put this right after `<head>` in the shared head template:' }, { code: f.code }, ...(remove ? [{ text: remove }] : [])],
    done: 'View page source (not Elements): the snippet comes right after `<head>`, once, and neither DY script has async or defer.',
  };
}

export interface ItpFacts {
  /** The site's root domain: example.com. */
  root: string;
  /** The script that writes _dyid_server today, when one does: "gtm.js (from sgtm.example.com, line 1233)". */
  writer: string | null;
  /** The tag manager container to clean up, when its code writes the cookie. */
  container: string | null;
  /** The cookie today has no Domain. */
  hostOnly: boolean;
  /** What each identity check that differs said, by check ID. */
  details: Record<string, string>;
}

/** Every _dyid_server finding on a site as one ticket: the exact Set-Cookie header. */
export function itpTicket(f: ItpFacts): Ticket {
  const has = (id: string) => id in f.details;
  const script = has('identity.server');
  const saw: string[] = [];
  if (script) saw.push(`${f.writer ?? 'A script'} writes _dyid_server with document.cookie${f.hostOnly ? ', with no Domain' : ''}. Safari caps a cookie written that way at 7 days.`);
  // The same script writes _dyid too (N13, 0.7.57): only DY's script should.
  const dyid = has('identity.writer');
  if (dyid) saw.push('The same script writes _dyid too, which only DY’s script should write.');
  if (has('identity.opt-out')) saw.push('It was also written again after the visitor opted out.');
  else if (has('identity.present')) saw.push(firstSentence(f.details['identity.present']));
  if (has('identity.every-load')) saw.push('No page response set _dyid_server again, so its one-year life never restarts.');
  if (has('identity.same-site')) saw.push('It is SameSite=Strict, so visits that arrive from links on other sites reach the server without it.');
  if (has('identity.scope') && !script) saw.push(firstSentence(f.details['identity.scope']));
  if (has('identity.secure') && !script) saw.push('The Set-Cookie header for _dyid_server has no Secure flag.');
  if (has('identity.expiry') && !script) saw.push(`_dyid_server is set to last ${firstSentence(f.details['identity.expiry']).replace(/\.$/, '').replace(/^A session cookie.*/i, 'only until the browser closes')}, not a year.`);
  if (has('identity.match')) saw.push('_dyid_server holds a different value from _dyid, so one visitor has two IDs.');
  const known = ['identity.server', 'identity.present', 'identity.every-load', 'identity.same-site', 'identity.scope', 'identity.opt-out', 'identity.secure', 'identity.expiry', 'identity.match', 'identity.writer'];
  // Any other finding: its sentence only when it reads as one (a bare "No" says nothing).
  for (const [id, text] of Object.entries(f.details)) if (!known.includes(id) && saw.length < 3 && text && text.split(/\s+/).length > 3) saw.push(firstSentence(text));
  const parts = [has('identity.every-load') ? 'on every page response' : null, has('identity.secure') ? 'with Secure' : null, has('identity.same-site') ? 'with SameSite=Lax' : null, has('identity.expiry') ? 'for a year' : null, has('identity.match') ? 'as an exact copy of _dyid' : null, has('identity.scope') ? `on .${f.root}` : null].filter((x): x is string => !!x);
  const title = script || has('identity.present') ? `Set _dyid_server from the server${has('identity.scope') || f.hostOnly ? `, on .${f.root}` : ''}` : parts.length && parts.length <= 2 ? `Send _dyid_server ${parts.join(', ')}` : 'Set _dyid_server from the server, as DY sets it out';
  const header = `Set-Cookie: _dyid_server=<value of _dyid>; Domain=.${f.root}; Path=/; Max-Age=31556951; Secure; SameSite=Lax`;
  const what = dyid ? 'writes _dyid_server and _dyid' : 'writes the cookie';
  const cleanup = script ? (f.container ? `, and remove the code in ${f.container} that ${what}` : `, and stop the script that ${what}`) : '';
  return {
    component: 'ITP',
    title,
    saw: saw.slice(0, 3).map(cap),
    evidence: null,
    rule: "The site's server sets _dyid_server in a Set-Cookie header on every page response: a copy of _dyid, one year, root domain, after consent where Active Cookie Consent is on.",
    docs: COOKIE_DOCS,
    fix: [
      { text: `Send this header on every page response when the request has _dyid${cleanup}:` },
      { code: { lang: 'http', text: header } },
      ...(f.hostOnly ? [{ text: 'Also expire the old copy with no Domain: `_dyid_server=; Max-Age=0; Path=/`.' }] : []),
    ],
    done: `In Network, each page response carries that header${script ? `, and no script ${dyid ? 'but DY’s writes _dyid_server or _dyid' : 'writes the cookie'}` : ''}.`,
  };
}

// ---- The ticket as text ----------------------------------------------------------------------------

/** Words outside code, for the 120-word rule. */
export function ticketWords(t: Ticket, editedFix?: string | null): number {
  const text = [t.title, ...t.saw, t.rule, editedFix ?? (t.fix ?? []).map((p) => p.text ?? '').join(' '), t.done].join(' ');
  return text.split(/\s+/).filter(Boolean).length;
}
