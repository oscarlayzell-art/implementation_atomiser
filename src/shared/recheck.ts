// Re-check: what the extension records as the TAM browses a site, the replay runs it makes from
// that, and where each is kept. Types and small URL helpers, shared by the background, the panel,
// the page bridge and the tests. Nothing here reads the page or the network.

import type { CheckStatus } from '../checks/types.ts';

/** The kinds of page a replay set keeps several of. Home, category, product and cart follow DY's page type. */
export type PageKind = 'home' | 'category' | 'product' | 'search' | 'cart' | 'other' | 'account';

/** In the order a run visits them: account pages come after the test login. */
export const PAGE_KINDS: PageKind[] = ['home', 'category', 'product', 'search', 'cart', 'other', 'account'];

export const KIND_LABEL: Record<PageKind, string> = {
  home: 'Home',
  category: 'Category',
  product: 'Product',
  search: 'Search',
  cart: 'Cart',
  other: 'Other',
  account: 'Account',
};

/**
 * How a run finds an element again: a CSS selector, and the cues to check it by when the page has
 * changed (its tag, visible label, role and naming attributes). Never what was typed into a field.
 */
export interface Target {
  selector: string | null;
  tag: string;
  /** The visible label, cut short. */
  text: string;
  role?: string | null;
  /** Naming attributes, such as data-testid, name, aria-label and type. */
  attrs?: Record<string, string>;
  /** For a choice in a select: the option picked (its value and label). */
  option?: { value: string; label: string };
  /** For a box or radio button: whether it was ticked. */
  checked?: boolean;
}

/** A page the TAM opened on the site, one entry per address. */
export interface RecPage {
  /** Origin and path, plus the search words on a search page. */
  key: string;
  /** As last opened, without the fragment and without sign-in or tracking parameters. */
  url: string;
  kind: PageKind;
  /** The page type DY was told there, such as PRODUCT. */
  ctx: string | null;
  /** The address with its varying parts as *, such as /products/*. */
  pattern: string;
  /** For a product page: the category page it was opened from, as DY's CATEGORY data. */
  category: string | null;
  /** What DY did there on its own (no click needed): ctx:PRODUCT, event:sync-cart-v1, choose:PDP Recs, engagement:IMP. */
  signals: string[];
  first: number;
  last: number;
  /** Never replayed: a page after an order or on the way to paying. Kept to show why. */
  never?: string;
  pin?: boolean;
  drop?: boolean;
}

/** consent: accept the cookie banner. cart: Add to Cart. click: another click DY answered. order and signup are never run. */
export type ActionKind = 'consent' | 'cart' | 'click' | 'login' | 'order' | 'signup';

/** Something the TAM did that DY answered within 2 seconds, with the choices made just before it. */
export interface RecAction {
  key: string;
  kind: ActionKind;
  /** The page it was done on (its key) and that page's address. */
  page: string;
  url: string;
  pageKind: PageKind;
  target: Target;
  /** Choices just before it, such as a size, in order. */
  before: Target[];
  /** What DY did next: event:add-to-cart-v1, consent or login. */
  signal: string;
  /** In a few words: Add to Cart, Accept the cookie banner, Wishlist. */
  label: string;
  /** For the test login: the fields to fill. Never their values. */
  login?: { user: Target | null; password: Target; submit: Target | null };
  first: number;
  last: number;
  never?: string;
  pin?: boolean;
  drop?: boolean;
  /** When a run learned a new target from the TAM's own click. */
  learned?: number;
}

export interface Recording {
  site: string;
  since: number;
  updated: number;
  /** The TAM paused recording on this site. */
  paused?: boolean;
  pages: RecPage[];
  actions: RecAction[];
}

export const MAX_PAGES = 400;
export const MAX_ACTIONS = 60;

/** A test login for one site: test accounts only. Kept in this browser alone, never synced or exported. */
export interface TestLogin {
  user: string;
  password: string;
  saved: number;
}

export type RunMode = 'quick' | 'full';

// ---- Runs and their shapes ------------------------------------------------------------------------

export type Area = 'Setup' | 'Context' | 'Events' | 'API calls' | 'Identity' | 'Errors';

/** A check's result as a run keeps it: enough to say what changed, nothing more. */
export interface CheckMark {
  s: CheckStatus;
  label: string;
  detail: string;
  area: Area;
}

