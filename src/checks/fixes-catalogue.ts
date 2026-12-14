// The wording of the fixes the customer's team receives (Share on QA and Home), written once per
// fix with {facts} filled from the log. Drafted in the fixes docs pilot (13 Dec 2026) and not yet
// reviewed: change the words here, not in the renderers. `code` marks inline code; renderers turn
// it into <code> or keep it as Markdown. Every line that depends on the log prints only when the
// log shows it. Pure, so it's tested in Node.

import type { Code, FixItem, FixQuestion } from './fixes.ts';
import type { QaStepId } from './qa.ts';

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
  const effort = f.contextByManager ? 'medium' : 'small';
  const who = `Web developers${/tag manager|GTM|Tealium|Adobe|Commanders|Ensighten|Google tag/i.test(f.managerName) ? ` and the ${f.managerName === 'Google Tag Manager' ? 'GTM' : 'tag manager'} admin` : ''}`;
  return {
    id: 'snippet',
    checks,
    group: 'Showing personalisation',
    outcome: 'make personalisation show cleanly',
    business: {
      title: `DY is loaded through ${/tag manager/i.test(f.managerName) ? 'your tag manager' : 'another script'}, not the page itself`,
      fixed: 'DY now loads from the page itself',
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
      fixed: 'Basket adds now reach DY with their value',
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

// ---- SKUs sent as numbers in a page context's data ------------------------------------------------

export interface SkuFacts {
  /** The context type, such as CART, and the pages it was seen on. */
  type: string;
  paths: string[];
  /** One SKU sent as a number, as sent: 100245. */
  sku: string;
  /** The context as the page set it, compact JSON. */
  json: string | null;
  /** The tag manager that set it, such as "Google Tag Manager (GTM-ABC1234)". */
  manager: string | null;
  loads: number;
  /** The snippet fix's ticket title, when that fix moves the context into the template. */
  snippet: string | null;
}

const PAGE_WORD: Record<string, string> = { CART: 'basket page', PRODUCT: 'product pages', CATEGORY: 'category pages', HOMEPAGE: 'home page', OTHER: 'pages' };

export function skuFix(f: SkuFacts, checks: string[]): Omit<FixItem, 'page'> {
  const word = PAGE_WORD[f.type] ?? `${f.type} pages`;
  const pages = list(f.paths.map((p) => `\`${p}\``));
  const cart = f.type === 'CART';
  const before = f.json ?? `{"type":"${f.type}","data":[${f.sku}]}`;
  const after = before.replace(/"data":\[([^\]]*)\]/, (_m, inner: string) => `"data":[${inner.split(',').map((x) => (/^-?\d+(\.\d+)?$/.test(x.trim()) ? `"${x.trim()}"` : x)).join(',')}]`);
  const js = (j: string) => j.replace(/"(\w+)":/g, '$1: ').replace(/,(?=\S)/g, ', ').replace(/^\{/, '{ ').replace(/\}$/, ' }');
  const managerName = f.manager?.replace(/ \(.*\)$/, '') ?? null;
  const tagManagerStep = `In ${f.manager}, make the rule that sets the ${f.type} context send each SKU as a string.`;
  // Named by its title, never its number: the account manager's priorities re-order the list.
  const withSnippet = f.snippet ? `If the fix “${f.snippet}” moves the context into the page template, send the SKUs as strings there.` : null;
  const watch = [
    withSnippet,
    cart ? 'An empty basket sends `data: []`.' : null,
  ].filter((x): x is string => !!x);
  return {
    id: 'skus-as-numbers',
    checks,
    ...(withSnippet ? { refs: [{ fix: 'snippet', line: withSnippet, ...(f.manager ? { alone: [tagManagerStep] } : {}) }] } : {}),
    group: 'Telling DY about each page',
    outcome: cart ? 'tell DY what is in the basket' : 'tell DY which products are on the page',
    business: {
      title: `The ${word} send${f.type === 'CART' || f.type === 'HOMEPAGE' ? 's' : ''} product codes to DY as numbers`,
      fixed: `The ${word} now send${f.type === 'CART' || f.type === 'HOMEPAGE' ? 's' : ''} product codes to DY as text`,
      why: `${cart ? 'On the basket page, your site tells DY which products are in the basket' : `On the ${word}, your site tells DY which products the page shows`}, so recommendations can build on them. It sends the product codes as numbers (${f.sku}), where DY expects them as text that matches your product feed.`,
      seen: `Seen on ${plural(f.loads, 'page load')} (${list(f.paths)})`,
      who: f.manager ? 'Fixed by your web developers, or your tag manager admin' : 'Fixed by your web developers',
      done: `the ${word} send${f.type === 'CART' || f.type === 'HOMEPAGE' ? 's' : ''} each product code as text, as in your product feed.`,
      effort: 'small',
    },
    developer: {
      title: `${f.type} context: send each SKU in data as a string`,
      seen: `Seen on ${plural(f.loads, 'page load')}`,
      who: f.manager ? 'Web developers, or the tag manager admin while the tag manager sets the context' : 'Web developers',
      effort: 'small',
      why: `The ${f.type} context's data lists the SKUs ${cart ? 'in the basket' : 'on the page'}, and they must match the SKUs in the product feed. DY's examples send them as strings.`,
      saw: [`On ${pages}${f.manager ? `, ${f.manager} set the context` : ', the page set the context'}:`],
      evidence: { lang: 'json', text: before },
      sawAfter: `\`${f.sku}\` is a number.`,
      expects: `\`data\` is an array of SKU strings, the same as in the product feed${cart ? ", and `[]` when the basket is empty" : ''}.`,
      docs: { title: 'Page Context for Web', url: 'https://dy.dev/docs/page-context' },
      fix: [
        {
          code: {
            lang: 'diff',
            text: [`- DY.recommendationContext = ${js(before)};`, `+ DY.recommendationContext = ${js(after)};`].join('\n'),
          },
        },
        { text: cart ? 'Build data with `String(sku)` for each basket line.' : 'Build data with `String(sku)`.' },
      ],
      watch,
      where: `Where \`DY.recommendationContext\` is set on ${pages}${f.manager ? `; in ${f.manager}, the rule that sets it there` : ''}.`,
      done: [
        `Open \`${f.paths[0]}\`${cart ? ' with a product in the basket' : ''}. In Network, filter on uia: the request's ctx has \`"data":[${JSON.stringify(f.sku)}]\`, each SKU in quotes.`,
      ],
    },
    ai: {
      title: `Send the ${f.type} context's SKUs as strings`,
      evidence: [`on ${pages} the context was set${managerName ? ` by ${managerName}` : ''} as:`],
      table: null,
      evidenceCode: { lang: 'json', text: before },
      expected: `\`DY.recommendationContext.data\` on ${f.type} pages is an array of SKU strings that match the product feed${cart ? ' (`[]` for an empty basket)' : ''}. Here: \`${after.match(/"data":\[[^\]]*\]/)?.[0] ?? `"data":["${f.sku}"]`}\`.`,
      where: `the code that sets \`DY.recommendationContext\` on ${pages}${managerName ? `. If ${managerName} sets it and that isn't in this codebase, list the change as a human step` : ''}.`,
      change: [{ text: 'Convert each SKU with `String(sku)` when building `data`.' }],
      humanSteps: f.manager && !f.snippet ? [tagManagerStep] : [],
      donts: ['Don’t change the SKUs themselves: only their type.'],
      acceptance: [`Every ${f.type} context sends \`data\` as strings only.`, 'The values are unchanged: the same SKUs, in quotes.'],
    },
  };
}

// ---- Fix 3: _dyid_server, one ticket for whatever its checks find -----------------------------------
// The cookie's attributes are one change in one place (the Set-Cookie header the site's server
// sends), so every finding about it shares a ticket (14 Dec 2026): who writes it, on which page
// loads, its domain, life, Secure, SameSite and value, and what happens to it on opt-out.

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
  /** A script writes it, not a Set-Cookie header (identity.server). Left out, it is taken as true. */
  script?: boolean;
  /** _dyid is set and _dyid_server isn't at all (identity.present). */
  absent?: boolean;
  /** "1 of 2 loads. On the other, …", when it isn't set on every load (identity.every-load). */
  everyLoad?: string | null;
  /** "shop.example.com only, path /, so other subdomains can't read it" (identity.scope). */
  scopeText?: string | null;
  /** The SameSite=Strict finding, as the Identity page words it (identity.same-site). */
  sameSite?: string | null;
  /** No Secure attribute (identity.secure). */
  insecure?: boolean;
  /** "A session cookie, so it goes when the browser closes" (identity.expiry). */
  expiry?: string | null;
  /** Its value isn't _dyid's (identity.match). */
  mismatch?: boolean;
}

