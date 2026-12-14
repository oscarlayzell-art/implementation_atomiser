// The words of a ticket made from one check. Full wording for the checks customers hit most
// (measured over the saved logs, 14 Dec 2026: nine checks gave two thirds of the plain tickets),
// and a floor under every other one: where and when it was first seen, who set the value, DY's
// doc for the component, and a check the developer can run alone. Drafted 14 Dec 2026 and not
// yet reviewed: change the words here, not in the renderers. Pure, so it's tested in Node.

import type { Code, FixItem } from './fixes.ts';
import type { FindingPage } from './findings.ts';
import type { Check } from './types.ts';

/** One time a check differed: the page it was on, when, and who set the value it judges. */
export interface Sighting {
  check: Check;
  path: string | null;
  /** When: its page load's start, or the event's own time. */
  t?: number;
  /** "by an inline script (line 12)", for a context or a consent value. */
  by?: string | null;
}

export interface TicketFacts {
  page: FindingPage;
  /** Every sighting of the check, oldest first. */
  same: Sighting[];
  region: 'EU' | 'US' | null;
  sectionId: string | null;
  /** A moment as the reader's clock shows it, and in UTC for the AI brief. */
  clock: (t: number) => string;
  clockUtc: (t: number) => string;
}

/** What replaces the plain ticket's words: any part left out keeps the plain wording. */
export interface TicketWords {
  group?: string;
  outcome?: string | null;
  /** DY received nothing for it. */
  nothing?: boolean;
  business?: Partial<FixItem['business']>;
  developer?: Partial<FixItem['developer']>;
  ai?: Partial<FixItem['ai']>;
}

type Doc = { title: string; url: string };

const DOC: Record<string, Doc> = {
  script: { title: 'Implement the Script', url: 'https://dy.dev/docs/implement-script' },
  context: { title: 'Page Context for Web', url: 'https://dy.dev/docs/page-context' },
  spa: { title: 'Context-Based Page Detection', url: 'https://dy.dev/docs/spa' },
  events: { title: 'Use Events to Track User Interactions', url: 'https://dy.dev/docs/reporting-events' },
  consent: { title: 'Active Cookie Consent Client-Side Implementation', url: 'https://dy.dev/docs/active-cookie-consent' },
  consentApi: { title: 'Active Cookie Consent for API Implementation', url: 'https://dy.dev/docs/cookie-consent-api' },
  cookies: { title: 'Server-Side Cookies', url: 'https://dy.dev/docs/third-party-cookies-expiration' },
  choose: { title: 'Choosing Variations', url: 'https://dy.dev/docs/choose' },
  engagement: { title: 'Tracking Engagement with Campaigns', url: 'https://dy.dev/docs/engagement' },
  hybrid: { title: 'Using Experience APIs and Script together', url: 'https://dy.dev/docs/using-experience-apis-and-script-together' },
  csp: { title: 'Configuring CSP with Dynamic Yield', url: 'https://dy.dev/docs/how-to-configure-csp-with-dynamic-yield' },
};

/** DY's page for a standard event, by the name its rows carry. */
const EVENT_DOCS: Array<[RegExp, Doc]> = [
  [/^Add to Cart\b/, { title: 'Add to Cart', url: 'https://dy.dev/docs/add-to-cart' }],
  [/^Remove from Cart\b/, { title: 'Remove from Cart', url: 'https://dy.dev/docs/remove-from-cart' }],
  [/^Sync Cart\b/, { title: 'Sync Cart', url: 'https://dy.dev/docs/sync-cart' }],
  [/^Purchase\b/, { title: 'Purchase', url: 'https://dy.dev/docs/purchase' }],
  [/^Login\b/, { title: 'Login', url: 'https://dy.dev/docs/login' }],
  [/^Signup\b/, { title: 'Signup', url: 'https://dy.dev/docs/signup' }],
  [/^Newsletter\b/, { title: 'Newsletter Subscription', url: 'https://dy.dev/docs/newsletter-subscription' }],
  [/^Identify\b/, { title: 'Identify User', url: 'https://dy.dev/docs/identify-user' }],
  [/^Add to Wishlist\b/, { title: 'Add to Wishlist', url: 'https://dy.dev/docs/wishlist' }],
];

/** The event a row's check is about: "Add to Cart: value" → "Add to Cart". */
const eventOf = (label: string): string | null => (label.includes(': ') ? label.split(': ')[0] : null);