/** One DY event as a run keeps it: how often, the type of each property (never the values), and its checks. */
export interface EventShape {
  name: string;
  count: number;
  /** Property → its type in words: number, text, true or false, a list, an object, empty. */
  props: Record<string, string>;
  checks: Record<string, CheckMark>;
}

/** What DY did on one step of a run, as shapes rather than values. */
export interface Shape {
  /** DY's page type and how its data looked: 1 item, 3 items, empty, no data. Null when no page view. */
  ctx: { type: string | null; data: string } | null;
  /** uia page views on the load. */
  views: number;
  events: Record<string, EventShape>;
  /** Choose selector name → whether it decided. */
  chooses: Record<string, 'decided' | 'no-decision'>;
  /** Selector name → the variation IDs served, to tell variations apart (never counted as a change). */
  variations: Record<string, string>;
  checks: Record<string, CheckMark>;
}

export type StepKind = 'page' | 'consent' | 'cart' | 'click' | 'login';

export interface StepResult {
  key: string;
  kind: StepKind;
  label: string;
  pageKind: PageKind;
  url: string;
  /** done; learned: the TAM's click showed the run a new button; swapped: another product stood in. */
  status: 'done' | 'learned' | 'swapped' | 'skipped' | 'failed';
  note?: string;
  from: number;
  to: number;
  /** URL pattern of the page, for saying where a change happened. */
  pattern: string;
  shape?: Shape;
  /** Action steps: whether DY answered the action. */
  answered?: boolean;
}

export interface RunRecord {
  id: string;
  site: string;
  mode: RunMode;
  started: number;
  ended: number;
  /** Every step ran (some may have been skipped by the TAM): such a run can be the good run. */
  complete: boolean;
  newVisitor: boolean;
  version: string;
  steps: StepResult[];
  /** Checks across the whole run: Sync Cart on every load, currency, identity and consent. */
  visit: Record<string, CheckMark>;
  /** How many times the run paused for the TAM, and why, in words. */
  pauses: string[];
  /** Anything else to know about the run, such as an old _dyid sent after the reset. */
  notes?: string[];
  /** Every Choose came back NO_DECISION: the visitor may be in DY's global control group. */
  allNoDecision: boolean;
  chooses: number;
}

/** Runs kept for a site: the newest first, and the good run of each mode by ID. */
export interface SiteRuns {
  runs: RunRecord[];
  good: Partial<Record<RunMode, string>>;
}

export const MAX_RUNS = 6;

// ---- Storage keys ------------------------------------------------------------------------------------

/** chrome.storage.local: what was recorded on a site. */
export const recKey = (site: string): string => `rec:${site}`;
/** chrome.storage.local: the site's test login. Never synced or exported. */
export const loginKey = (site: string): string => `login:${site}`;
/** chrome.storage.local: the site's runs and its good runs. */
export const runsKey = (site: string): string => `runs:${site}`;
/** chrome.storage.session: tabs a run opened, which are never recorded. */
export const RUN_TABS_KEY = 'runTabs';
/** chrome.storage.session: the run in progress, for every panel to show. */
export const RUN_STATE_KEY = 'run';

// ---- Addresses -----------------------------------------------------------------------------------------

/** Query parameters dropped from recorded addresses: sign-in, session and tracking. */
const DROP_PARAM =
  /^(e-?mail|mail|user(name)?|login|pass(word)?|pwd|token|.*_token|auth.*|session.*|sid|code|otp|key|api[-_]?key|sig(nature)?|hash|secret|jwt|reset.*|verify.*|ticket|utm_.*|gclid|gbraid|wbraid|fbclid|msclkid|dclid|_ga|_gl|mc_eid|mc_cid|srsltid|_kx|ref_?src)$/i;

/** Words a search page puts its query under. */
const SEARCH_PARAMS = ['q', 'query', 'search', 'searchterm', 'search_query', 'searchquery', 'term', 'text', 'keyword', 'keywords', 'k', 'w', 's', 'qs'];

export function parseUrl(url: string): URL | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

/** The address without its fragment, and without sign-in, session or tracking parameters. */
export function cleanUrl(url: string): string {
  const u = parseUrl(url);
  if (!u) return url;
  u.hash = '';
  for (const name of [...new Set(u.searchParams.keys())]) if (DROP_PARAM.test(name)) u.searchParams.delete(name);
  return u.toString();
}

/** The search words in an address, when it has them. */
export function searchTerm(url: string): string | null {
  const u = parseUrl(url);
  if (!u) return null;
  for (const [name, value] of u.searchParams) {
    if (SEARCH_PARAMS.includes(name.toLowerCase()) && value.trim()) return value.trim().slice(0, 80);
  }
  return null;
}