type CookieLead = 'absent' | 'script' | 'every' | 'scope' | 'same-site' | 'match' | 'expiry' | 'secure' | 'consent';

const COOKIE_BASE = "_dyid_server is the server's copy of _dyid, so DY's ID outlives Safari's 7-day cap on cookies written by JavaScript.";
const lowerStart = (t: string): string => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
const fullStop = (t: string): string => (/[.!?]$/.test(t) ? t : `${t}.`);

export function serverCookieFix(f: ServerCookieFacts, checks: string[]): Omit<FixItem, 'page'> {
  const age = f.maxAge ?? 31536000;
  const script = f.script ?? true;
  const lead: CookieLead = f.absent ? 'absent' : script ? 'script' : f.everyLoad ? 'every' : f.scope ? 'scope' : f.sameSite ? 'same-site' : f.mismatch ? 'match' : f.expiry ? 'expiry' : f.insecure ? 'secure' : 'consent';
  const saw: string[] = [];
  if (f.absent) saw.push('_dyid is set, and no _dyid_server: nothing on the site writes the copy.');
  if (script && !f.absent) saw.push(`${f.writer ? writerText(f.writer) : 'A script'} writes it with document.cookie${f.at !== null ? `, ${Math.round(f.at)} ms into the load` : ''}, not with a Set-Cookie header.`);
  if (f.everyLoad) saw.push(fullStop(`It was set on ${f.everyLoad}`));
  if (f.hostOnly) saw.push(`There's no Domain, so only ${f.host} can read it.`);
  else if (f.scopeText) saw.push(fullStop(`Its scope is ${f.scopeText}`));
  if (f.sameSite) saw.push(fullStop(f.sameSite));
  if (f.insecure) saw.push('It has no Secure attribute.');
  if (f.expiry) saw.push(fullStop(`Its life: ${lowerStart(f.expiry)}`));
  if (f.mismatch) saw.push('Its value differs from _dyid’s, so one visitor has two IDs.');
  if (f.optOut) saw.push(f.optOut);
  if (f.right.length) saw.push(`Already right: ${list(f.right)}.`);
  const watch: string[] = [];
  if (f.hostOnly) watch.push('Expire the old cookie that has no Domain in the same release (`_dyid_server=; Max-Age=0; Path=/`, with no Domain), or the browser keeps two.');
  if (f.writerOutside) watch.push("Setting it from a server-side tag manager or another host only helps if that server answers from the same IP range as the site. Safari 16.4 and later caps the rest at 7 days.");
  const cleanup = !script ? null : f.container ? `Then remove the code in ${f.container} that writes _dyid_server.` : f.writer ? `Then stop ${f.writer.split(' ')[0]} writing it.` : null;
  const extra = f.scope && f.consent
    ? ` The copy also only works on ${f.host}, and it was briefly written for a visitor who had just opted out.`
    : f.scope
      ? ` The copy also only works on ${f.host}.`
      : f.consent
        ? ' The copy was also briefly written for a visitor who had just opted out.'
        : '';
  // What else the same header fixes, after the title's lead.
  const also = [
    f.scope && lead !== 'scope' ? 'on the root domain' : null,
    f.sameSite && lead !== 'same-site' ? 'with SameSite=Lax' : null,
    f.insecure && lead !== 'secure' ? 'with Secure' : null,
    f.expiry && lead !== 'expiry' ? 'for 1 year' : null,
    f.mismatch && lead !== 'match' ? 'with _dyid’s value' : null,
    f.consent && lead !== 'consent' ? 'only with consent' : null,
  ].filter((x): x is string => !!x).map((x) => `, ${x}`).join('');
  const TITLE: Record<CookieLead, string> = {
    absent: 'Set _dyid_server from your server, as a copy of _dyid',
    script: "Set _dyid_server in the server's Set-Cookie header",
    every: 'Set _dyid_server on every page response',
    scope: 'Set _dyid_server on the root domain',
    'same-site': 'Set _dyid_server with SameSite=Lax, not Strict',
    match: 'Copy _dyid’s value into _dyid_server unchanged',
    expiry: 'Give _dyid_server a 1-year life',
    secure: 'Add Secure to _dyid_server',
    consent: 'Remove _dyid_server when the visitor withdraws consent',
  };
  const SAFARI = 'Safari visitors, including on iPhone, who return after a week look new: their history, test groups and personalisation start again.';
  const KEEPS = 'Your server keeps a backup copy of DY’s visitor ID, in a cookie called _dyid_server, so returning visitors stay recognised in browsers such as Safari.';
  const BIZ: Record<CookieLead, { title: string; fixed: string; why: string; done: string }> = {
    script: {
      title: 'Returning Safari visitors look new to DY after 7 days',
      fixed: 'Returning Safari visitors now stay recognised',
      why: `DY recognises returning visitors by an ID cookie, and your site keeps a backup copy of it. On your site a script writes that copy, and Safari deletes cookies written by scripts after 7 days. ${SAFARI}${extra}`,
      done: `your server sets the copy${f.scope ? `, across ${f.root}` : ''}${f.consent ? ', only for visitors who consent' : ''}.`,
    },
    absent: {
      title: 'Returning Safari visitors look new to DY after 7 days',
      fixed: 'Returning Safari visitors now stay recognised',
      why: `DY recognises returning visitors by an ID cookie. Safari deletes that cookie after 7 days unless your server keeps a backup copy of it, and your site doesn’t set one. ${SAFARI}`,
      done: 'your server sets the backup copy with every page.',
    },
    every: {
      title: '_dyid_server is not set on every page',
      fixed: '_dyid_server is now set on every page',
      why: `${KEEPS} It should be set again with every page, and here it was on ${f.setLoads} of ${f.ofLoads}. Where it isn’t, the copy can run out or be missing, and that visitor looks new to DY.`,
      done: 'every page your server sends sets the copy again.',
    },
    scope: {
      title: '_dyid_server only works on part of your site',
      fixed: '_dyid_server now works across your site',
      why: `${KEEPS} The copy is tied to ${f.hostOnly ? `${f.host} only` : 'one part of your site'}, so other parts of your site can’t read it, and a visitor who moves between them can look like a new one.`,
      done: `the copy is set for the whole of ${f.root}.`,
    },
    'same-site': {
      title: '_dyid_server is left out when visitors arrive from other sites',
      fixed: '_dyid_server now arrives with visitors from other sites',
      why: `${KEEPS} It is set so strictly that the browser leaves it out when a visitor arrives from an ad, an email or a search result, so on those first pages your server can’t recognise the visitor for DY.`,
      done: 'the copy is sent on visits that start from another site.',
    },
    match: {
      title: '_dyid_server and _dyid disagree',
      fixed: '_dyid_server and _dyid now agree',
      why: `${KEEPS} The copy holds a different value from the original, so DY can see one visitor as two.`,
      done: 'the copy always holds the same value as DY’s own ID cookie.',
    },
    expiry: {
      title: '_dyid_server doesn’t last a year',
      fixed: '_dyid_server now lasts a year',
      why: `${KEEPS} DY expects the copy to last a year, and here it doesn’t${f.expiry ? ` (${lowerStart(f.expiry).replace(/\.$/, '')})` : ''}. Visitors who return after it has gone look new to DY.`,
      done: 'the copy is set to last a year.',
    },
    secure: {
      title: '_dyid_server isn’t marked Secure',
      fixed: '_dyid_server is now marked Secure',
      why: `${KEEPS} DY expects the copy to be marked Secure, so it only travels over HTTPS.`,
      done: 'the copy is marked Secure.',
    },
    consent: {
      title: '_dyid_server stays after visitors withdraw consent',
      fixed: '_dyid_server now goes when consent is withdrawn',
      why: 'Your server keeps a backup copy of DY’s visitor ID, in a cookie called _dyid_server. After a visitor withdrew consent the copy was still there, so a DY cookie stayed on their device without consent.',
      done: 'withdrawing consent removes the copy, and it isn’t set again until the visitor agrees.',
    },
  };
  const WHY: Record<CookieLead, string> = {
    script: `${COOKIE_BASE} Written by a script, it gets that cap: returning Safari visitors become new visitors after 7 days.`,
    absent: `${COOKIE_BASE} Without it, returning Safari visitors become new visitors after 7 days.`,
    every: `${COOKIE_BASE} The server should send it with every page response whose request has _dyid: a response without it doesn't renew the cookie's year, and a visitor whose first page is one of those gets no copy.`,
    scope: `${COOKIE_BASE} DY reads it on whichever host and page the visitor is on. Without Domain=.${f.root} and Path=/, other subdomains or pages can't read it, and the visitor gets a second ID there.`,
    'same-site': `${COOKIE_BASE} With SameSite=Strict the browser leaves it out of page requests that start on another site, so the server can't read or renew it on landing pages.`,
    match: `${COOKIE_BASE} It must hold _dyid's value unchanged: with different values DY sees two visitors.`,
    expiry: `${COOKIE_BASE} DY asks for a 1-year life, so the copy outlasts the time between a visitor's visits.`,
    secure: `${COOKIE_BASE} DY's guidance sets it with Secure, so it only travels over HTTPS.`,
    consent: 'With Active Cookie Consent, no DY cookie may stay once the visitor withdraws consent, and _dyid_server is one of them.',
  };
  const b = BIZ[lead];
  const missing = Math.max(f.ofLoads - f.setLoads, 0);
  const seen = lead === 'script' ? `Seen on ${f.setLoads} of ${f.ofLoads} loads that set it` : lead === 'every' ? `Seen on ${missing} of ${f.ofLoads} page loads` : lead === 'absent' ? 'Seen on every page load' : 'Seen on the cookie as the site set it';
  const header: Code = { lang: 'http', text: `Set-Cookie: _dyid_server=<value of _dyid>; Max-Age=${age}; Domain=.${f.root}; Path=/; Secure${f.sameSite ? '; SameSite=Lax' : ''}` };
  const express: Code = {
    lang: 'js',
    text: [
      `// On every page response, from the server that serves ${f.host}`,
      'app.use((req, res, next) => {',
      '  const dyid = req.cookies._dyid;                    // needs cookie-parser',
      `  const opts = { domain: '.${f.root}', path: '/', secure: true${f.sameSite ? ", sameSite: 'lax'" : ''} };`,
      '  if (!hasDyConsent(req)) {',
      "    res.clearCookie('_dyid_server', opts);           // no consent, or withdrawn",
      '  } else if (dyid) {',
      `    res.cookie('_dyid_server', dyid, { ...opts, maxAge: ${age} * 1000 }); // about 1 year, in ms`,
      '  }',
      '  next();',
      '});',
    ].join('\n'),
  };
  return {
    id: 'dyid-server',
    checks,
    group: 'Recognising returning visitors',
    outcome: lead === 'consent' ? 'respect the visitor’s cookie choice' : lead === 'script' || lead === 'absent' ? 'keep returning Safari visitors recognised' : 'keep returning visitors recognised',
    business: {
      title: b.title,
      fixed: b.fixed,
      why: b.why,
      seen: lead === 'script'
        ? (f.setLoads === f.ofLoads ? `Seen on every page load that set it (${f.setLoads} of ${f.ofLoads})` : `Seen on ${f.setLoads} of ${f.ofLoads} page loads that set it`)
        : lead === 'every' ? `Seen on ${missing} of ${f.ofLoads} page loads` : lead === 'absent' ? 'Seen on every page load' : 'Seen on the cookie your site sets',
      who: 'Fixed by your back-end developers',
      done: b.done,
      effort: script || f.absent ? 'medium' : 'small',
    },
    developer: {
      title: `${TITLE[lead]}${also}`,
      seen,
      who: `Back-end developers${script && f.container ? ' and the tag manager admin' : ''}`,
      effort: script || f.absent ? 'medium' : 'small',
      why: WHY[lead],
      saw,
      evidence: null,
      sawAfter: null,
      expects: `The backend serving the site sets _dyid_server in a Set-Cookie response header whenever the request has _dyid: same value, 1 year, Domain=.${f.root}, Path=/, Secure. With Active Cookie Consent, wait for consent, or cookies get written for visitors who opted out.`,
      docs: { title: 'Server-Side Cookies', url: 'https://dy.dev/docs/third-party-cookies-expiration' },
      fix: [
        { text: 'On every page response whose request has `_dyid`, for a visitor who consents:', code: header },
        { text: "(Node.js with Express shown; DY's page also has PHP, Python and cURL versions)" },
        { code: express },
        ...(f.sameSite ? [{ text: 'Use SameSite=Lax, as DY sets `_dyid`, or leave SameSite out: not Strict.' }] : []),
        ...(cleanup ? [{ text: cleanup }] : []),
      ],
      watch,
      where: `Server middleware for page responses, where other first-party cookies are set; the consent check${script && f.writer ? `; ${f.container ? `in ${f.container}, ` : ''}the code that writes _dyid_server (${writerText(f.writer)})` : ''}.`,
      done: [
        `DevTools › Network, with Preserve log on: for a consenting visitor who has _dyid, each page's own response has \`set-cookie: _dyid_server=<same as _dyid>; Max-Age=${age}; Domain=.${f.root}; Path=/; Secure\`. DY advises against checking this in Application › Cookies.`,
        ...(f.sameSite ? ['That header has no `SameSite=Strict`: open the site from a link on another site, and the page request still sends `_dyid_server`.'] : []),
        ...(f.consent ? ['After opting out, no response sets it, and the next response removes it.'] : []),
      ],
    },
    ai: {
      title: lead === 'script' || lead === 'absent' ? 'Set `_dyid_server` from the server' : TITLE[lead].replace('_dyid_server', '`_dyid_server`').replace(/_dyid’s/, '`_dyid`’s'),
      evidence: [
        ...(f.absent ? ['`_dyid` is set and `_dyid_server` isn’t: nothing on the site writes it.'] : []),
        ...(script && !f.absent ? [`${f.writer ? writerText(f.writer) : 'A script'} writes \`_dyid_server\` with \`document.cookie\`${f.at !== null ? `, ${Math.round(f.at)} ms into the load` : ''}. No server response sets it.`] : []),
        ...(f.everyLoad ? [fullStop(`It was set on ${f.everyLoad}`)] : []),
        ...(f.hostOnly ? [`It has no Domain, so only ${f.host} can read it.`] : f.scopeText ? [fullStop(`Its scope is ${f.scopeText}`)] : []),
        ...(f.sameSite ? ['It is set with `SameSite=Strict`, so page requests that start on another site leave it out.'] : []),
        ...(f.insecure ? ['It has no `Secure` attribute.'] : []),
        ...(f.expiry ? [fullStop(`Its life: ${lowerStart(f.expiry)}`)] : []),
        ...(f.mismatch ? ['Its value differs from `_dyid`’s.'] : []),
        ...(f.optOut ? [script ? 'On the first load after the visitor opted out, it was written again before the page set consent to false.' : f.optOut] : []),
      ],
      table: null,
      evidenceCode: null,
      expected: `the server that renders the site's pages sets it in a \`Set-Cookie\` response header on every page response, for consenting visitors whose request has \`_dyid\`: \`_dyid_server=<value of _dyid>; Max-Age=${age}; Domain=.${f.root}; Path=/; Secure\`. When the visitor hasn't consented, or withdraws consent, the response expires it.`,
      where: 'server middleware or the base controller for page responses, where other first-party cookies are set. Search for `Set-Cookie`, `res.cookie`, `setcookie`, `cookies.set` and `_dyid`. For consent, search for the consent tool\'s name or cookie, or `consent`.',
      change: [
        { text: '1. Add the cookie logic above to page responses (not to API or asset responses).' },
        ...(f.hostOnly ? [{ text: '2. In the same release, expire the old cookie that has no Domain, once: `Set-Cookie: _dyid_server=; Max-Age=0; Path=/` with no Domain attribute.' }] : []),
      ],
      humanSteps: script && f.writer ? [`Remove the code${f.container ? ` in ${f.container}` : ''} that writes \`_dyid_server\` (${writerText(f.writer)}).`] : [],
      donts: [
        'Write `_dyid_server` from browser JavaScript.',
        ...(f.writerOutside ? [`Set it from a separate server, such as a server-side tag manager, unless that server answers from the same IP range as ${f.host}. Safari 16.4 and later caps those cookies at 7 days too.`] : []),
        ...(f.sameSite ? ['Set it with `SameSite=Strict`.'] : []),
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

// ---- Clicks on API campaigns: reported with SLOT_CLICK or CLICK (Go-live QA's API engagement) ----

/** A click on content a Choose call returned, with no CLICK or SLOT_CLICK from the browser. */
export interface ClickFacts {
  /** Clicks on content Choose returned, and how many no engagement followed. */
  clicks: number;
  unreported: number;
  /** "the product SKU-123" or "“Shop now”". */
  what: string;
  /** The element it was in, when known: "#recs … div.tile". */
  where: string | null;
  path: string | null;
  at: string;
  atUtc: string;
  /** A Choose on the site's server picked it. */
  server: boolean;
  /** The collect host for the site's region. */
  collect: string;
}

const DOCS_ENGAGEMENT = { title: 'Tracking Engagement with Campaigns', url: 'https://dy.dev/docs/engagement' };

function clickCode(collect: string): Code {
  return {
    lang: 'js',
    text: [
      '// Keep the slotId (a product in a recommendation) or the decisionId (a custom campaign)',
      '// from the Choose response with what you render, and report the click with it.',
      "element.addEventListener('click', () => {",
      `  fetch('https://${collect}/v2/collect/user/engagement', {`,
      "    method: 'POST',",
      '    keepalive: true, // the click usually opens the next page',
      "    headers: { 'Content-Type': 'application/json', 'DY-API-Key': API_KEY },",
      '    body: JSON.stringify({',
      '      user: { dyid, dyid_server: dyidServer },',
      '      session: { dy: sessionId },',
      "      engagements: [{ type: 'SLOT_CLICK', slotId }],",
      "      // a custom campaign: [{ type: 'CLICK', decisionId, variations: [variationId] }]",
      '    }),',
      '  });',
      '});',
    ].join('\n'),
  };
}

const clickSeen = (f: ClickFacts, utc = false): string =>
  `${f.unreported === 1 ? 'a click' : `${f.unreported} clicks`} on content a Choose call returned (${f.what}${f.where ? ` in \`${f.where}\`` : ''}${f.path ? ` on \`${f.path}\`` : ''}, at ${utc ? f.atUtc : f.at}${f.unreported > 1 ? ', the last' : ''})`;

/** The TAM looked in DY's API logs for the visitor's dyid and the click isn't there. */
export function clicksFix(f: ClickFacts): Omit<FixItem, 'page'> {
  const seen = f.unreported === f.clicks ? (f.clicks === 1 ? 'Seen on the only click we tested' : `Seen on all ${f.clicks} clicks we tested`) : `Seen on ${f.unreported} of ${f.clicks} clicks we tested`;
  const code = clickCode(f.collect);
  return {
    id: 'api-clicks',
    checks: ['api.clicks'],
    nothing: true,
    group: 'Campaigns from DY’s API',
    outcome: 'let DY measure clicks on its API campaigns',
    business: {
      title: 'Clicks on what DY’s API chose don’t reach DY',
      fixed: 'Clicks on what DY’s API chose now reach DY',
      why: 'Your site gets these recommendations or banners from DY’s API, so it also has to tell DY when a visitor clicks one. Without the clicks, DY can’t report how these campaigns perform or learn which content works, so its choices don’t improve.',
      seen: `${seen}, and not in DY’s API logs either`,
      who: f.server ? 'Fixed by your back-end developers (your server chose the content)' : 'Fixed by your web developers',
      done: 'every click on content from DY’s API is reported to DY.',
      effort: 'small',
    },
    developer: {
      title: 'Report clicks on API campaigns with SLOT_CLICK or CLICK',
      seen,
      who: f.server ? 'Back-end developers' : 'Web developers',
      effort: 'small',
      why: 'DY counts a click on content Choose returned only when an Engagement call reports it. Without it, the campaign has no clicks and DY’s learning for it stops.',
      saw: [`${clickSeen(f).replace(/^./, (c) => c.toUpperCase())} sent no CLICK or SLOT_CLICK from the browser within 10 s, and DY’s API logs for this visitor’s dyid show none from anywhere else.`],
      evidence: null,
      sawAfter: null,
      expects: 'Each click on content Choose returned is reported with a POST to `/v2/collect/user/engagement`: SLOT_CLICK with the slot’s `slotId` for a product in a recommendation, CLICK with the `decisionId` (and the variation’s ID) for a custom campaign. From the browser or from your server, with the same `dyid`, `dyid_server` and session `dy` as the Choose call.',
      docs: DOCS_ENGAGEMENT,
      fix: [{ text: f.server ? 'Your server chose this content, so it can report the click when the next request arrives, or the page can report it in the browser:' : 'In the click handler of what Choose rendered:' }, { code }],
      watch: ['Report each click once: from the browser or from the server, not both, or DY counts it twice.'],
      where: 'Where the page renders what Choose returned (the recommendation widget or the custom campaign component) and its click handler. Search for `slotId`, `decisionId` and `/v2/serve/user/choose`.',
      done: [
        'Click a product in the API campaign. In Network, filter on `engagement`: a POST to `/v2/collect/user/engagement` leaves with SLOT_CLICK and that product’s `slotId` (CLICK and the `decisionId` for a custom campaign).',
      ],
    },
    ai: {
      title: 'Report clicks on API campaigns',
      evidence: [`${clickSeen(f, true)} sent no CLICK or SLOT_CLICK from the browser within 10 s, and DY’s API logs for this visitor’s dyid show none from anywhere else.`],
      table: null,
      evidenceCode: null,
      expected: 'every click on content Choose returned sends a POST to `/v2/collect/user/engagement`: `{ type: "SLOT_CLICK", slotId }` for a product in a recommendation, `{ type: "CLICK", decisionId, variations: [variationId] }` for a custom campaign, with the same `user.dyid`, `user.dyid_server` and `session.dy` as the Choose call.',
      where: 'search for `/v2/serve/user/choose`, `slotId` and `decisionId`: the code that renders what Choose returned, and its click handlers.',
      change: [{ text: 'Keep each slotId or decisionId with what it renders and report the click:' }, { code }],
      humanSteps: [],
      donts: ['Don’t report a click from both the browser and the server: DY would count it twice.'],
      acceptance: [
        'A click on a product in a recommendation Choose returned sends SLOT_CLICK with that product’s `slotId`.',
        'A click on a custom campaign sends CLICK with its `decisionId` and the variation’s ID.',
        'The call still leaves when the click opens a new page (`keepalive: true`).',
        'It passes the same `dyid`, `dyid_server` and session `dy` as the Choose call.',
      ],
    },
  };
}

/** No CLICK or SLOT_CLICK left the browser, and nobody has looked in DY's API logs yet. */
export function clicksQuestion(f: ClickFacts): FixQuestion {
  const clicks = f.unreported === 1 ? 'one click' : `${f.unreported} clicks`;
  return {
    id: 'api-clicks',
    checks: ['api.clicks'],
    title: 'Does your site tell DY when visitors click what DY’s API chose?',
    business: `Your site gets recommendations or banners from DY’s API. We tested ${clicks} on them and saw no click report to DY leave the browser. If your server reports these clicks, all is well; if nothing does, DY can’t measure or improve those campaigns.`,
    developer: [
      `What we saw: ${clickSeen(f)} sent no CLICK or SLOT_CLICK from the browser within 10 s.`,
      'Please confirm: does your server report SLOT_CLICK (with the slotId) or CLICK (with the decisionId) for these clicks? If neither side does, report them from the browser: see DY’s “Tracking Engagement with Campaigns”.',
    ],
    ai: `${clickSeen(f, true).replace(/^./, (c) => c.toUpperCase())} sent no CLICK or SLOT_CLICK from the browser within 10 s. Find the code that renders what Choose returned and its click handlers, and report whether clicks are sent to \`/v2/collect/user/engagement\` (SLOT_CLICK with \`slotId\`, CLICK with \`decisionId\`) from the browser or the server. Don’t add it until a human confirms the server doesn’t already report them.`,
    ask: 'Are clicks on content from DY’s Choose API reported with SLOT_CLICK or CLICK, from the browser or the server?',
  };
}