/** DY's doc for the component a check is about. */
export function docFor(page: FindingPage, c: Pick<Check, 'id' | 'label'>): Doc | null {
  if (page === 'setup') return DOC.script;
  if (c.id === 'context.route' || c.id === 'context.route-view') return DOC.spa;
  if (page === 'context') return DOC.context;
  if (page === 'events') {
    const ev = eventOf(c.label);
    if (ev && ev !== 'Page view') return EVENT_DOCS.find(([re]) => re.test(ev))?.[1] ?? DOC.events;
    if (c.id === 'event.sync') return EVENT_DOCS[2][1];
    if (c.id === 'event.order') return EVENT_DOCS[0][1];
    // The page views themselves follow the page context.
    return c.id === 'event.currency' || c.id === 'event.cuidType' ? DOC.events : DOC.context;
  }
  if (page === 'api') return c.id === 'api.consent' ? DOC.consentApi : /engagement|clicks/.test(c.id) ? DOC.engagement : /ids|device|first|cookies/.test(c.id) ? DOC.hybrid : DOC.choose;
  if (page === 'identity') return c.id.startsWith('consent.') ? DOC.consent : DOC.cookies;
  return c.id === 'errors.csp' ? DOC.csp : null;
}

const stop = (t: string): string => (/[.!?]$/.test(t) ? t : `${t}.`);
const tick = (p: string | null): string => (p ? ` on \`${p}\`` : '');

function hostsOf(region: 'EU' | 'US' | null): string[] {
  return (region === 'US' ? ['cdn', 'st', 'rcom'] : ['cdn-eu', 'st-eu', 'rcom-eu']).map((h) => `${h}.dynamicyield.com`);
}

function preconnectCode(region: 'EU' | 'US' | null): Code {
  const hosts = hostsOf(region);
  return { lang: 'html', text: [...hosts.map((h) => `<link rel="preconnect" href="https://${h}">`), ...hosts.map((h) => `<link rel="dns-prefetch" href="https://${h}">`)].join('\n') };
}

const CONSENT_CODE: Code = {
  lang: 'html',
  text: [
    '<script>',
    '  // Above DY’s scripts on every page: the stored choice, false until known',
    '  window.DY = window.DY || {};',
    '  DY.userActiveConsent = { accepted: visitorHasAccepted() };',
    '</script>',
    '<!-- DY’s scripts follow -->',
  ].join('\n'),
};

// ---- Full wording --------------------------------------------------------------------------------

type Full = (f: TicketFacts, c: Check, path: string | null, by: string | null) => TicketWords | null;

