// The wording of the fixes the customer's team receives (Share on QA and Home), written once per
// fix with {facts} filled from the log. Drafted in the fixes docs pilot (13 Dec 2026) and not yet
// reviewed: change the words here, not in the renderers. `code` marks inline code; renderers turn
// it into <code> or keep it as Markdown. Every line that depends on the log prints only when the
// log shows it. Pure, so it's tested in Node.

import type { Code, FixItem, FixQuestion } from './fixes.ts';

const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "gtm.js from sgtm.example.com (line 1233)" → "gtm.js served from sgtm.example.com, line 1233". */
function servedText(where: string): string {
  return where.replace(/ from (\S+) \(line (\d+)\)$/, ' served from $1, line $2').replace(/ \(line (\d+)\)$/, ', line $1');
}

/** "gtm.js from sgtm.example.com (line 1233)" → "gtm.js (from sgtm.example.com, line 1233)". */
function writerText(where: string): string {
  const m = /^(\S+)(?: from (\S+))?(?: \(line (\d+)\))?$/.exec(where);
  if (!m) return where;
  const bits = [m[2] ? `from ${m[2]}` : null, m[3] ? `line ${m[3]}` : null].filter(Boolean);
  return bits.length ? `${m[1]} (${bits.join(', ')})` : m[1];
}

// ---- Fix 1: DY's snippet in the page's own <head> ----------------------------------------------

export interface SnippetFacts {
  /** "Google Tag Manager", or "another script" when no tag manager is known. */
  managerName: string;
  /** "GTM-ABC1234", when the tag manager's URL names it. */
  container: string | null;
  /** The code that added the scripts: "gtm.js from sgtm.example.com (line 1233)". */
  where: string | null;
  /** async or defer on the tags, or async because a script added them. */
  loose: string[];
  /** Loads where a script added DY's scripts, of the loads with DY's scripts. */
  loads: number;
  of: number;
  pages: string[];
  /** The same tag manager sets the page context. */
  contextByManager: boolean;
  /** Contexts the pages set, newest of each path, for the example and the AI table. */
  contexts: Array<{ path: string; json: string | null }>;
  /** A SKU the cart's context sends as a number (event.data differs on CART). */
  skuNumber: string | null;
  sectionId: string | null;
  region: 'EU' | 'US' | null;
  preconnectNote: string | null;
}

function snippetCode(f: SnippetFacts): Code {
  const eu = f.region !== 'US';
  const hosts = eu ? ['cdn-eu', 'st-eu', 'rcom-eu'] : ['cdn', 'st', 'rcom'];
  const home = f.contexts.find((c) => c.json?.includes('"HOMEPAGE"'))?.json ?? '{"type":"HOMEPAGE","data":[""]}';
  const ctx = home.replace(/"(\w+)":/g, '$1: ').replace(/,(?=\S)/g, ', ').replace(/^\{/, '{ ').replace(/\}$/, ' }');
  const section = f.sectionId ?? 'SECTION_ID';
  return {
    lang: 'html',
    text: [
      ...hosts.map((h) => `<link rel="preconnect" href="https://${h}.dynamicyield.com">`),
      ...hosts.map((h) => `<link rel="dns-prefetch" href="https://${h}.dynamicyield.com">`),
      '<script>',
      '  window.DY = window.DY || {};',
      `  // The template fills type and data for each page${f.contextByManager ? `, as ${f.managerName} does today` : ''}`,
      `  DY.recommendationContext = ${ctx};`,
      '</script>',
      `<script src="https://${hosts[0]}.dynamicyield.com/api/${section}/api_dynamic.js"></script>`,
      `<script src="https://${hosts[0]}.dynamicyield.com/api/${section}/api_static.js"></script>`,
    ].join('\n'),
  };
}