/** One page per address: origin and path, plus the search words on a search page. */
export function pageKey(url: string): string {
  const u = parseUrl(url);
  if (!u) return url;
  const path = u.pathname.replace(/\/+$/, '') || '/';
  const term = searchTerm(url);
  return `${u.origin}${path}${term ? `?q=${term.toLowerCase()}` : ''}`;
}

/** Paths on the way to paying, or after an order: never replayed. */
const CHECKOUT =
  /(^|\/)(checkout|check-out|kasse|payment|payments|pay|order-?confirmation|order-?received|order-?complete|thank-?you|thankyou|confirmation|bestellung|commande|pedido|ordine|bestelling)(\/|$|\.)/i;

/** Account pages: they need the test login, so only a full check opens them. */
const ACCOUNT = /(^|\/)(account|my-?account|myaccount|profile|order-?history|orders|wishlist|wish-list|favourites|favorites|customer|mein-konto|mon-compte|mi-cuenta|il-mio-account|mijn-account)(\/|$|\.)/i;

export function neverReason(url: string): string | null {
  const u = parseUrl(url);
  return u && CHECKOUT.test(u.pathname) ? 'checkout' : null;
}

/** The kind of page, from the page type DY was told and, for search and account pages, the address. */
export function pageKindOf(ctxType: string | null, url: string): PageKind {
  const u = parseUrl(url);
  const path = u?.pathname ?? '/';
  if (ctxType === 'HOMEPAGE') return 'home';
  if (ctxType === 'PRODUCT') return 'product';
  if (ctxType === 'CART') return 'cart';
  if (searchTerm(url) !== null || /(^|\/)(search|suche|recherche|buscar|ricerca|zoeken)(\/|$)/i.test(path)) return 'search';
  if (ctxType === 'CATEGORY') return 'category';
  if (ACCOUNT.test(path)) return 'account';
  if (!ctxType && (path === '/' || path === '')) return 'home';
  return 'other';
}

/** A locale at the start of a path, such as en-gb or de. */
const LOCALE = /^[a-z]{2}([-_][a-z]{2})?$/i;
/** A path part that names a section rather than one item: short, letters only. */
const SECTION = /^[a-z][a-z-]{0,15}$/i;

/** The address with the parts that vary from page to page as *: /products/trail-jacket → /products/*. */
export function urlPattern(url: string): string {
  const u = parseUrl(url);
  if (!u) return url;
  const parts = u.pathname.split('/').filter(Boolean);
  if (!parts.length) return '/';
  const out: string[] = [];
  let i = 0;
  if (parts.length > 1 && LOCALE.test(parts[0])) out.push(parts[i++]);
  const rest = parts.slice(i);
  rest.forEach((p, j) => {
    const ext = /\.[a-z0-9]{2,5}$/i.exec(p)?.[0] ?? '';
    // The first part names the section when it's a word and more follows, or it is the whole path.
    if (j === 0 && SECTION.test(p) && (rest.length > 1 || !/\d/.test(p))) out.push(p);
    else out.push(`*${ext}`);
  });
  return `/${out.join('/')}`;
}

export function pathText(url: string): string {
  const u = parseUrl(url);
  if (!u) return url;
  return `${u.pathname}${u.search}`;
}

// ---- Things never clicked ---------------------------------------------------------------------------------

/** Labels of buttons that place or pay for an order, in the languages DY's customers use most. Never clicked. */
export const ORDER_WORDS =
  /\b(place (my |your |the )?order|pay now|pay securely|complete (my |your |the )?(order|purchase)|confirm (my |your |the )?(order|purchase)|submit (my |your )?order|buy now|zahlungspflichtig|jetzt kaufen|kaufen|bestellung abschließen|bestellen|passer (la |ma )?commande|payer|valider (la |ma )?commande|finalizar compra|confirmar (el )?pedido|realizar (el )?pedido|pagar|completa (l'?)?ordine|conferma (l'?)?ordine|paga ora|bestelling plaatsen|nu betalen)\b/i;

export function placesOrder(label: string): boolean {
  return ORDER_WORDS.test(label);
}

/** A target in a few words, for the panel: "Add to cart", or the tag when it has no label. */
export function targetText(t: Target): string {
  if (t.option) return t.option.label || t.option.value;
  return t.text || t.attrs?.['aria-label'] || t.attrs?.name || t.tag;
}