// ---- Go-live QA steps tried with nothing reaching DY ("Tried, DY saw nothing") -------------------

/** A QA step the account manager tried on the site, where DY received nothing. */
export interface MissedStepFacts {
  step: QaStepId;
  /** The step's name on QA: "Login or signup". */
  title: string;
  /** What the tool saw, in QA's words. */
  text: string;
  path: string | null;
  /** Consent: the visitor accepted the banner and DY was never told (not a refusal). */
  accept?: boolean;
}

interface MissedSpec {
  biz: string;
  fixed: string;
  why: string;
  done: string;
  dev: string;
  expects: string;
  docs: { title: string; url: string } | null;
  code: Code | null;
  where: string;
  check: string;
  acceptance: string[];
  watch?: string[];
}

const CONTEXT_DOCS = { title: 'Page Context for Web', url: 'https://dy.dev/docs/page-context' };
const ctxCode = (type: string, data: string): Code => ({ lang: 'js', text: `window.DY = window.DY || {};\nDY.recommendationContext = { type: "${type}", data: ${data} };` });

const MISSED: Partial<Record<MissedStepFacts['step'], MissedSpec>> = {
  login: {
    biz: 'Logins and sign-ups don’t reach DY',
    fixed: 'Logins and sign-ups now reach DY',
    why: 'DY links visitors to their account when the site sends a Login or Signup event, so what they do follows them across visits and devices. Without it, a logged-in customer stays an anonymous visitor to DY.',
    done: 'logging in sends DY a Login event, and signing up a Signup event.',
    dev: 'Send Login (login-v1) on login and Signup (signup-v1) on registration',
    expects: 'When a registered visitor logs in: `DY.API("event", …)` with `name: "Login"`, `dyType: "login-v1"`, and the visitor’s `cuid` and `cuidType`. On a new registration the same with Signup and `signup-v1`. Instead of `cuid`, DY also takes `hashedEmail`: the SHA-256 of the lowercased email, as 64 lowercase hex characters.',
    docs: { title: 'Login', url: 'https://dy.dev/docs/login' },
    code: {
      lang: 'js',
      text: [
        'DY.API("event", {',
        '  name: "Login",',
        '  properties: {',
        '    dyType: "login-v1",',
        '    cuid: customerId,        // or hashedEmail: the SHA-256 of the lowercased email',
        '    cuidType: "EcommerceID"  // the identifier type set up in your DY section',
        '  }',
        '});',
      ].join('\n'),
    },
    where: 'The login and registration success handlers (once the server confirms it), or the tag manager tag that fires on the logged-in data layer event. Search for `login-v1`, `signup-v1` and `DY.API(`.',
    check: 'Log in with a test account. In Network, filter on dpx: a request leaves with `"dyType":"login-v1"` (`signup-v1` for a new account).',
    acceptance: ['A successful login sends one Login event with `dyType: "login-v1"` and the visitor’s `cuid` (or `hashedEmail`).', 'A new registration sends one Signup event with `dyType: "signup-v1"`.', 'Nothing is sent for a failed login.'],
    watch: ['Send it once, after the login succeeds: not on every page of the logged-in visit.'],
  },
  product: {
    biz: 'Basket adds don’t reach DY',
    fixed: 'Basket adds now reach DY',
    why: 'DY doesn’t learn which products visitors add to the basket, so recommendations, targeting and reports that rely on basket adds miss them.',
    done: 'every add to basket sends DY an Add to Cart event.',
    dev: 'Send Add to Cart (add-to-cart-v1) on every add to basket',
    expects: '`add-to-cart-v1` with `value` (price × quantity, a number), `currency`, `productId` (the SKU in your product feed), `quantity` and `cart`, each time a product is added.',
    docs: { title: 'Add to Cart', url: 'https://dy.dev/docs/add-to-cart' },
    code: {
      lang: 'js',
      text: ['DY.API("event", {', '  name: "Add to Cart",', '  properties: {', '    dyType: "add-to-cart-v1",', '    value: unitPrice * quantity,', '    currency: currencyCode,', '    productId: sku,', '    quantity: quantity,', '    cart: cartLines', '  }', '});'].join('\n'),
    },
    where: 'The add-to-basket handler (every button that adds: product page, quick add, recommendations), or the tag manager tag that reads the add-to-basket data layer event. Search for `add-to-cart-v1`.',
    check: 'Add a product to the basket. In Network, filter on dpx: a request leaves with `"dyType":"add-to-cart-v1"` and the product’s SKU.',
    acceptance: ['Each add to basket sends one Add to Cart event with `dyType: "add-to-cart-v1"`.', '`productId` is the SKU in the product feed, `value` is price × quantity as a number.'],
  },
  confirmation: {
    biz: 'Orders don’t reach DY',
    fixed: 'Orders now reach DY',
    why: 'DY doesn’t see purchases, so revenue in DY’s reports, and every test or campaign measured on revenue, misses them.',
    done: 'every order sends DY a Purchase event on the confirmation page.',
    dev: 'Send Purchase (purchase-v1) on the order confirmation page',
    expects: '`purchase-v1` once per order with `uniqueTransactionId`, `value`, `currency` and `cart` (each line’s `productId`, `quantity` and `itemPrice`).',
    docs: null,
    code: {
      lang: 'js',
      text: ['DY.API("event", {', '  name: "Purchase",', '  properties: {', '    dyType: "purchase-v1",', '    uniqueTransactionId: orderId,', '    value: orderTotal,', '    currency: currencyCode,', '    cart: orderLines  // [{ productId, quantity, itemPrice }]', '  }', '});'].join('\n'),
    },
    where: 'The order confirmation page template, or the tag manager tag that reads the purchase data layer event. Search for `purchase-v1`.',
    check: 'Place a test order. On the confirmation page, in Network, filter on dpx: one request leaves with `"dyType":"purchase-v1"` and the order’s ID.',
    acceptance: ['The confirmation page sends one Purchase event per order, with `uniqueTransactionId`.', 'Reloading the confirmation page doesn’t send a second Purchase for the same order.'],
  },
  cart: {
    biz: 'The basket page doesn’t tell DY it’s the basket',
    fixed: 'The basket page now tells DY it’s the basket',
    why: 'DY knows what a page is from its page context; on the basket page that lists the products in it. Without it, DY can’t target, recommend or report on the basket page.',
    done: 'the basket page sets a CART context with the SKUs in the basket.',
    dev: 'Set a CART page context on the basket page',
    expects: '`DY.recommendationContext = { type: "CART", data: [the SKUs in the basket] }` in the `<head>`, before DY’s scripts; `data: []` when the basket is empty.',
    docs: CONTEXT_DOCS,
    code: ctxCode('CART', '["SKU-1", "SKU-2"]'),
    where: 'The basket page template, where the shared head sets the context for other pages.',
    check: 'Open the basket with something in it. In the Console, `DY.recommendationContext` shows `type: "CART"` and the basket’s SKUs.',
    acceptance: ['The basket page sets `type: "CART"` with every SKU in the basket, as strings.', 'An empty basket sets `data: []`.'],
  },
  home: {
    biz: 'The home page doesn’t tell DY it’s the home page',
    fixed: 'The home page now tells DY it’s the home page',
    why: 'DY knows what a page is from its page context. Without it, DY can’t target or recommend on the home page, and doesn’t count it as a page view.',
    done: 'the home page sets a HOMEPAGE context.',
    dev: 'Set a HOMEPAGE page context on the home page',
    expects: '`DY.recommendationContext = { type: "HOMEPAGE", data: [""] }` in the `<head>`, before DY’s scripts.',
    docs: CONTEXT_DOCS,
    code: ctxCode('HOMEPAGE', '[""]'),
    where: 'The home page template, or the shared head where other pages set their context.',
    check: 'Open the home page. In the Console, `DY.recommendationContext` shows `type: "HOMEPAGE"`.',
    acceptance: ['The home page sets `type: "HOMEPAGE"` before DY’s scripts run.'],
  },
  category: {
    biz: 'Category pages don’t tell DY what they are',
    fixed: 'Category pages now tell DY what they are',
    why: 'DY knows what a page is from its page context; a category page’s context names its category path. Without it, DY can’t target, recommend or report by category.',
    done: 'every category page sets a CATEGORY context with its category path.',
    dev: 'Set a CATEGORY page context on category pages',
    expects: '`DY.recommendationContext = { type: "CATEGORY", data: [the category path, top level first] }` in the `<head>`, before DY’s scripts, matching the categories in the product feed.',
    docs: CONTEXT_DOCS,
    code: ctxCode('CATEGORY', '["Women", "Shoes"]'),
    where: 'The category page template, or the shared head where other pages set their context.',
    check: 'Open a category page. In the Console, `DY.recommendationContext` shows `type: "CATEGORY"` and its category path.',
    acceptance: ['Category pages set `type: "CATEGORY"` with the category path as strings, top level first.'],
  },
  consent: {
    biz: 'Turning cookies down in your banner doesn’t reach DY',
    fixed: 'Turning cookies down in your banner now reaches DY',
    why: 'The visitor turned cookies down, but DY was still told they had agreed, so it kept storing its cookies and personalising without consent.',
    done: 'declining in the banner tells DY, and DY stops storing its cookies.',
    dev: 'Tell DY when the visitor declines in the consent banner',
    expects: 'When the visitor declines, `DY.userActiveConsent` is set again to `{ accepted: false }` on that page, and stays false on every later page. DY reads it before its scripts load and whenever it changes.',
    docs: { title: 'Active Cookie Consent Client-Side Implementation', url: 'https://dy.dev/docs/active-cookie-consent' },
    code: {
      lang: 'js',
      text: ['// When the consent tool reports the visitor’s choice, and before DY’s scripts on each page', 'window.DY = window.DY || {};', 'DY.userActiveConsent = { accepted: visitorAccepted };'].join('\n'),
    },
    where: 'The consent tool’s callback or the tag manager tag that sets `DY.userActiveConsent`.',
    check: 'Decline in the banner, then load another page. In the Console, `DY.userActiveConsent` shows `{ accepted: false }`, and _dyid_server is gone.',
    acceptance: ['After the visitor declines, `DY.userActiveConsent.accepted` is false on every page.', 'The change reaches DY on the page where the visitor declined.'],
  },
};