export function snippetFix(f: SnippetFacts, checks: string[]): Omit<FixItem, 'page'> {
  const tm = `${f.managerName}${f.container ? ` container ${f.container}` : ''}`;
  const tmShort = f.container ?? f.managerName;
  const every = f.loads === f.of;
  const looseText = f.loose.length ? ` with ${list(f.loose)}` : '';
  const saw = [
    `On ${every ? `every load (${f.loads} of ${f.of})` : `${f.loads} of ${f.of} page loads`}, ${tm}${f.where ? ` (${servedText(f.where)})` : ''} inserted api_dynamic.js and api_static.js${looseText}.`,
  ];
  const ctxExample = f.contexts.find((c) => c.json);
  if (f.contextByManager && ctxExample) saw.push(`The same ${f.managerName} code sets the page context, for example \`${ctxExample.json}\` on \`${ctxExample.path}\`.`);
  if (f.preconnectNote) saw.push(f.preconnectNote);
  if (f.pages.length) {
    // Each path once, in the order first seen, with its count when it loaded more than once.
    const counts = new Map<string, number>();
    for (const p of f.pages) counts.set(p, (counts.get(p) ?? 0) + 1);
    const paths = [...counts].map(([p, k]) => `\`${p}\`${k > 1 ? ` (${k} loads)` : ''}`);
    saw.push(`Pages: ${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ` and ${plural(paths.length - 5, 'more page')}` : ''}.`);
  }
  const watch: string[] = [];
  if (f.contextByManager) watch.push(`Move the context with the scripts. If only the scripts move, they run before ${f.managerName} sets the context, and "Context set before the scripts run" fails.`);
  if (f.skuNumber) watch.push(`Send SKUs as strings: today the basket's context sends \`${f.skuNumber}\` as a number.`);
  const effort = f.contextByManager ? 'medium' : 'small';
  const who = `Web developers${/tag manager|GTM|Tealium|Adobe|Commanders|Ensighten|Google tag/i.test(f.managerName) ? ` and the ${f.managerName === 'Google Tag Manager' ? 'GTM' : 'tag manager'} admin` : ''}`;
  return {
    id: 'snippet',
    checks,
    group: 'Showing personalisation',
    outcome: 'make personalisation show cleanly',
    business: {
      title: `DY is loaded through ${/tag manager/i.test(f.managerName) ? 'your tag manager' : 'another script'}, not the page itself`,
      why: "Visitors can see your original content flash before DY's version replaces it. DY also warns that loading this way can change which test variation a visitor sees, which makes test results less reliable.",
      seen: every ? `Seen on every page (${f.loads} of ${f.of} loads)` : `Seen on ${f.loads} of ${f.of} page loads`,
      who: `Fixed by your web developers${who.includes('admin') ? ' and tag manager admin' : ''}`,
      done: `DY's code sits at the top of every page's \`<head>\`${/tag manager/i.test(f.managerName) ? ' and the tag manager no longer adds it' : ' and no script adds it'}.`,
      effort,
    },
    developer: {
      title: `Load DY's snippet in the page's \`<head>\`, not through ${f.managerName}`,
      seen: `Seen on ${f.loads} of ${f.of} page loads`,
      who,
      effort,
      why: `DY's scripts must run synchronously in \`<head>\`, after the page context and before the page renders. Added by ${/tag manager/i.test(f.managerName) ? 'a tag manager' : 'a script'}, they run async and late: experiences flicker in, and DY warns that variation assignment can behave unexpectedly.`,
      saw,
      evidence: null,
      sawAfter: null,
      expects: 'The snippet immediately after the opening `<head>` tag on every page, in this order: preconnect links, the page context, then api_dynamic.js and api_static.js as plain script tags. Not async, and not through a tag manager.',
      docs: { title: 'Implement the Script', url: 'https://dy.dev/docs/implement-script' },
      fix: [
        { text: '1. Right after `<head>` in the shared head template, add:', code: snippetCode(f) },
        ...(f.preconnectNote ? [{ text: '2. Remove the old preconnect links from the end of `<head>`.' }] : []),
        { text: `${f.preconnectNote ? 3 : 2}. In the same release, remove the DY tag (scripts${f.contextByManager ? ' and context' : ''}) from ${tmShort}, or DY loads twice.` },
      ],
      watch,
      where: `The shared layout or head template. In ${tmShort}, the tag that inserts dynamicyield.com scripts${f.contextByManager ? ' and sets `DY.recommendationContext`' : ''}${f.where ? ` (${servedText(f.where)})` : ''}.`,
      done: [
        'View page source (not Elements): the snippet comes right after `<head>`, and neither DY script has async or defer.',
        `Network: api_dynamic.js and api_static.js load once per page, and the initiator is the document, not ${f.where?.split(' ')[0] ?? 'another script'}.`,
        'Atomiser: Setup › "In the page\'s HTML" and "Plain script tags" are OK on every load. "Each script once" and "Context set before the scripts run" stay OK.',
      ],
    },
    ai: {
      title: "Put DY's snippet in the page `<head>`",
      evidence: [
        `On ${f.loads} of ${f.of} page loads, ${tm}${f.where ? ` (${servedText(f.where)})` : ''} inserted \`api_dynamic.js\` and \`api_static.js\`${looseText}.`,
        ...(f.contextByManager ? [`The same ${f.managerName} code sets the page context.`] : []),
        ...(f.preconnectNote ? [f.preconnectNote] : []),
      ],
      table: f.contexts.length ? { head: ['Page', `Context set${f.contextByManager ? ` by ${f.managerName}` : ''}`], rows: f.contexts.map((c) => [`\`${c.path}\``, c.json ? `\`${c.json}\`` : 'none set']) } : null,
      evidenceCode: null,
      expected: 'rule 1, on every page.',
      where: `the template or layout that renders \`<head>\` for every page. Search for \`dynamicyield\`, \`preconnect\`, \`recommendationContext\`${f.container ? `, \`${f.container}\`` : ''} and \`${/Google/.test(f.managerName) ? 'googletagmanager' : 'tag manager'}\`. For the context's data, look where product, category and basket pages get their SKUs and category path.`,
      change: [
        { text: '1. Right after `<head>`, add:', code: { ...snippetCode(f), text: snippetCode(f).text.replace(/\n {2}\/\/ The template.*$/m, '') } },
        { text: '2. Fill the context for each page type, with the same values as the table: HOMEPAGE with `[""]`, CATEGORY with the category path from the top level down, PRODUCT with the SKU shown, CART with the SKUs in the basket, all as strings. Use OTHER for pages that don\'t fit, such as login and account pages.' },
        ...(f.preconnectNote ? [{ text: '3. Remove the old preconnect links from the end of `<head>`.' }] : []),
      ],
      humanSteps: [`Remove the DY tag (scripts${f.contextByManager ? ' and context' : ''}) from ${tm} in the same release, or DY loads twice.`],
      donts: [],
      acceptance: [
        "On every page type, the server-rendered HTML has the snippet right after `<head>`, in rule 1's order.",
        'Neither DY script tag has `async` or `defer`.',
        ...(f.contexts.length ? ['The context\'s type and data match the table above, with every SKU as a string.'] : []),
        'Nothing else in this codebase adds DY\'s scripts.',
      ],
    },
  };
}