const FULL: Record<string, Full> = {
  // DY's scripts on the page twice, or with two section IDs.
  'setup.once': (f, c, path) => {
    if (/^Sections /.test(c.detail)) {
      return {
        outcome: 'send all your data to one DY section',
        business: {
          title: 'Your pages load DY for two different sections',
          fixed: 'Your pages now load DY for one section',
          why: 'DY’s code on your pages names two different sections (DY’s word for a site in its admin). Visits and events are split between them, so neither has the full picture.',
          done: 'every page loads DY’s code for one section.',
          effort: 'small',
        },
        developer: {
          title: 'Use one section ID in both DY scripts',
          effort: 'small',
          why: 'api_dynamic.js and api_static.js each carry the section ID in their URL. With two IDs on a page, DY’s data is split across two sections.',
          expects: '`api_dynamic.js` and `api_static.js` with the same section ID, on every page.',
          docs: DOC.script,
          fix: [{ text: 'Use this website’s section ID in both script URLs, on every template: `/api/<section ID>/api_dynamic.js` and `/api/<section ID>/api_static.js`.' }],
          watch: ['Ask your DY contact which section is the right one before changing it: this check can’t tell which one is production.'],
          where: 'The shared head template, and any tag manager tag or plugin that adds DY’s scripts (search for `api_dynamic.js`).',
          done: [`DevTools › Network, filter on \`dynamicyield.com/api\`${tick(path)}: both scripts’ URLs carry the same section ID.`],
        },
        ai: {
          title: 'Use one section ID in both DY scripts',
          expected: '`api_dynamic.js` and `api_static.js` are rendered with the same section ID on every page.',
          where: 'the head template and its partials; search for `api_dynamic.js`, `api_static.js` and `dynamicyield`.',
          change: [{ text: 'Render both script URLs from one section ID setting.' }],
          humanSteps: ['Confirm with the DY contact which section ID is the right one.'],
          donts: ['Guess the section ID: ask which one is right.'],
          acceptance: ['Every template renders both DY script URLs with the same section ID.'],
        },
      };
    }
    return {
      outcome: 'load DY once on each page',
      business: {
        title: 'DY’s code is on your pages twice',
        fixed: 'DY’s code now loads once on each page',
        why: 'DY’s code is included twice on your pages. Each copy can count the same page view and the same events, so DY’s numbers can come out too high.',
        done: 'each page loads DY’s code once.',
        effort: 'small',
      },
      developer: {
        title: 'Load DY’s scripts once per page: remove the second copy',
        effort: 'small',
        why: 'Every copy of api_dynamic.js and api_static.js that runs can send the page view and the events again, so DY can count them twice.',
        expects: '`api_dynamic.js` and `api_static.js` once each on every page, in the page’s own `<head>`, both with the same section ID.',
        docs: DOC.script,
        fix: [{ text: 'Keep the snippet in the page’s own `<head>` template and remove every other copy: a tag manager tag, a second include in a layout or partial, or a copy a plugin adds.' }],
        watch: ['Check every template before removing a copy: a page that only had the copy you remove would be left without DY.'],
        where: 'The shared head template and its partials; tag manager tags that insert dynamicyield.com scripts; plugins or modules that add DY (search for `api_dynamic.js`).',
        done: [
          `DevTools › Network, filter on \`dynamicyield.com/api\`${tick(path)}: api_dynamic.js and api_static.js each load once per page load.`,
          'In the Console, `document.querySelectorAll(\'script[src*="api_dynamic.js"]\').length` is 1, and the same for `api_static.js`.',
        ],
      },
      ai: {
        title: 'Load DY’s scripts once per page',
        expected: 'each page includes `api_dynamic.js` and `api_static.js` once, in the `<head>`, with one section ID.',
        where: 'the head template and its partials; search for `api_dynamic.js`, `api_static.js` and `dynamicyield`. If a tag manager adds the second copy and that isn’t in this codebase, list its removal as a human step.',
        change: [{ text: 'Remove every include of DY’s scripts except the one in the shared `<head>` template.' }],
        donts: ['Remove the only copy on any template.', 'Add async or defer to the copy that stays.'],
        acceptance: ['Every page template renders `api_dynamic.js` and `api_static.js` exactly once, with the same section ID.'],
      },
    };
  },

  // The preconnect links: missing, or after DY's scripts.
  'setup.preconnect': (f, c, path) => {
    const late = /comes after the scripts/.test(c.detail);
    const code = preconnectCode(f.region);
    const short = hostsOf(f.region).map((h) => h.split('.')[0]);
    return {
      outcome: 'connect to DY earlier',
      business: {
        title: late ? 'Your pages open their connection to DY later than they could' : 'Your pages don’t open their connection to DY early',
        fixed: 'Your pages now open their connection to DY early',
        why: `DY’s snippet starts with a few lines that let the browser connect to DY while the page is still loading. ${late ? 'On your pages they come after DY’s code, too late to help' : 'Your pages don’t have them'}, so DY’s content can arrive a little later on a visitor’s first page.`,
        done: 'those lines sit above DY’s code on every page.',
        effort: 'small',
      },
      developer: {
        title: `${late ? 'Move' : 'Add'} DY’s preconnect links above its scripts`,
        effort: 'small',
        why: 'The preconnect and dns-prefetch links let the browser open its connections to DY before it reaches DY’s scripts. Missing, or placed after the scripts, the first connection to DY starts later.',
        expects: `Preconnect and dns-prefetch links for ${short.join(', ')} in the \`<head>\`, above the page context and DY’s scripts.`,
        docs: DOC.script,
        fix: [{ text: `${late ? 'Move' : 'Add'} these lines right after the opening \`<head>\` tag, above the context and DY’s scripts:`, code }],
        watch: f.sectionId ? [`Section ${f.sectionId} is in DY’s ${f.region === 'US' ? 'US' : 'EU'} data centre, so the hosts are the ones ${f.region === 'US' ? 'without' : 'with'} -eu.`] : [],
        where: 'The shared head template, where DY’s snippet is.',
        done: [`View page source (not Elements)${tick(path)}: the preconnect links for ${short.join(', ')} come before \`api_dynamic.js\`.`],
      },
      ai: {
        title: 'Put DY’s preconnect links above its scripts',
        expected: 'the head template renders `<link rel="preconnect">` and `<link rel="dns-prefetch">` for DY’s three hosts before the page context and DY’s scripts.',
        where: 'the shared head template; search for `dynamicyield.com` and `preconnect`.',
        change: [{ text: 'Render these links right after `<head>`:', code }],
        donts: ['Change the order of the page context and DY’s scripts.', 'Add the hosts of the other data centre.'],
        acceptance: ['In the rendered HTML of every template, the three preconnect links come before `api_dynamic.js`.'],
      },
    };
  },

  // DY's scripts in the body.
  'setup.head': (_f, _c, path) => ({
    outcome: 'make personalisation show cleanly',
    business: {
      title: 'DY’s code sits in the body of your pages, not the head',
      fixed: 'DY’s code now sits in the head of your pages',
      why: 'DY’s code is meant to run before the page shows. Lower in the page it starts later, so visitors can see your original content before DY’s version replaces it.',
      done: 'DY’s code sits in the head of every page.',
      effort: 'small',
    },
    developer: {
      title: 'Move DY’s scripts into the `<head>`',
      effort: 'small',
      why: 'DY’s scripts must run in the `<head>`, after the page context and before the page renders. In the body they run once content has started to show, so experiences can flicker in.',
      expects: 'The snippet in the `<head>` of every page, in this order: preconnect links, the page context, then api_dynamic.js and api_static.js as plain script tags. Anywhere in the head works, and higher is better.',
      docs: DOC.script,
      fix: [{ text: 'Move the context and both script tags from the body into the shared `<head>` template, as high as the site allows, keeping the order: preconnects, context, scripts.' }],
      watch: ['Move the context with the scripts: it must still be set before they run.'],
      where: 'The layout template that renders DY’s snippet (search for `api_dynamic.js`), and the shared head template it moves to.',
      done: [`View page source (not Elements)${tick(path)}: both DY script tags are inside \`<head>\`, after the line that sets \`DY.recommendationContext\`.`],
    },
    ai: {
      title: 'Move DY’s scripts into the `<head>`',
      expected: 'the head template renders the page context, then `api_dynamic.js` and `api_static.js` as plain script tags, inside `<head>`.',
      where: 'the layout template that renders DY’s snippet; search for `api_dynamic.js` and `DY.recommendationContext`.',
      change: [{ text: 'Move the context and both script tags into the shared `<head>` template, keeping their order.' }],
      donts: ['Add async or defer to DY’s script tags.', 'Leave the context in the body.'],
      acceptance: ['In the rendered HTML of every template, `DY.recommendationContext` and both DY script tags are inside `<head>`, in that order.'],
    },
  }),

  // DY.userActiveConsent set after api_static.js ran, or with no true or false by then.
  'consent.timing': (_f, c, path, by) => {
    const seen = /on (\d+) of (\d+) loads?/.exec(c.detail);
    return {
      outcome: 'tell DY the visitor’s cookie choice before it starts',
      business: {
        title: 'DY starts before it knows the visitor’s cookie choice',
        fixed: 'DY now knows the visitor’s cookie choice before it starts',
        why: 'Your site tells DY whether a visitor has accepted cookies, but on some pages DY’s code starts before it is told. Until it is told, DY treats the visitor as not having accepted, so it can leave the start of that page uncounted and unpersonalised, even for visitors who accepted earlier.',
        ...(seen ? { seen: `Seen on ${seen[1]} of ${seen[2]} page loads` } : {}),
        done: 'every page tells DY the visitor’s stored choice before DY’s code runs.',
        effort: 'small',
      },
      developer: {
        title: 'Set DY.userActiveConsent above DY’s scripts on every page',
        ...(seen ? { seen: `Seen on ${seen[1]} of ${seen[2]} page loads` } : {}),
        effort: 'small',
        why: 'With Active Cookie Consent, DY’s script reads `DY.userActiveConsent` when it starts. With no true or false value by then, DY takes the visitor as not having consented until the value is set.',
        expects: '`DY.userActiveConsent = { accepted: true }` or `{ accepted: false }`, set in the `<head>` above DY’s scripts on every page from the choice the consent tool has stored, and updated when the visitor changes it.',
        docs: DOC.consent,
        fix: [{ text: 'Set it in an inline script above DY’s script tags, from the stored choice:', code: CONSENT_CODE }],
        watch: ['A consent tool that loads asynchronously answers too late: read the choice it stored (its cookie or local storage) in the inline script.'],
        where: `The head script that sets \`DY.userActiveConsent\`${by ? ` (set here ${by})` : ''}; the consent tool’s callback, for changes after the page has loaded.`,
        done: [
          `Accept in the banner, then load another page. View page source${tick(path)}: the line that sets \`DY.userActiveConsent\` comes before DY’s script tags.`,
          'DevTools › Network on that page load: DY’s `st` request has no `noConsent=true`.',
        ],
      },
      ai: {
        title: 'Set `DY.userActiveConsent` above DY’s scripts',
        expected: 'every page sets `DY.userActiveConsent` to `{ accepted: true }` or `{ accepted: false }` in the `<head>`, before DY’s scripts, from the stored consent choice.',
        where: 'the head template, above DY’s script tags; search for `userActiveConsent` and the consent tool’s name or cookie.',
        change: [{ text: 'Render this above DY’s script tags, reading the stored choice synchronously:', code: CONSENT_CODE }],
        donts: ['Set it from a callback that runs after DY’s scripts.', 'Default to accepted: true when the choice is unknown.'],
        acceptance: ['In the rendered HTML of every template, `DY.userActiveConsent` is set before `api_dynamic.js` and `api_static.js`.', 'With no stored choice, accepted is false.'],
      },
    };
  },

  // A single-page site changed its URL and the context came late, or never.
  'context.route': (_f, _c, _path, by) => ({
    outcome: 'tell DY about every page change',
    business: {
      title: 'DY isn’t told in time when visitors move between pages',
      fixed: 'DY is now told as visitors move between pages',
      why: 'Your site changes page without a full reload. When it does, DY still holds the previous page’s details for a while, or for good, so the content it picks and the page it counts can belong to the page before.',
      done: 'each page change tells DY about the new page straight away.',
      effort: 'medium',
    },
    developer: {
      title: 'Set the new page context on every route change',
      effort: 'medium',
      why: 'On a site that changes page without reloading, DY counts a new page when the URL or the context changes. When the URL changes and the context follows late, or not at all, DY works with the previous page’s context until then.',
      expects: 'On each route change, `DY.recommendationContext` is replaced with the new page’s type and data as the URL changes, and DY sends one page view for the change.',
      docs: DOC.spa,
      fix: [
        { text: 'In the router’s navigation hook, set the new page’s context in one assignment:', code: { lang: 'js', text: '// On every route change, as the URL changes\nDY.recommendationContext = { type: "CATEGORY", data: ["Women", "Dresses"] };' } },
        { text: 'If the site can’t set it there, ask your DY contact about context detection rules for the section.' },
      ],
      watch: ['Never empty the context between routes: replace it in one step.', 'Type and data must describe the new page. If both stay the same, DY counts no new page.'],
      where: `The router’s navigation hook, or the component that renders each page type (search for \`DY.recommendationContext\`)${by ? `. Here the context was set ${by}` : ''}.`,
      done: [
        'Move between two pages without reloading. In the Console, `DY.recommendationContext` shows the new page’s type and data as soon as the URL has changed.',
        'DevTools › Network, filter on `uia`: one request goes out for the change, and its `ctx` is the new page’s.',
      ],
    },
    ai: {
      title: 'Set the page context on every route change',
      expected: 'on every client-side route change, `DY.recommendationContext` is assigned the new page’s `type` and `data` as the URL changes.',
      where: 'the router’s navigation hook (for example `router.afterEach`, a `useEffect` on the location, or a route guard); search for `recommendationContext`.',
      change: [{ text: 'Assign the new page’s context in the navigation hook, in one assignment per route change.' }],
      donts: ['Empty the context between routes.', 'Set it from a timer or after data has loaded.'],
      acceptance: ['Each route change assigns `DY.recommendationContext` once, with the new page’s type and data.', 'The context is never emptied between routes.'],
    },
  }),

  // The CART context lists other SKUs than DY's cart events.
  'context.cart': (_f, _c, _path, by) => {
    const code: Code = { lang: 'js', text: 'window.DY = window.DY || {};\nDY.recommendationContext = { type: "CART", data: ["SKU123", "SKU234"] }; // every SKU in the cart; [] when empty' };
    return {
      outcome: 'tell DY what is in the basket',
      business: {
        title: 'The basket page tells DY a different basket from the one DY has seen',
        fixed: 'The basket page now tells DY the right basket',
        why: 'On the basket page your site tells DY which products are in the basket. That list didn’t match what DY was told as products were added, so recommendations and messages that depend on the basket can be based on the wrong products.',
        done: 'the basket page lists the same products DY saw being added.',
        effort: 'small to medium',
      },
      developer: {
        title: 'List the cart’s SKUs in the CART context, the same as the cart events',
        effort: 'small to medium',
        why: 'DY learns the cart from two places: the CART page context, whose `data` lists the SKUs, and the cart events (Add to Cart, Remove from Cart, and Sync Cart where the site sends it). When they disagree, campaigns that use the cart work from the wrong products.',
        expects: 'On the cart page, `DY.recommendationContext` has type CART and `data` lists every SKU in the cart, or `[]` for an empty cart: the same SKUs the cart events send and the product feed lists.',
        docs: DOC.context,
        fix: [{ text: 'Build the context’s `data` from the same cart data as the cart events, when the cart page renders:', code }],
        watch: ['Sync Cart is optional. Where the site sends it, build it from the same cart data.', 'Send a Remove from Cart when an item leaves the cart, so DY’s view of the cart follows.'],
        where: `The cart page’s template or component that sets \`DY.recommendationContext\`${by ? ` (set here ${by})` : ''}; the code that sends Add to Cart, Remove from Cart and Sync Cart.`,
        done: [
          'Add two products, then open the cart page. In the Console, `DY.recommendationContext.data` lists both SKUs.',
          'DevTools › Network: the `uia` request’s `ctx` lists the same SKUs as the `cart` of the last Add to Cart (filter on `dpx`).',
        ],
      },
      ai: {
        title: 'List the cart’s SKUs in the CART context',
        expected: 'on the cart page, `DY.recommendationContext` is `{ type: "CART", data: [every SKU in the cart] }`, built from the same cart data as the cart events; `data: []` for an empty cart.',
        where: 'the cart page’s template or component; search for `recommendationContext` and `CART`.',
        change: [{ text: 'Build `data` from the cart model the cart events use:', code }],
        donts: ['List product names or internal IDs: `data` takes the SKUs of the product feed.', 'Add a Sync Cart event to make the two agree: it is optional.'],
        acceptance: ['The cart page’s context lists exactly the SKUs in the cart.', 'An empty cart gives `data: []`.'],
      },
    };
  },

  // Choose and Engagement calls that don't carry the consent the page has.
  'api.consent': (f, c, path) => {
    const none = /sent no user\.active_consent_accepted/.test(c.detail);
    const code: Code = {
      lang: 'json',
      text: ['{', '  "user": {', '    "dyid": "<_dyid>",', '    "dyid_server": "<_dyid_server>",', '    "active_consent_accepted": true', '  }', '}'].join('\n'),
    };
    return {
      outcome: 'tell DY the visitor’s cookie choice in every call',
      business: {
        title: 'Calls to DY’s API don’t carry the visitor’s cookie choice',
        fixed: 'Calls to DY’s API now carry the visitor’s cookie choice',
        why: none
          ? 'Your pages tell DY that the visitor accepted cookies, but the calls your site makes to DY’s API don’t say so. DY treats those calls as coming from a visitor who hasn’t accepted, so it keeps no ID and collects no data from them.'
          : 'Your pages and the calls your site makes to DY’s API tell DY two different cookie choices for the same visitor, so DY treats the visitor one way on the page and another way in the calls.',
        done: 'every call to DY’s API carries the same cookie choice as the page.',
        effort: 'small',
      },
      developer: {
        title: 'Send user.active_consent_accepted in every Choose and Engagement call',
        effort: 'small',
        why: 'With Active Cookie Consent on, DY reads the visitor’s consent from `DY.userActiveConsent` on the page and from `user.active_consent_accepted` in each API call. A call without the field counts as not opted in.',
        expects: '`user.active_consent_accepted` in every Choose and Engagement call, with the value `DY.userActiveConsent.accepted` has on the page at that moment.',
        docs: DOC.consentApi,
        fix: [{ text: 'Read the visitor’s choice from the same place that sets `DY.userActiveConsent`, and send it in the `user` object of every call:', code }],
        watch: ['Send `false` for a visitor who hasn’t accepted or has withdrawn.', 'Calls your server makes to DY need the same field.'],
        where: 'The code that calls DY’s API (search for `dy-api`, `serve/user/choose` and `collect/user/engagement`).',
        done: [`Accept cookies, then load a page${tick(path)}. DevTools › Network, filter on \`dy-api\`: each request body has \`user.active_consent_accepted: true\`.`, 'Withdraw consent and load another page: the calls now send `false`.'],
      },
      ai: {
        title: 'Send user.active_consent_accepted in every Choose and Engagement call',
        expected: 'every Choose and Engagement request body has `user.active_consent_accepted`, a boolean equal to `DY.userActiveConsent.accepted` on the page.',
        where: 'the code that builds the `user` object for DY’s API; search for `dy-api`, `dyid_server` and `serve/user/choose`.',
        change: [{ text: 'Add the field to the shared `user` object, from the consent state the page already has:', code }],
        donts: ['Hard-code `true`.'],
        acceptance: ['Every Choose and Engagement request body carries `user.active_consent_accepted`.', 'Its value follows the visitor’s choice, and changes when the choice changes.'],
      },
    };
  },

  // An event's request failed in the browser: DY has no record of it.
  'event.sent': (f, c, path) => {
    const event = eventOf(c.label) ?? 'An event';
    const reason = /^Not delivered: (.+?)\.?$/.exec(c.detail)?.[1] ?? null;
    return {
      nothing: true,
      outcome: 'get every event to DY',
      business: {
        title: `The ${event} event doesn’t reach DY`,
        fixed: `The ${event} event now reaches DY`,
        why: `Your site sends DY an event called ${event}, but in our check the browser couldn’t deliver it, so DY has no record of it. Reports, audiences and campaigns that use this event miss those visitors.`,
        done: `the ${event} event reaches DY each time it is sent.`,
        effort: 'small',
      },
      developer: {
        title: `Get the ${event} event’s request through to DY`,
        effort: 'small',
        why: `DY receives each event in a \`dpx\` request from the browser. The request for ${event} failed${reason ? ` (\`${reason}\`)` : ''}, so DY received nothing for it.`,
        expects: 'Each event’s `dpx` request completes, with a 2xx status.',
        docs: DOC.events,
        fix: [
          { text: 'Find what stops the request, in this order: the page’s Content Security Policy (`connect-src` must allow DY’s hosts), a consent tool, ad blocker or proxy that blocks or rewrites it, then the page leaving before the request is sent.' },
          { text: 'For an event sent as the visitor leaves the page, send it on the action itself (the click or the submit), not while the page unloads.' },
        ],
        watch: ['An ad blocker in the tester’s own browser fails the same way: check in a clean browser profile first.'],
        where: `The code that sends ${event} (search for \`DY.API('event'\` and the event’s name), and the page’s Content Security Policy.`,
        done: [`Trigger ${event}${tick(path)} with DevTools › Network open and Preserve log on, filtered on \`dpx\`: the request completes with a 2xx status.`],
      },
      ai: {
        title: `Get the ${event} event’s request through to DY`,
        expected: `the \`dpx\` request that carries ${event} completes with a 2xx status each time the event is sent.`,
        where: `the code that sends ${event}; search for \`DY.API('event'\` and the event’s name. Also the Content Security Policy header or meta tag.`,
        change: [{ text: 'If the event is sent while the page unloads, send it on the action that causes it. If the Content Security Policy blocks it, allow DY’s hosts in `connect-src`.' }],
        humanSteps: ['Check in a clean browser profile whether a browser extension blocked the request.'],
      },
    };
  },

  // A request to DY failed or was blocked on the page.
  'errors.failed': (f, c, path) => ({
    nothing: true,
    outcome: 'get every request to DY through',
    business: {
      title: 'Some of your pages’ requests to DY fail',
      fixed: 'Your pages’ requests to DY now go through',
      why: 'DY works through requests the browser makes from your pages: to load its code, record what visitors do, and pick what to show. In our check some of them failed, so on those pages DY missed data or couldn’t personalise.',
      done: 'no request to DY fails or is blocked on your pages.',
      effort: 'small to medium',
    },
    developer: {
      title: 'Stop requests to DY failing or being blocked',
      effort: 'small to medium',
      why: 'A failed or blocked request to DY means its code, a page view, an event or a campaign choice didn’t arrive for that page.',
      expects: 'Every request to DY’s hosts (`*.dynamicyield.com`, `*.dy-api.com`) completes with a 2xx status.',
      docs: DOC.csp,
      fix: [
        { text: 'In DevTools › Network, find the failed request and read its status: `(blocked:csp)` is the page’s Content Security Policy, `(blocked:other)` or `ERR_BLOCKED_BY_CLIENT` is a browser extension, a 4xx or 5xx is DY’s answer to what was sent.' },
        { text: 'For a policy block, allow DY’s hosts in the Content Security Policy. For a 4xx, compare the request with DY’s documentation for that call.' },
      ],
      watch: ['An ad blocker in the tester’s own browser fails the same way: check in a clean browser profile first.'],
      where: 'The page’s Content Security Policy, and anything that blocks or rewrites requests (a proxy, a consent tool, a tag manager).',
      done: [`Load the page${tick(path)} with DevTools › Network open, filtered on \`dynamicyield\` and then \`dy-api\`: no request is red, blocked or failed.`],
    },
    ai: {
      title: 'Stop requests to DY failing or being blocked',
      expected: 'every request to `*.dynamicyield.com` and `*.dy-api.com` completes with a 2xx status.',
      where: 'the Content Security Policy header or meta tag, and any proxy or consent tool configuration.',
      change: [{ text: 'If the Content Security Policy blocks the request, allow DY’s hosts in the directive that blocked it.' }],
      humanSteps: ['Read the failed request’s status in DevTools › Network to learn what blocked it.', 'Check in a clean browser profile whether a browser extension blocked it.'],
    },
  }),
};

// ---- The floor under every other ticket ---------------------------------------------------------------

/** Why a family of checks matters, where its code usually lives, and a check a developer can run. */
function floor(f: TicketFacts, c: Check, path: string | null, by: string | null): TicketWords {
  // A page view's row is about the context it carries, not an event the site sends.
  const named = f.page === 'events' ? eventOf(c.label) : null;
  const event = named === 'Page view' ? null : named;
  const head = c.id.split('.')[0];
  const docs = docFor(f.page, c);
  let why = '';
  let where = '';
  let done = '';
  if (f.page === 'setup') {
    why = 'DY’s scripts must load from the page’s own `<head>`, once, before the page renders. Anything else delays what DY does on the page, or does it twice.';
    where = 'The shared head template, or the tag manager tag that adds DY’s scripts (search for `api_dynamic.js`).';
    done = `View page source (not Elements)${tick(path)} and compare DY’s snippet with DY’s guide: ${lowerLabel(c.label)}.`;
  } else if (f.page === 'context') {
    why = 'The page context tells DY which page the visitor is on. DY uses it to pick campaigns and recommendations for the page, and to count the page view.';
    where = `The template or script that sets \`DY.recommendationContext\`${by ? ` (set here ${by})` : ''}.`;
    done = `Open the page${tick(path)}. In the Console, \`DY.recommendationContext\` shows what DY expects; in Network, the \`uia\` request’s \`ctx\` carries the same.`;
  } else if (f.page === 'events' && !event) {
    why = 'DY counts a page view when its script runs with a page context, and builds its reports and audiences from the events that follow.';
    where = 'The template or script that sets `DY.recommendationContext`, and the code that sends DY’s events.';
    done = `Open the page${tick(path)}. DevTools › Network, filter on \`uia\` and \`dpx\`: the requests show what DY expects (${lowerLabel(c.label)}).`;
  } else if (f.page === 'events') {
    why = `DY builds reports, audiences and recommendations from its events, so each ${event} must match DY’s schema for it.`;
    where = `The code that sends ${event} (search for \`DY.API('event'\` and the event’s name).`;
    done = `Trigger ${event}${tick(path)}. DevTools › Network, filter on \`dpx\`: the request’s \`props\` show ${lowerLabel(c.label.slice(event!.length + 2))} as DY expects.`;
  } else if (f.page === 'api') {
    why = 'DY’s API picks and reports campaigns per visitor and session, so each call must carry the IDs and the consent the page has.';
    where = 'The code that calls DY’s API (search for `dy-api`, `serve/user/choose` and `collect/user/engagement`).';
    done = `DevTools › Network, filter on \`dy-api\`${tick(path)}: the request body shows what DY expects (${lowerLabel(c.label)}).`;
  } else if (head === 'consent') {
    why = 'With Active Cookie Consent, DY stores its cookies and collects data only for visitors whose consent it was told about.';
    where = `The head script that sets \`DY.userActiveConsent\`${by ? ` (set here ${by})` : ''}, and the consent tool’s callback.`;
    done = 'Load a page, then type `DY.userActiveConsent` in the Console: it shows the visitor’s choice, and it was set above DY’s scripts (View page source).';
  } else if (f.page === 'identity') {
    why = '_dyid_server is the server’s copy of _dyid, so DY’s ID outlives the limits browsers such as Safari put on cookies written by JavaScript.';
    where = 'Server middleware for page responses, where other first-party cookies are set.';
    done = 'DevTools › Network, with Preserve log on: the page’s own response sets `_dyid_server` as DY expects. DY advises against checking this in Application › Cookies.';
  } else {
    why = 'A blocked or failed DY request means DY’s code or its data didn’t load on that page.';
    where = 'The page’s Content Security Policy, and anything that blocks or rewrites requests (a proxy, a consent tool, a tag manager).';
    done = `Load the page${tick(path)} with DevTools open: the Console shows no error from dynamicyield.com, and no request to DY is blocked or failed in Network.`;
  }
  return { developer: { why, docs, where, done: [done] }, ai: { where: lowerFirst(where) } };
}

const lowerFirst = (t: string): string => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
/** A check's label inside a sentence: "In the head" → "in the head"; names and code keep their capitals. */
const lowerLabel = (t: string): string => (/^(DY|API|SKU|CUID|Sync|Add|Remove|Purchase|Login|Signup|Secure|SameSite|_)/.test(t) ? t : lowerFirst(t));

/** Where and when a check was first seen, and who set the value: the lines every ticket's "What we saw" ends with. */
export function seenLines(f: TicketFacts, utc = false): string[] {
  // The earliest sighting with a time, else the first with a page.
  const timed = f.same.filter((s) => s.t !== undefined).sort((a, b) => a.t! - b.t!);
  const first = timed[0] ?? f.same.find((s) => s.path) ?? null;
  const by = f.same.map((s) => s.by).find((b) => b) ?? null;
  const out: string[] = [];
  if (first) {
    const at = first.t !== undefined ? ` at ${utc ? `${f.clockUtc(first.t)} UTC` : f.clock(first.t)}` : '';
    if (first.path || at) out.push(`First seen${first.path ? ` on \`${first.path}\`` : ''}${at}.`);
  }
  if (by) out.push(`${f.page === 'identity' ? '`DY.userActiveConsent`' : 'The context'} was set ${by}.`);
  return out;
}

/** The words for a ticket made from one check: full wording where it is written, the floor otherwise. */
export function ticketWords(f: TicketFacts): TicketWords {
  const first = f.same[0];
  const c = first.check;
  const path = f.same.map((s) => s.path).find((p) => p) ?? null;
  const by = f.same.map((s) => s.by).find((b) => b) ?? null;
  const base = floor(f, c, path, by);
  const full = FULL[c.id]?.(f, c, path, by) ?? null;
  if (!full) return base;
  return {
    ...full,
    developer: { ...base.developer, ...full.developer },
    ai: { ...base.ai, ...full.ai },
  };
}

/** Whether a check has full wording of its own. */
export const hasFullWording = (id: string): boolean => id in FULL;

export { stop as sentenceOf };