/** The visitor accepted everything in the consent banner, and DY was never told. */
const MISSED_ACCEPT: MissedSpec = {
  biz: 'Accepting cookies in your banner doesn’t reach DY',
  fixed: 'Accepting cookies in your banner now reaches DY',
  why: 'Visitors who accept cookies are still treated by DY as not having consented, so DY stores no ID for them, counts none of their page views or events, and can’t personalise or report on them.',
  done: 'accepting in the banner tells DY at once, and every later page starts with the visitor’s choice.',
  dev: 'Tell DY when the visitor accepts in the consent banner',
  expects: 'When the visitor accepts, `DY.userActiveConsent` is set to `{ accepted: true }` on that page. On every later page it is set from the stored choice, above DY’s scripts. DY’s own `st` request then no longer carries `noConsent=true`.',
  docs: { title: 'Active Cookie Consent Client-Side Implementation', url: 'https://dy.dev/docs/active-cookie-consent' },
  code: {
    lang: 'js',
    text: [
      '// Above DY’s scripts on every page: the stored choice, false until known',
      'window.DY = window.DY || {};',
      'DY.userActiveConsent = { accepted: visitorHasAccepted() };',
      '',
      '// In the consent tool’s callback, when the visitor accepts',
      'DY.userActiveConsent = { accepted: true };',
    ].join('\n'),
  },
  where: 'The consent tool’s accept callback (or the tag manager tag listening for it), and the head script that sets `DY.userActiveConsent` before DY’s scripts.',
  check: 'Accept in the banner. In the Console, `DY.userActiveConsent` shows `{ accepted: true }` at once; load another page and DY’s `st` request has no `noConsent=true`, and `_dyid` is set.',
  acceptance: ['After the visitor accepts, `DY.userActiveConsent.accepted` is true on that page and on every later page, before DY’s scripts.', 'DY’s `st` request on the next page has no `noConsent=true`.'],
};