// ---- Fix 2: the Add to Cart value -------------------------------------------------------------

export interface ValueFacts {
  /** Clock time it was sent, already formatted (local for people, UTC for the AI file). */
  at: string;
  atUtc: string;
  path: string;
  props: string | null;
  sent: string;
  price: string | null;
  quantity: string | null;
  expected: string | null;
  currency: string | null;
  productId: string | null;
  count: number;
  of: number;
  /** "£25.99", for the business reader. */
  money: string | null;
}

export function valueFix(f: ValueFacts): Omit<FixItem, 'page'> {
  const only = f.count === 1 && f.of === 1;
  const seen = only ? 'Seen on the only Add to Cart in the run' : `Seen on ${f.count} of ${f.of} Add to Cart events`;
  const diff: Code = {
    lang: 'diff',
    text: [
      ' DY.API("event", {',
      '   name: "Add to Cart",',
      '   properties: {',
      '     dyType: "add-to-cart-v1",',
      `-    value: ${f.sent},`,
      `+    value: unitPrice * quantity,   // ${f.expected ? `${f.expected} here: ` : ''}a number, not a string`,
      ...(f.currency ? [`     currency: "${f.currency}",`] : []),
      ...(f.productId ? [`     productId: "${f.productId}",`] : []),
      ...(f.quantity ? [`     quantity: ${f.quantity},`] : []),
      '     cart: cartLines',
      '   }',
      ' });',
    ].join('\n'),
  };
  const math = f.price && f.quantity && f.expected ? `, here ${f.price} × ${f.quantity} = ${f.expected}` : '';
  return {
    id: 'add-to-cart-value',
    checks: ['event.value'],
    group: 'Basket and revenue data',
    outcome: 'complete your basket data',
    business: {
      title: 'Basket adds reach DY without their value',
      why: `DY learns which product was added, but not what it was worth${f.money ? ` (${f.money} here)` : ''}. Anything in DY that relies on the value of basket adds misses these events.`,
      seen: only ? 'Seen on the only basket add in this check' : `Seen on ${f.count} of ${f.of} basket adds`,
      who: 'Fixed by your web developers',
      done: 'every basket add sent to DY carries price × quantity.',
      effort: 'small',
    },
    developer: {
      title: 'Add to Cart: send value (price × quantity) as a number',
      seen,
      who: 'Web developers',
      effort: 'small',
      why: "add-to-cart-v1 needs value, the total of the items added. Without it, DY's basket data is incomplete.",
      saw: [`The dpx request at ${f.at} from \`${f.path}\` sent these props:`],
      evidence: f.props ? { lang: 'json', text: f.props } : null,
      sawAfter: f.price ? "The event's own cart line has the price, so the value is there when the event is built." : null,
      expects: `value is a number: the total value of the items added only${math}.`,
      docs: { title: 'Add to Cart', url: 'https://dy.dev/docs/add-to-cart' },
      fix: [{ code: diff }],
      watch: [],
      where: 'Where `DY.API("event", …)` sends "Add to Cart": the add-to-basket handler, or a tag manager tag that reads the data layer. Search for `add-to-cart-v1`.',
      done: [
        `Add a product to the basket. In Network, filter on dpx: the Add to Cart request's props has \`"value": ${f.expected ?? 'price × quantity'}\`, a number without quotes.`,
        "Atomiser: Events › Add to Cart › value is OK, and QA's Product step passes.",
      ],
    },
    ai: {
      title: 'Send the Add to Cart value',
      evidence: [`the Add to Cart sent at ${f.atUtc} from \`${f.path}\` had these properties:`],
      table: null,
      evidenceCode: f.props ? { lang: 'json', text: f.props.replace(/\n\s*/g, '').replace(/,\s*/g, ',').replace(/:\s+/g, ':') } : null,
      expected: `\`properties.value\` is a JSON number: unit price × quantity of the items added in this event, not the whole basket.${f.expected ? ` Here, ${f.expected}.` : ''}`,
      where: 'search for `add-to-cart-v1`, `"Add to Cart"` and `DY.API(`, and the add-to-basket handler. If the DY event is built by a tag manager tag rather than in this codebase, find the `dataLayer.push` for the add to basket and make sure it carries the unit price and quantity, then list the tag change as a human step.',
      change: [],
      humanSteps: [],
      donts: [],
      acceptance: [
        'Every Add to Cart sent to DY has `value` = unit price × quantity added, as a number.',
        'Adding 2 of an item sends twice the unit price.',
        '`dyType`, `productId` (a string), `quantity`, `currency` and `cart` are unchanged.',
      ],
    },
  };
}

// ---- Fix 3: _dyid_server from the server, on the root domain, with consent ----------------------

export interface ServerCookieFacts {
  /** "gtm.js from sgtm.example.com (line 1233)", or null when it was a Set-Cookie of another host. */
  writer: string | null;
  /** The writer is a tag manager's script, or a host other than the site's. */
  writerOutside: boolean;
  at: number | null;
  /** The cookie now has no Domain: only this host reads it. */
  hostOnly: boolean;
  host: string;
  root: string;
  maxAge: number | null;
  setLoads: number;
  ofLoads: number;
  /** What happened after opting out, when identity.opt-out differs. */
  optOut: string | null;
  /** What's already as DY expects: "it matches _dyid, is Secure, …". */
  right: string[];
  /** The tag manager container to clean up, when the writer is one. */
  container: string | null;
  scope: boolean;
  consent: boolean;
}

export function serverCookieFix(f: ServerCookieFacts, checks: string[]): Omit<FixItem, 'page'> {
  const age = f.maxAge ?? 31536000;
  const saw = [
    `${f.writer ? writerText(f.writer) : 'A script'} writes it with document.cookie${f.at !== null ? `, ${Math.round(f.at)} ms into the load` : ''}, not with a Set-Cookie header.`,
  ];
  if (f.hostOnly) saw.push(`There's no Domain, so only ${f.host} can read it.`);
  if (f.optOut) saw.push(f.optOut);
  if (f.right.length) saw.push(`Already right: ${list(f.right)}.`);
  const watch: string[] = [];
  if (f.hostOnly) watch.push('Expire the old cookie that has no Domain in the same release (`_dyid_server=; Max-Age=0; Path=/`, with no Domain), or the browser keeps two.');
  if (f.writerOutside) watch.push("Setting it from a server-side tag manager or another host only helps if that server answers from the same IP range as the site. Safari 16.4 and later caps the rest at 7 days.");
  const cleanup = f.container ? `Then remove the code in ${f.container} that writes _dyid_server.` : f.writer ? `Then stop ${f.writer.split(' ')[0]} writing it.` : null;
  const extra = f.scope && f.consent
    ? ` The copy also only works on ${f.host}, and it was briefly written for a visitor who had just opted out.`
    : f.scope
      ? ` The copy also only works on ${f.host}.`
      : f.consent
        ? ' The copy was also briefly written for a visitor who had just opted out.'
        : '';
  return {
    id: 'dyid-server',
    checks,
    group: 'Recognising returning visitors',
    outcome: 'keep returning Safari visitors recognised',
    business: {
      title: 'Returning Safari visitors look new to DY after 7 days',
      why: `DY recognises returning visitors by an ID cookie, and your site keeps a backup copy of it. On your site a script writes that copy, and Safari deletes cookies written by scripts after 7 days. Safari visitors, including on iPhone, who return after a week look new: their history, test groups and personalisation start again.${extra}`,
      seen: f.setLoads === f.ofLoads ? `Seen on every page load that set it (${f.setLoads} of ${f.ofLoads})` : `Seen on ${f.setLoads} of ${f.ofLoads} page loads that set it`,
      who: 'Fixed by your back-end developers',
      done: `your server sets the copy${f.scope ? `, across ${f.root}` : ''}${f.consent ? ', only for visitors who consent' : ''}.`,
      effort: 'medium',
    },
    developer: {
      title: `Set _dyid_server in the server's Set-Cookie header${f.scope ? ', on the root domain' : ''}${f.consent ? ', only with consent' : ''}`,
      seen: `Seen on ${f.setLoads} of ${f.ofLoads} loads that set it`,
      who: `Back-end developers${f.container ? ' and the tag manager admin' : ''}`,
      effort: 'medium',
      why: "_dyid_server is the server's copy of _dyid, so DY's ID outlives Safari's 7-day cap on cookies written by JavaScript. Written by a script, it gets that cap: returning Safari visitors become new visitors after 7 days.",
      saw,
      evidence: null,
      sawAfter: null,
      expects: `The backend serving the site sets _dyid_server in a Set-Cookie response header whenever the request has _dyid: same value, 1 year, Domain=.${f.root}, Path=/, Secure. With Active Cookie Consent, wait for consent, or cookies get written for visitors who opted out.`,
      docs: { title: 'Server-Side Cookies', url: 'https://dy.dev/docs/third-party-cookies-expiration' },
      fix: [
        { text: "(Node.js with Express shown; DY's page also has PHP, Python and cURL versions)" },
        {
          code: {
            lang: 'js',
            text: [
              `// On every page response, from the server that serves ${f.host}`,
              'app.use((req, res, next) => {',
              '  const dyid = req.cookies._dyid;                    // needs cookie-parser',
              `  const opts = { domain: '.${f.root}', path: '/', secure: true };`,
              '  if (!hasDyConsent(req)) {',
              "    res.clearCookie('_dyid_server', opts);           // no consent, or withdrawn",
              '  } else if (dyid) {',
              `    res.cookie('_dyid_server', dyid, { ...opts, maxAge: ${age} * 1000 }); // about 1 year, in ms`,
              '  }',
              '  next();',
              '});',
            ].join('\n'),
          },
        },
        ...(cleanup ? [{ text: cleanup }] : []),
      ],
      watch,
      where: `Server middleware for page responses, where other first-party cookies are set; the consent check${f.writer ? `; ${f.container ? `in ${f.container}, ` : ''}the code that writes _dyid_server (${writerText(f.writer)})` : ''}.`,
      done: [
        `In Network, for a consenting visitor who has _dyid, the page's own response has \`set-cookie: _dyid_server=<same as _dyid>; Domain=.${f.root}; Path=/; Secure\` with about a year to run. DY advises against checking this in Application › Cookies.`,
        ...(f.consent ? ['After opting out, no response sets it, and the next response removes it.'] : []),
        `Atomiser: Identity › "Set by the server"${f.scope ? ', "Domain and path"' : ''}${f.consent ? ' and "Removed on opt-out"' : ''} are OK, and QA's Identity${f.consent ? ' and Consent steps pass' : ' step passes'}.`,
      ],
    },
    ai: {
      title: 'Set `_dyid_server` from the server',
      evidence: [
        `${f.writer ? writerText(f.writer) : 'A script'} writes \`_dyid_server\` with \`document.cookie\`${f.at !== null ? `, ${Math.round(f.at)} ms into the load` : ''}. No server response sets it.`,
        ...(f.hostOnly ? [`It has no Domain, so only ${f.host} can read it.`] : []),
        ...(f.optOut ? ['On the first load after the visitor opted out, it was written again before the page set consent to false.'] : []),
      ],
      table: null,
      evidenceCode: null,
      expected: `the server that renders the site's pages sets it in a \`Set-Cookie\` response header on every page response, for consenting visitors whose request has \`_dyid\`: \`_dyid_server=<value of _dyid>; Max-Age=${age}; Domain=.${f.root}; Path=/; Secure\`. When the visitor hasn't consented, or withdraws consent, the response expires it.`,
      where: 'server middleware or the base controller for page responses, where other first-party cookies are set. Search for `Set-Cookie`, `res.cookie`, `setcookie`, `cookies.set` and `_dyid`. For consent, search for the consent tool\'s name or cookie, or `consent`.',
      change: [
        { text: '1. Add the cookie logic above to page responses (not to API or asset responses).' },
        ...(f.hostOnly ? [{ text: '2. In the same release, expire the old cookie that has no Domain, once: `Set-Cookie: _dyid_server=; Max-Age=0; Path=/` with no Domain attribute.' }] : []),
      ],
      humanSteps: f.writer ? [`Remove the code${f.container ? ` in ${f.container}` : ''} that writes \`_dyid_server\` (${writerText(f.writer)}).`] : [],
      donts: [
        'Write `_dyid_server` from browser JavaScript.',
        ...(f.writerOutside ? [`Set it from a separate server, such as a server-side tag manager, unless that server answers from the same IP range as ${f.host}. Safari 16.4 and later caps those cookies at 7 days too.`] : []),
        'Write `_dyid` or `_dyjsession`.',
      ],
      acceptance: [
        `A page response for a consenting visitor whose request has \`_dyid\` sets \`_dyid_server\` to the same value, with Max-Age ${age}, Domain=.${f.root}, Path=/ and Secure.`,
        'A consenting visitor without `_dyid` gets no `_dyid_server`.',
        'A visitor who hasn\'t consented never gets it, and an existing one is expired.',
        'Tests cover those three cases.',
      ],
    },
  };
}