/** A QA step tried with nothing reaching DY: a fix of its own, worded for the step. */
export function missedStepFix(f: MissedStepFacts): Omit<FixItem, 'page'> {
  const m = f.step === 'consent' && f.accept ? MISSED_ACCEPT : MISSED[f.step];
  const id = `qa.${f.step}`;
  const lower = f.title.toLowerCase();
  const saw = [`${f.text.replace(/\.$/, '')}.`, ...(f.path ? [`Page: \`${f.path}\`.`] : [])];
  // What the developer can check alone: fixList adds "DY re-checks, and the step passes".
  const done = m ? [m.check] : [];
  return {
    id,
    checks: f.accept ? [id, 'consent.accept'] : [id],
    nothing: true,
    group: GROUP_OF_PAGE[f.step === 'consent' || f.step === 'identity' ? 'identity' : ['home', 'category', 'cart', 'route'].includes(f.step) ? 'context' : f.step === 'setup' || f.step === 'errors' ? f.step : f.step === 'api' || f.step === 'engagement' ? 'api' : 'events'] ?? 'Other',
    outcome: f.step === 'login' ? 'link visitors to their accounts' : f.step === 'confirmation' ? 'count your orders' : f.step === 'product' ? 'complete your basket data' : f.step === 'consent' ? (f.accept ? 'count and personalise for visitors who accept cookies' : 'respect the visitor’s cookie choice') : 'tell DY about every page',
    business: {
      title: m?.biz ?? `Nothing reached DY in the ${lower} step`,
      fixed: m?.fixed ?? `The ${lower} step now reaches DY`,
      why: m?.why ?? `We tried the ${lower} step on your site and DY received nothing from it.`,
      seen: 'Tried in our check, and DY received nothing',
      who: 'Fixed by your web developers',
      done: m?.done ?? `our ${lower} step shows DY receiving what it expects.`,
      effort: m ? 'small' : null,
    },
    developer: {
      title: m?.dev ?? `${f.title}: send what DY expects`,
      seen: 'Seen once, in the go-live check',
      who: 'Web developers',
      effort: m ? 'small' : null,
      why: m?.why ?? '',
      saw,
      evidence: null,
      sawAfter: null,
      expects: m?.expects ?? `${f.title}: what DY expects reaches it.`,
      docs: m?.docs ?? null,
      fix: m?.code ? [{ code: m.code }] : [],
      watch: m?.watch ?? [],
      where: m?.where ?? '',
      done,
    },
    ai: {
      title: m?.dev ?? `${f.title}: send what DY expects`,
      evidence: saw,
      table: null,
      evidenceCode: null,
      expected: m?.expects ?? `${f.title}: what DY expects reaches it.`,
      where: m?.where ?? '',
      change: m?.code ? [{ code: m.code }] : [],
      humanSteps: [],
      donts: [],
      acceptance: m?.acceptance ?? [`What DY expects for “${f.title}” reaches it when the step is repeated on the site.`],
    },
  };
}