// ---- The question: which DY calls run on the customer's server -----------------------------------

export interface ServerCallFacts {
  decisions: number;
  products: number;
  endpoint: string | null;
  clicks: number | null;
}

export function serverQuestion(f: ServerCallFacts, checks: string[]): FixQuestion {
  const from = f.endpoint ? ` from \`${f.endpoint}\`` : '';
  const clicks = f.clicks !== null ? ` None of ${f.clicks} clicks sent CLICK or SLOT_CLICK from the browser.` : '';
  return {
    id: 'server-calls',
    checks,
    title: 'Which calls to DY does your server make?',
    business: `Some recommendations on your site are chosen by your own server (${f.decisions} on this visit). Does it also tell DY when visitors click them? Without those clicks, DY can't measure or optimise those recommendations.`,
    developer: [
      `What we saw: the pages held ${plural(f.decisions, 'Choose decision')} (${plural(f.products, 'product')}) in the answer${from} that no Choose in the browser returned.${clicks}`,
      'Please confirm: which calls run on the server (Choose, events, engagement)? Does the server report SLOT_CLICK or CLICK when a visitor clicks what it served? Does every call pass dyid, dyid_server and the session (dy) from the visitor\'s cookies?',
      `${list(checks)} stay unknown until this is answered.`,
    ],
    ai: `The pages held ${plural(f.decisions, 'Choose decision')} (${plural(f.products, 'product')}) in the answer${from} that no Choose in the browser returned, so a server calls DY's Choose.${clicks} If that server code is in this codebase, report what you find: whether each call passes \`dyid\`, \`dyid_server\` and the session (\`dy\`) from the visitor's cookies, and whether clicks on what it served are reported with SLOT_CLICK or CLICK. Don't change it until a human confirms.`,
    ask: 'Which DY calls does the server make? Does each pass dyid, dyid_server and dy, and are clicks on what it served reported with SLOT_CLICK or CLICK?',
  };
}