// ---- What's working, and the summary -------------------------------------------------------------

// ---- Fix 4: page views, none on a page or several at once ---------------------------------------

/** A load that sent no page view: its path, the context the page set there, and who set it. */
export interface NoViewLoad {
  path: string;
  /** 'empty' when the page set a context with no value, 'missing' when it set none. */
  context: 'empty' | 'missing';
  /** "Google Tag Manager (GTM-ABC1234)" when a tag manager set it. */
  manager: string | null;
}

export interface NoViewFacts {
  loads: NoViewLoad[];
  /** The snippet fix's ticket title, when that fix moves the context and the tag manager sets it here. */
  snippet: string | null;
  /** The log has loads before the visitor consented, which send nothing and aren't flagged. */
  beforeConsent: boolean;
}

const OTHER_CODE = 'DY.recommendationContext = { type: "OTHER", data: [] }';

/** One line per wording, its pages joined: "`/a` and `/b`: …". */
function sameLines(loads: NoViewLoad[], text: (l: NoViewLoad) => string): string[] {
  const byText = new Map<string, string[]>();
  for (const l of loads) {
    const t = text(l);
    const paths = byText.get(t) ?? [];
    if (!paths.includes(l.path)) paths.push(l.path);
    byText.set(t, paths);
  }
  return [...byText].map(([t, paths]) => `${list(paths.map((p) => `\`${p}\``))}: ${t}`);
}

export function noViewFix(f: NoViewFacts): Omit<FixItem, 'page'> {
  const paths = [...new Set(f.loads.map((l) => l.path))];
  const pages = list(paths.map((p) => `\`${p}\``));
  const plainPages = list(paths);
  const states = [...new Set(f.loads.map((l) => l.context))];
  const state = states.length > 1 ? 'empty or missing' : states[0];
  const manager = f.loads.map((l) => l.manager).find((m) => m) ?? null;
  const managerName = manager?.replace(/ \(.*\)$/, '') ?? null;
  const n = f.loads.length;
  const tagManagerStep = `In ${manager}, stop the rule that sets an empty context on ${plainPages}, or make it set OTHER.`;
  const withSnippet = f.snippet ? `If the fix “${f.snippet}” moves the context into the page template, set OTHER on these pages there, and this fix comes with it.` : null;
  const watch = [
    ...(withSnippet ? [withSnippet] : []),
    ...(f.beforeConsent ? ["Loads before the visitor consents send nothing; that's expected and isn't flagged."] : []),
  ];
  const acceptance = [`${paths.map((p) => `\`${p}\``).join(', ')} set the context before DY's scripts, type OTHER (or a better fit), data \`[]\` or a label. No page sets an empty context.`];
  return {
    id: 'page-views-none',
    checks: ['event.views'],
    nothing: true,
    ...(withSnippet ? { refs: [{ fix: 'snippet', line: withSnippet, ...(manager ? { alone: [tagManagerStep] } : {}) }] } : {}),
    group: 'Counting page views',
    outcome: 'count every page view',
    business: {
      title: "Some pages don't count as page views in DY",
      fixed: 'Every page now counts as a page view in DY',
      why: `DY's code ran on ${plainPages}, but DY recorded no page view there, so these visits are missing from DY's numbers. Anything that targets visitors by the pages they've seen misses them too.`,
      seen: `Seen on ${plural(n, 'page load')}`,
      who: manager ? 'Fixed by your web developers, or your tag manager admin' : 'Fixed by your web developers',
      done: `a re-check shows a page view on ${plainPages}.`,
      effort: 'small',
    },
    developer: {
      title: `Set a page context on ${plainPages}, so DY counts a page view`,
      seen: `Seen on ${plural(n, 'page load')}`,
      who: manager ? 'Web developers, or the tag manager admin while the tag manager sets the context' : 'Web developers',
      effort: 'small',
      why: `DY counts a page view when its script runs with a page context. On ${pages} the context was ${state}, and no uia page view went out. DY's docs ask for a context on every page, with OTHER when no other type fits.`,
      // Pages that differ only by path share a line.
      saw: sameLines(f.loads, (l) => `DY's scripts ran, ${l.context === 'empty' ? `${l.manager ?? 'the page'} set the context with no value` : 'no context was set'}, and no uia page view went out.`),
      evidence: null,
      sawAfter: null,
      expects: "`DY.recommendationContext` in the `<head>` of every page, before DY's scripts. Pages with no better type use OTHER, with `data: []` or a label.",
      docs: { title: 'Page Context for Web', url: 'https://dy.dev/docs/page-context' },
      fix: [{ text: `Set \`${OTHER_CODE}\` on these pages, before DY's scripts run.` }],
      watch,
      where: `The template for ${pages}${manager ? `; in ${manager}, the rule that sets the context (${state === 'missing' ? 'none' : 'empty'} here)` : ''}.`,
      done: [
        `Open \`${paths[0]}\`. In Network, filter on uia: one request goes out per page load, and its ctx has type OTHER.`,
      ],
    },
    ai: {
      title: `Set a page context on ${plainPages}`,
      evidence: sameLines(f.loads, (l) => `${l.context === 'empty' ? `the context was set with no value${managerName ? ` by ${managerName}` : ''}` : 'no context was set'}; DY's scripts ran and sent no page view.`),
      table: null,
      evidenceCode: null,
      expected: "`DY.recommendationContext` is set in the `<head>` of every page, before DY's scripts. Pages with no better type use `OTHER`, with `data: []` or a label.",
      where: `the template that renders ${pages}${manager ? `. If ${managerName} sets the context and that isn't in this codebase, list the change as a human step` : ''}.`,
      change: [{ text: `Set \`${OTHER_CODE}\` on these pages, before DY's scripts run.` }],
      humanSteps: manager && !f.snippet ? [tagManagerStep] : [],
      donts: ['Never set an empty context: replace it in one step.'],
      acceptance,
    },
  };
}