// ---- What's working, and the summary -------------------------------------------------------------

export const WORKING = {
  loaded: (n: number) => `DY's scripts loaded on all ${n} page loads.`,
  types: (names: string[]) => `${names.length >= 4 ? 'Every page type' : `${list(names).replace(/^./, (c) => c.toUpperCase())} pages`} tell${names.length >= 4 ? 's' : ''} DY what kind of page ${names.length === 1 && names.length < 4 ? 'it is' : 'they are'}, before DY starts.`,
  consent: "Your consent choice reaches DY before it starts, and DY's script only stored its cookies with consent.",
  basket: 'Basket adds carry the right product, quantity and currency.',
  ids: "Returning visitors' IDs match on every page: _dyid_server is the same as _dyid.",
};

/** One sentence per fix count: "Three fixes will a, b and c. There is also one question for your team." */
export function summaryText(installed: string | null, outcomes: string[], fixes: number, questions: number): string {
  const words = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  const count = (n: number) => words[n] ?? String(n);
  const parts: string[] = [];
  if (installed) parts.push(installed);
  if (!fixes) parts.push('Nothing in this check needs fixing.');
  else if (outcomes.length) parts.push(`${count(fixes)} ${fixes === 1 ? 'fix' : 'fixes'} will ${list(outcomes)}.`);
  else parts.push(`${count(fixes)} ${fixes === 1 ? 'fix is' : 'fixes are'} listed below.`);
  if (questions) parts.push(`There ${questions === 1 ? 'is' : 'are'} also ${count(questions).toLowerCase()} ${questions === 1 ? 'question' : 'questions'} for your team.`);
  return parts.join(' ');
}

/** The outcome a fix of another check gives, by where the check lives, for the summary. */
export const OUTCOME_OF_PAGE: Record<string, string> = {
  setup: 'load DY correctly',
  context: 'tell DY about every page',
  events: 'complete the events DY gets',
  api: 'complete the data your server sends DY',
  identity: 'keep visitors recognised',
  errors: "let DY's files load",
};

export const GROUP_OF_PAGE: Record<string, string> = {
  setup: 'Loading DY',
  context: 'Telling DY about each page',
  events: 'Events DY receives',
  api: 'Calls from your server',
  identity: 'Recognising returning visitors',
  errors: "DY's files on your pages",
};