export interface BurstFacts {
  /** Page views in the burst, the time they took, the page and the context types sent. */
  n: number;
  time: string;
  path: string;
  types: string | null;
  loads: number;
}

export function burstFix(f: BurstFacts): Omit<FixItem, 'page'> {
  return {
    id: 'page-views-burst',
    checks: ['event.views'],
    group: 'Counting page views',
    outcome: 'count each page view once',
    business: {
      title: 'Some pages count as several page views in DY',
      fixed: 'Each page now counts as one page view in DY',
      why: `DY recorded ${f.n} page views within ${f.time} on ${f.path}, with no click in between, so DY's page-view numbers come out too high.`,
      seen: `Seen on ${plural(f.loads, 'page load')}`,
      who: 'Fixed by your web developers',
      done: `a re-check shows one page view per page load on ${f.path}.`,
      effort: 'small to medium',
    },
    developer: {
      title: `Send one page view per page load: ${f.n} went out within ${f.time} on ${f.path}`,
      seen: `Seen on ${plural(f.loads, 'page load')}`,
      who: 'Web developers',
      effort: 'small to medium',
      why: `Every context change sends a page view. ${f.n} within ${f.time} with no click means the scripts ran twice or the context changed while the page loaded${f.types ? ` (${f.types})` : ''}.`,
      saw: [`${f.n} uia page views within ${f.time} on \`${f.path}\`, with no click between${f.types ? `: ${f.types}` : ''}.`],
      evidence: null,
      sawAfter: null,
      expects: 'One page view per page load, and one per route change on single-page sites.',
      docs: { title: 'Page Context for Web', url: 'https://dy.dev/docs/page-context' },
      fix: [{ text: "Load DY's scripts once per page, and set the context once per page or route." }],
      watch: ['Never empty the context between routes: replace it in one step.'],
      where: "Code that sets `DY.recommendationContext` on route changes or re-renders; anything that adds DY's scripts a second time.",
      done: [
        `Load \`${f.path}\`. In Network, filter on uia: one request goes out per page load.`,
      ],
    },
    ai: {
      title: 'Send one page view per page load',
      evidence: [`${f.n} page views went out within ${f.time} on \`${f.path}\` with no click between${f.types ? `: ${f.types}` : ''}.`],
      table: null,
      evidenceCode: null,
      expected: 'One page view per page load, and one per route change on single-page sites.',
      where: "code that sets `DY.recommendationContext` on route changes or re-renders, and anything that adds DY's scripts a second time.",
      change: [{ text: "Load DY's scripts once per page, and set the context once per page or route." }],
      humanSteps: [],
      donts: ['Never empty the context between routes: replace it in one step.'],
      acceptance: ['Each page load and each route change sends one page view. The context is never emptied between routes.'],
    },
  };
}

// ---- Fix 5: the site's Content Security Policy ---------------------------------------------------

/** One directive that misses DY: as the policy names it, what it lacks, and its value today. */
export interface CspDirective {
  directive: string;
  /** Hosts it doesn't allow and keywords it lacks: "cdn-eu.dynamicyield.com", "'unsafe-inline'". */
  missing: string[];
  /** What DY loads through it: 'style', 'script', 'connect' or 'img'. */
  kind: 'style' | 'script' | 'connect' | 'img';
  /** The directive today: "style-src 'self' https://fonts.googleapis.com". */
  current: string | null;
}

export interface CspFacts {
  directives: CspDirective[];
  /** Where the policy came from. */
  source: 'header' | 'meta tag';
  path: string;
}

const CSP_KIND: Record<CspDirective['kind'], { kind: string; effect: string; use: string }> = {
  style: { kind: 'style sheets', effect: 'show without their styling', use: 'style-src to apply the CSS of its variations' },
  script: { kind: 'scripts', effect: 'fail to run', use: 'script-src for its scripts and variation code' },
  connect: { kind: 'data requests', effect: 'fail to record visits or load recommendations', use: 'connect-src for data and experiences' },
  img: { kind: 'images', effect: 'show without their images', use: 'img-src for images' },
};

const orList = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`);

/** What a directive needs added: DY's wildcard for its hosts, the API's for the API, and keywords as they are. */
function needs(d: CspDirective): string[] {
  const out: string[] = [];
  for (const m of d.missing) {
    const add = m.endsWith('.dynamicyield.com') ? 'https://*.dynamicyield.com' : /\.dy-api\.(eu|com)$/.test(m) ? `https://*.${m.split('.').slice(-2).join('.')}` : m;
    if (!out.includes(add)) out.push(add);
  }
  return out;
}

export function cspFix(f: CspFacts): Omit<FixItem, 'page'> {
  const kinds = [...new Set(f.directives.map((d) => d.kind))];
  const names = f.directives.map((d) => d.directive);
  const titleNeeds = f.directives.map((d) => `${d.directive} needs ${list(needs(d))}`).join('; ');
  const diff: Code = {
    lang: 'diff',
    text: f.directives.filter((d) => d.current).map((d) => `- ${d.current}\n+ ${d.current} ${needs(d).join(' ')}`).join('\n'),
  };
  const blocked = f.directives.map((d) => {
    const hosts = d.missing.filter((m) => !m.startsWith("'") && m !== 'data:');
    const words = d.missing.filter((m) => m.startsWith("'") || m === 'data:');
    return `${d.directive} ${[hosts.length ? `doesn't allow ${orList(hosts)}` : null, words.length ? `lacks ${list(words)}` : null].filter(Boolean).join(' and ')}`;
  });
  const done = f.source === 'header'
    ? `Network, the page's own response, Response Headers: ${list(names)} ${names.length === 1 ? 'includes' : 'include'} ${list([...new Set(f.directives.flatMap(needs))])}. The Console shows no "Refused to load" error for dynamicyield.com.`
    : `View page source: the Content-Security-Policy meta tag's ${list(names)} ${names.length === 1 ? 'includes' : 'include'} ${list([...new Set(f.directives.flatMap(needs))])}. The Console shows no "Refused to load" error for dynamicyield.com.`;
  return {
    id: 'csp',
    checks: ['errors.csp'],
    group: "Your site's security policy",
    outcome: 'let your security policy allow DY',
    business: {
      title: "Your site's security policy doesn't allow all of DY's files",
      fixed: "Your site's security policy now allows DY's files",
      why: `Your site tells browsers which outside files its pages may use. It doesn't allow DY's ${orList(kinds.map((k) => CSP_KIND[k].kind))}, so DY experiences that need them can ${orList(kinds.map((k) => CSP_KIND[k].effect))}.`,
      seen: "Seen in your pages' security policy",
      who: 'Fixed by your web developers, or the team that runs your web servers or CDN',
      done: "your pages' security policy allows DY's files.",
      effort: 'small',
    },
    developer: {
      title: `Allow DY in the Content Security Policy: ${titleNeeds}`,
      seen: `Seen in the policy of \`${f.path}\``,
      who: 'Web developers, or the team that runs the web servers or CDN',
      effort: 'small',
      // Only what DY uses the directives that miss for.
      why: `Browsers block what the policy doesn't allow. ${blocked.join('; ')}, so DY's ${orList(kinds.map((k) => CSP_KIND[k].kind))} are blocked. DY uses ${list(kinds.map((k) => CSP_KIND[k].use))}.`,
      saw: f.directives.map((d) => `${d.directive} in the page's Content-Security-Policy (${f.source}) ${blocked[f.directives.indexOf(d)].replace(`${d.directive} `, '')}.${d.current ? ` Today: \`${d.current}\`.` : ''}`),
      evidence: null,
      sawAfter: null,
      expects: "`connect-src https://*.dynamicyield.com`; `script-src https://*.dynamicyield.com 'unsafe-inline' 'unsafe-eval'`; `style-src https://*.dynamicyield.com 'unsafe-inline'`; `img-src https://*.dynamicyield.com data:`. When Choose runs in the browser, connect-src also needs `https://*.dy-api.eu` (EU) or `https://*.dy-api.com` (US).",
      docs: { title: 'Configuring CSP with Dynamic Yield', url: 'https://dy.dev/docs/how-to-configure-csp-with-dynamic-yield' },
      fix: [
        { text: `Add the missing sources to ${list(names)}, then check the other directives against DY's list.` },
        ...(diff.text ? [{ code: diff }] : []),
      ],
      watch: [
        "Change the policy where it's set (server, CDN or a meta tag), or the next deploy brings the old one back.",
        'If a page sends two policies, both must allow DY.',
      ],
      where: 'Where the Content-Security-Policy header is set: web server or CDN config, or security middleware (search for `Content-Security-Policy`, `contentSecurityPolicy`, `helmet`, `csp`); or a `<meta http-equiv="Content-Security-Policy">` tag in the head template.',
      done: [done],
    },
    ai: {
      title: `Allow DY in the Content Security Policy (${list(names)})`,
      evidence: f.directives.map((d) => `${blocked[f.directives.indexOf(d)]}${d.current ? `; today \`${d.current}\`` : ''}.`),
      table: null,
      evidenceCode: diff.text ? diff : null,
      expected: "`connect-src https://*.dynamicyield.com`; `script-src https://*.dynamicyield.com 'unsafe-inline' 'unsafe-eval'`; `style-src https://*.dynamicyield.com 'unsafe-inline'`; `img-src https://*.dynamicyield.com data:`.",
      where: 'where the Content-Security-Policy header is set (search for `Content-Security-Policy`, `contentSecurityPolicy`, `helmet`, `csp`), or a `<meta http-equiv="Content-Security-Policy">` tag in the head template. If the policy is set in CDN or server config outside this codebase, list the change as a human step.',
      change: [{ text: `Add the missing sources to ${list(names)}.` }],
      humanSteps: [],
      donts: ['Add no catch-all such as `*` or `https:`, and loosen nothing else in the policy.'],
      acceptance: [
        `${list(names)} ${names.length === 1 ? 'includes' : 'include'} ${list([...new Set(f.directives.flatMap(needs))])} and DY's keywords. The four directives match DY's list.`,
        'Nothing else in the policy is loosened, and no catch-all such as `*` or `https:` is added.',
      ],
    },
  };
}

export const WORKING = {
  loaded: (n: number) => `DY's scripts loaded on all ${n} page loads.`,
  types: (names: string[]) => `${names.length >= 4 ? 'Every page type' : `${list(names).replace(/^./, (c) => c.toUpperCase())} pages`} tell${names.length >= 4 ? 's' : ''} DY what kind of page ${names.length === 1 && names.length < 4 ? 'it is' : 'they are'}, before DY starts.`,
  consent: "Your consent choice reaches DY before it starts, and DY's script only stored its cookies with consent.",
  basket: 'Basket adds carry the right product, quantity and currency.',
  ids: "Returning visitors' IDs match on every page: _dyid_server is the same as _dyid.",
  /** Every click tested on content DY's API chose reached DY: from the browser, or found in DY's API logs. */
  clicks: (n: number, types: string[], found: number) =>
    `Clicks on what DY's API chose reach DY: ${n === 1 ? 'the click we tested was' : `all ${n} clicks we tested were`} reported${types.length ? ` with ${list(types)} from the browser` : ''}${found ? `${types.length ? ', and' : ''} ${found === n ? '' : `${found} `}from outside the browser, as DY's API logs show` : ''}.`,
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
