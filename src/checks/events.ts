// The Events page: every event DY received in this tab (dpx) and every page view (uia). Events
// that claim one of DY's suggested version 1 types are checked against its schema on dy.dev:
// Add to Cart, Purchase and Sync Cart, and Login with Signup, Newsletter and Identify User, which
// take the same customer ID. Values are compared with DY's other signals, never with the page.
// Each fix is the check catalogue's "Next step" (plan doc, tab 2).

import { groupByPage, pagesOf, sentFromUrl, type DyRequestEntry, type LogEntry, type PageGroup } from '../shared/log.ts';
import { formatGap, formatOffset } from '../shared/text.ts';
import { formatChecks } from './context.ts';
import { consentSteps, dyNoConsent } from './identity.ts';
import { clockOf, isFullLoad, isHarLoad, notesOf } from './setup.ts';
import { BURST_MS, burstsOf, clickedBetween, ctxData, ctxList, FIX_BURST, ctxMoments, ctxText, dpxEvent, eventOrder, FIX_ORDER, isDpx, isUia, ORDER, pageViews, productCtxAt, sameCtx, tabViews, type DyEvent, type EventOrder, type PageView } from './signals.ts';
import { check, dataOf, type Check, type CheckStatus } from './types.ts';

const FIX_NUMBERS = 'Send numbers without quotes';
const FIX_FIELDS = "Add the properties DY's schema for this event needs";
const FIX_STRING = 'Send it as a string, as in the product feed';
const FIX_ATC_VALUE = 'Send price times quantity of the items added';
const FIX_QUANTITY = 'Send how many items were added or removed: 1 or more';
const FIX_CART_VALUE = "Send the whole cart's value: price times quantity of every item";
const FIX_SKUS = "Use the feed's SKU in every event. Items left in the cart from an earlier visit also explain a difference";
const FIX_SKU = 'Check both SKUs in the feed. Picking another variant before adding explains a difference';
const FIX_TXN = 'Send the order number as uniqueTransactionId';
// A section takes several currencies (each event's currency says which), and an event without one
// counts in the section's primary currency (Oscar, 14 Dec 2026). Only a malformed code is a fault.
const FIX_CURRENCY = 'Send currency as a three-letter code such as EUR, or leave it out so DY uses the section’s primary currency';
const FIX_SYNCED = 'Send the same SKU in Add to Cart and in the cart: the product feed’s SKU in both';
const FIX_TWICE = 'Look for a duplicate listener or a second tag';
const FIX_CUID = 'Send the CUID (or hashedEmail), with one CUID type across the section';
const FIX_HASHED_EMAIL = 'Send hashedEmail as the SHA-256 of the lowercased, trimmed email: 64 lowercase hex characters';
const FIX_VIEWS = 'Check the scripts load once per page, and the context changes once per route';
const FIX_NO_VIEW = 'Check that DY’s scripts run on this page and that it sets a context with a type: without them, DY counts no page view';
const FIX_RELOAD = 'Find what loads the page again right after it loaded (a reload or a redirect in the page’s code), and let DY’s script run only on the page the visitor stays on';

/** The same event again within this time is counted as sent twice. */
const TWICE_MS = 1000;
/** Prices within this are the same (DY rounds values to 0.01). */
const CENT = 0.011;

type Kind = 'cart' | 'purchase' | 'sync' | 'identify';

/** The events this build checks, with the label DY's docs give them. */
export const STANDARD: Record<string, { label: string; kind: Kind }> = {
  'add-to-cart-v1': { label: 'Add to Cart', kind: 'cart' },
  'purchase-v1': { label: 'Purchase', kind: 'purchase' },
  'sync-cart-v1': { label: 'Sync Cart', kind: 'sync' },
  'login-v1': { label: 'Login', kind: 'identify' },
  'signup-v1': { label: 'Signup', kind: 'identify' },
  'newsletter-subscription-v1': { label: 'Newsletter', kind: 'identify' },
  'identify-v1': { label: 'Identify User', kind: 'identify' },
};

const REVENUE = new Set(['add-to-cart-v1', 'purchase-v1', 'sync-cart-v1', 'remove-from-cart-v1']);

export type EventStatus = 'ok' | 'differs' | 'custom' | 'unknown';

/** One property as sent, and what was checked about it. */
export interface PropRow {
  key: string;
  sent: string;
  /** What was found, such as "a number" or "the context's SKU". Empty when nothing is checked. */
  check: string;
  status: CheckStatus | null;
  fix?: string;
  /** A line inside a list, such as one item of the cart. */
  sub?: boolean;
}

export interface EventRow {
  id: string;
  t: number;
  /** Milliseconds from the start of its page load. */
  at: number;
  source: 'dpx' | 'uia';
  name: string;
  dyType: string | null;
  /** DY's label for a standard event this build checks, such as Add to Cart. */
  label: string | null;
  status: EventStatus;
  /** The properties that matter, on one line. */
  summary: string;
  props: PropRow[];
  /** Checks not tied to one property, such as a repeat within a second. */
  checks: Check[];
  /** How many checks differ, of how many ran. */
  differs: number;
  checked: number;
  /** The next step for the first check that differs. */
  fix: string | null;
  entry: DyRequestEntry;
}

export interface EventGroup {
  t: number;
  url: string;
  path: string;
  /** The page type DY was told on this load. */
  type: string | null;
  rows: EventRow[];
  /** Page views on this load, and Sync Cart where the site uses it. */
  checks: Check[];
  /** The load's start is no longer in the log, which keeps the newest entries. */
  cut: boolean;
  /** When the page load this page belongs to started (its first page's t). */
  load: number;
  /** Reached without a page load: a single-page site moved here. */
  moved: boolean;
}

export interface EventsReport {
  /** Page loads, newest first, and rows newest first within a load. */
  groups: EventGroup[];
  /** Across the tab: currency, CUID type and Sync Cart on every load. */
  checks: Check[];
  counts: { all: number; dpx: number; uia: number; differs: number };
  since: number | null;
  pages: number;
}

const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const round2 = (n: number): number => Math.round(n * 100) / 100;
const money = (n: number): string => String(round2(n));
const isMissing = (v: unknown): boolean => v === undefined || v === null;

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** A value as sent, on one short line. */
function shown(v: unknown, max = 60): string {
  const text = typeof v === 'string' ? JSON.stringify(v) : v === undefined ? '(not sent)' : JSON.stringify(v) ?? String(v);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function row(key: string, v: unknown, check: string, status: CheckStatus | null, fix?: string): PropRow {
  return { key, sent: shown(v), check, status, ...(status === 'differs' && fix ? { fix } : {}) };
}

/** A number DY needs: not text, not missing when required. Null when optional and not sent. */
function numberRow(key: string, v: unknown, required: boolean): PropRow | null {
  if (isMissing(v)) return required ? row(key, v, 'Missing', 'differs', FIX_FIELDS) : null;
  if (typeof v === 'string') return row(key, v, v.trim() !== '' && Number.isFinite(Number(v)) ? 'Text, not a number' : 'Not a number', 'differs', FIX_NUMBERS);
  if (typeof v !== 'number' || !Number.isFinite(v)) return row(key, v, 'Not a number', 'differs', FIX_NUMBERS);
  return row(key, v, 'A number', 'ok');
}

function stringRow(key: string, v: unknown, required: boolean): PropRow | null {
  if (isMissing(v) || v === '') return required ? row(key, v, v === '' ? 'Empty' : 'Missing', 'differs', FIX_FIELDS) : null;
  if (typeof v !== 'string') return row(key, v, `A ${typeof v}, not a string`, 'differs', FIX_STRING);
  return row(key, v, 'A string', 'ok');
}

interface CartItem {
  productId: string | null;
  quantity: number | null;
  itemPrice: number | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function cartItems(cart: unknown): CartItem[] | null {
  if (!Array.isArray(cart)) return null;
  return cart.map((x) => {
    const o = dataOf(x);
    return { productId: isMissing(o.productId) || o.productId === '' ? null : String(o.productId), quantity: num(o.quantity), itemPrice: num(o.itemPrice) };
  });
}

/** The cart's total, when every item has a price and a quantity. */
function cartTotal(items: CartItem[]): number | null {
  if (!items.every((x) => x.quantity !== null && x.itemPrice !== null)) return null;
  return round2(items.reduce((sum, x) => sum + x.itemPrice! * x.quantity!, 0));
}

/** The cart, as a line for the list and a line for each item. */
function cartRows(cart: unknown, required: boolean): PropRow[] {
  if (isMissing(cart)) return required ? [row('cart', cart, 'Missing', 'differs', FIX_FIELDS)] : [];
  if (!Array.isArray(cart)) return [row('cart', cart, 'Not a list of items', 'differs', FIX_FIELDS)];
  const out: PropRow[] = [];
  const problems: string[] = [];
  cart.forEach((x, i) => {
    const o = dataOf(x);
    const odd: string[] = [];
    let fix = FIX_FIELDS;
    if (isMissing(o.productId) || o.productId === '') odd.push('no productId');
    else if (typeof o.productId !== 'string') {
      odd.push(`productId is a ${typeof o.productId}`);
      fix = FIX_STRING;
    }
    for (const key of ['quantity', 'itemPrice'] as const) {
      if (isMissing(o[key])) odd.push(`no ${key}`);
      else if (typeof o[key] !== 'number') {
        odd.push(`${key} is ${typeof o[key] === 'string' ? 'text' : `a ${typeof o[key]}`}`);
        fix = FIX_NUMBERS;
      }
    }
    const text = `${isMissing(o.productId) ? '?' : String(o.productId)} × ${isMissing(o.quantity) ? '?' : String(o.quantity)} at ${isMissing(o.itemPrice) ? '?' : String(o.itemPrice)}`;
    out.push({ key: `item ${i + 1}`, sent: text, check: odd.length ? odd.join(', ') : 'Complete', status: odd.length ? 'differs' : 'ok', ...(odd.length ? { fix } : {}), sub: true });
    if (odd.length) problems.push(`item ${i + 1}`);
  });
  out.unshift({
    key: 'cart',
    sent: plural(cart.length, 'item'),
    check: !cart.length ? 'Empty cart' : problems.length ? `${list(problems)} incomplete` : 'Every item complete',
    status: problems.length ? 'differs' : 'ok',
    ...(problems.length ? { fix: out.find((x) => x.status === 'differs')?.fix ?? FIX_FIELDS } : {}),
  });
  return out;
}

/** Replace a row's verdict with a more telling one, unless its type was already wrong. */
function refine(rows: PropRow[], key: string, check: string, status: CheckStatus, fix?: string): void {
  const r = rows.find((x) => x.key === key);
  if (!r || r.status === 'differs') return;
  r.check = check;
  r.status = status;
  if (status === 'differs' && fix) r.fix = fix;
  else delete r.fix;
}

/** hashedEmail on an identify event: the SHA-256 of the visitor's email, as 64 lowercase hex characters. */
function hashedEmailRow(v: unknown, key = 'hashedEmail'): PropRow {
  if (v === '') return row(key, v, 'Empty', 'differs', FIX_HASHED_EMAIL);
  if (typeof v !== 'string') return row(key, v, `A ${typeof v}, not a string`, 'differs', FIX_HASHED_EMAIL);
  if (/^[0-9a-f]{64}$/.test(v)) return row(key, v, 'A SHA-256 hash (64 hex characters)', 'ok');
  if (v.includes('@')) return row(key, v, 'A plain email, not hashed', 'differs', FIX_HASHED_EMAIL);
  if (/^[0-9a-fA-F]{64}$/.test(v)) return row(key, v, 'Upper-case hex: DY matches the lower-case SHA-256', 'differs', FIX_HASHED_EMAIL);
  if (/^[0-9a-fA-F]+$/.test(v)) return row(key, v, `${v.length} hex characters, not SHA-256's 64`, 'differs', FIX_HASHED_EMAIL);
  return row(key, v, 'Not a SHA-256 hash (64 hex characters)', 'differs', FIX_HASHED_EMAIL);
}

/**
 * The hashed email an identify event sent (hashedEmail, or cuid with cuidType "he") against the
 * test login's email, when Go-live QA signed in with it: the bridge notes only its SHA-256 (0.7.41).
 */
function testLoginRow(rows: PropRow[], p: Record<string, unknown>, hashes: string[]): void {
  if (!hashes.length) return;
  const key = typeof p.hashedEmail === 'string' && p.hashedEmail ? 'hashedEmail' : p.cuidType === 'he' ? 'cuid' : null;
  if (!key) return;
  const v = p[key];
  if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) return;
  if (hashes.includes(v)) refine(rows, key, "The test login's email, hashed", 'ok');
  else refine(rows, key, "Not the SHA-256 of the test login's email (lowercased). Another account, or the email wasn't lowercased and trimmed before hashing", 'differs', FIX_HASHED_EMAIL);
}

/** What was sent and checked, per standard event. */
function schemaRows(kind: Kind, p: Record<string, unknown>): PropRow[] {
  const rows: Array<PropRow | null> = [];
  if (kind === 'identify') {
    const cuid = p.cuid;
    const he = p.hashedEmail;
    const heSent = !isMissing(he) && he !== '';
    // DY takes hashedEmail (SHA-256 of the email) in place of cuid on these events. The tool can't
    // know the email, so it checks the shape: 64 lowercase hex characters.
    if (!isMissing(he)) rows.push(hashedEmailRow(he));
    if (heSent && (isMissing(cuid) || cuid === '')) {
      rows.push(row('cuid', cuid, 'Not needed: hashedEmail identifies the visitor', 'ok'));
    } else {
      let r = stringRow('cuid', cuid, true);
      if (r?.status === 'differs' && (isMissing(cuid) || cuid === '')) r = row('cuid', cuid, 'Missing, with no hashedEmail: DY records a login with no one logged in', 'differs', FIX_CUID);
      // cuidType "he": the cuid is a hashed email, so it must be SHA-256 like hashedEmail (0.7.41).
      else if (p.cuidType === 'he') r = hashedEmailRow(cuid, 'cuid');
      else if (typeof cuid === 'string' && cuid.includes('/')) r = row('cuid', cuid, 'Contains /, which DY doesn\'t accept', 'differs', FIX_CUID);
      else if (typeof cuid === 'string' && cuid.length > 250) r = row('cuid', cuid, `${cuid.length} characters, over DY's 250`, 'differs', FIX_CUID);
      rows.push(r);
      rows.push(isMissing(p.cuidType) ? row('cuidType', p.cuidType, 'Not sent, so DY uses the type id', 'ok') : stringRow('cuidType', p.cuidType, false));
    }
    if (!isMissing(p.secondaryIdentifiers)) rows.push(row('secondaryIdentifiers', p.secondaryIdentifiers, Array.isArray(p.secondaryIdentifiers) ? 'A list' : 'Not a list', Array.isArray(p.secondaryIdentifiers) ? 'ok' : 'differs', FIX_FIELDS));
    return rows.filter((x): x is PropRow => !!x);
  }
  rows.push(numberRow('value', p.value, true));
  rows.push(isMissing(p.currency) ? null
    : typeof p.currency === 'string' && /^[A-Z]{3}$/.test(p.currency) ? row('currency', p.currency, 'A currency code', 'ok')
      : row('currency', p.currency, 'Not a three-letter currency code', 'differs', FIX_CURRENCY));
  if (kind === 'cart') {
    rows.push(stringRow('productId', p.productId, true));
    const q = numberRow('quantity', p.quantity, true);
    // Adding or removing nothing isn't an add or a removal: DY counts the items it's told of.
    rows.push(q?.status === 'ok' && typeof p.quantity === 'number' && p.quantity <= 0 ? row('quantity', p.quantity, `${p.quantity}: no item added or removed`, 'differs', FIX_QUANTITY) : q);
  }
  if (kind === 'purchase') {
    const id = p.uniqueTransactionId;
    rows.push(isMissing(id) || id === '' ? row('uniqueTransactionId', id, 'Missing, so a reload counts the revenue twice', 'differs', FIX_TXN)
      : typeof id !== 'string' && typeof id !== 'number' ? row('uniqueTransactionId', id, 'Not a string', 'differs', FIX_TXN)
        : String(id).length > 64 ? row('uniqueTransactionId', id, `${String(id).length} characters, over DY's 64`, 'differs', FIX_TXN)
          : row('uniqueTransactionId', id, typeof id === 'number' ? 'A number; DY reads it as text' : 'A string', 'ok'));
  }
  const out = rows.filter((x): x is PropRow => !!x);
  out.push(...cartRows(p.cart, kind !== 'cart'));
  return out;
}

/** Add to Cart's value against the price and quantity it sent for the items added. */
function addValue(rows: PropRow[], p: Record<string, unknown>): void {
  const items = cartItems(p.cart);
  const value = num(p.value);
  const quantity = num(p.quantity);
  if (value === null) {
    // Missing: name the value the cart line it sent points to, so the fix is concrete.
    const line = items?.find((x) => x.productId !== null && x.productId === String(p.productId ?? ''));
    if (line && line.itemPrice !== null && quantity !== null && quantity > 0) {
      const r = rows.find((x) => x.key === 'value');
      if (r && isMissing(p.value)) {
        r.check = `Missing. Its cart line gives price × quantity: ${money(line.itemPrice)} × ${quantity} = ${money(line.itemPrice * quantity)}`;
        r.fix = `${FIX_ATC_VALUE}, as a number: here ${money(line.itemPrice * quantity)}`;
      }
    }
    return;
  }
  if (!items) {
    refine(rows, 'value', 'A number; no cart sent to compare it with', 'ok');
    return;
  }
  const item = items.find((x) => x.productId !== null && x.productId === String(p.productId ?? ''));
  if (!item || item.itemPrice === null || quantity === null) {
    refine(rows, 'value', "A number; the cart has no price for this SKU to compare with", 'unknown');
    return;
  }
  const expect = round2(item.itemPrice * quantity);
  const whole = cartTotal(items);
  if (Math.abs(value - expect) <= CENT) refine(rows, 'value', `Price × quantity: ${money(item.itemPrice)} × ${quantity}`, 'ok');
  else if (whole !== null && Math.abs(value - whole) <= CENT && Math.abs(whole - expect) > CENT) refine(rows, 'value', `The whole cart (${money(whole)}), not the items added (${money(expect)})`, 'differs', FIX_ATC_VALUE);
  else refine(rows, 'value', `Price × quantity is ${money(expect)}. A discount on the item explains a difference`, 'differs', FIX_ATC_VALUE);
}

/** Purchase and Sync Cart: value against the cart's items. */
function cartValue(rows: PropRow[], kind: Kind, p: Record<string, unknown>): void {
  const items = cartItems(p.cart);
  const value = num(p.value);
  if (value === null || !items) return;
  const total = cartTotal(items);
  if (total === null) return;
  // A cent's rounding is allowed on items, not on an empty cart: 0.01 there is a stand-in, not a total.
  if (!items.length && value !== 0 && kind === 'sync') refine(rows, 'value', 'The cart is empty, so its value is 0', 'differs', FIX_CART_VALUE);
  else if (Math.abs(value - total) <= (items.length ? CENT : 0)) refine(rows, 'value', `The items add up to it (${money(total)})`, 'ok');
  else if (kind === 'sync') refine(rows, 'value', `The items add up to ${money(total)}`, 'differs', FIX_CART_VALUE);
  else refine(rows, 'value', `The items add up to ${money(total)}. Shipping, tax or a discount explain a difference: compare with the order total on the page`, 'unknown');
}

/** The SKUs added to the cart in this visit up to a time, minus those removed since. */
/**
 * The SKUs DY's own events put in the cart before an event: each Add to Cart, less each Remove
 * from Cart, and every item an earlier event's cart listed (items from earlier visits included).
 */
function addedBy(events: Array<{ e: LogEntry; t: number; dyType: string | null; id: unknown; cart: string[] | null }>, upTo: LogEntry): { skus: Set<string>; adds: number; listed: number } {
  const skus = new Set<string>();
  let adds = 0;
  let listed = 0;
  for (const ev of events) {
    if (ev.e === upTo || ev.t > upTo.t) break;
    if (ev.cart) {
      for (const sku of ev.cart) skus.add(sku);
      listed++;
    }
    if (isMissing(ev.id) || ev.id === '') continue;
    if (ev.dyType === 'add-to-cart-v1') {
      skus.add(String(ev.id));
      adds++;
    } else if (ev.dyType === 'remove-from-cart-v1') skus.delete(String(ev.id));
  }
  return { skus, adds, listed };
}

/** SKUs an Add to Cart sent since the last Sync Cart or Purchase before an event (less removals), with when. */
function addedSince(events: Array<{ e: LogEntry; t: number; dyType: string | null; id: unknown }>, upTo: LogEntry): Map<string, number> {
  const added = new Map<string, number>();
  for (const ev of events) {
    if (ev.e === upTo || ev.t > upTo.t) break;
    if (ev.dyType === 'sync-cart-v1' || ev.dyType === 'purchase-v1') added.clear();
    if (isMissing(ev.id) || ev.id === '') continue;
    if (ev.dyType === 'add-to-cart-v1') added.set(String(ev.id), ev.t);
    else if (ev.dyType === 'remove-from-cart-v1') added.delete(String(ev.id));
  }
  return added;
}

/** "13:43:23", in the browser's time zone. */
const clock = (t: number): string => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function finish(r: Omit<EventRow, 'status' | 'differs' | 'checked' | 'fix'>, custom: boolean): EventRow {
  const all: Array<{ status: CheckStatus | null; fix?: string }> = [...r.props, ...r.checks];
  const ran = all.filter((x) => x.status !== null && x.status !== 'na');
  const differs = ran.filter((x) => x.status === 'differs');
  const status: EventStatus = differs.length ? 'differs' : custom ? 'custom' : ran.some((x) => x.status === 'unknown') || !ran.length ? 'unknown' : 'ok';
  return { ...r, status, differs: differs.length, checked: ran.length, fix: differs.find((x) => x.fix)?.fix ?? null };
}

/** The properties that matter, on one line. */
function summaryOf(kind: Kind | null, p: Record<string, unknown> | null): string {
  if (!p) return 'No properties';
  const bits = (keys: string[]) => keys.filter((k) => !isMissing(p[k])).map((k) => `${k} ${typeof p[k] === 'string' ? p[k] : JSON.stringify(p[k])}`);
  const items = Array.isArray(p.cart) ? [plural(p.cart.length, 'item')] : [];
  if (kind === 'cart') return [...bits(['productId', 'quantity', 'value']), ...items].join(' · ');
  if (kind === 'purchase') return [...bits(['uniqueTransactionId', 'value']), ...items].join(' · ');
  if (kind === 'sync') return [...items, ...bits(['value'])].join(' · ');
  if (kind === 'identify') {
    const cuid = !isMissing(p.cuid) && p.cuid !== '';
    const he = !isMissing(p.hashedEmail) && p.hashedEmail !== '';
    return [...bits(['cuidType']), cuid ? 'cuid sent' : he ? 'hashedEmail sent' : 'no cuid'].concat(cuid && he ? ['hashedEmail sent'] : []).join(' · ');
  }
  const rest = Object.keys(p).filter((k) => k !== 'dyType');
  return rest.length ? rest.slice(0, 4).map((k) => `${k} ${typeof p[k] === 'string' ? p[k] : JSON.stringify(p[k])}`).join(' · ').slice(0, 160) : 'No properties';
}

/** Chrome loaded this page out of sight, ahead of a click (prerender). */
function prerendered(group: PageGroup): boolean {
  return notesOf(group.entries, 'start').some((n) => dataOf(n.data).prerendering === true);
}

export function eventsReport(log: LogEntry[]): EventsReport {
  const groups = groupByPage(log);
  const dpxAll = log.filter(isDpx).sort((a, b) => a.t - b.t);
  const decoded = new Map(dpxAll.map((e) => [e, dpxEvent(e)]));
  // The test login's email as SHA-256, noted when Go-live QA signed in with it (never the email).
  const logins = log.filter((e): e is Extract<LogEntry, { k: 'note' }> => e.k === 'note' && e.kind === 'test-login')
    .map((e) => ({ t: e.t, hash: String(dataOf(e.data).emailHash ?? '') })).filter((x) => /^[0-9a-f]{64}$/.test(x.hash));
  const timeline = dpxAll.map((e) => {
    const p = decoded.get(e)!.props;
    const cart = Array.isArray(p?.cart) ? (cartItems(p!.cart) ?? []).map((x) => x.productId).filter((x): x is string => !!x) : null;
    return { e, t: e.t, dyType: decoded.get(e)!.dyType, id: p?.productId, cart };
  });
  const out: EventGroup[] = [];
  const syncLoads: Array<{ group: EventGroup; has: boolean }> = [];
  const allViews = tabViews(groups);
  const orders: EventOrder[] = [];
  // The last page view of the page load before, to spot a page that loaded itself again at once.
  let before: { view: PageView; group: PageGroup } | null = null;

  // A HAR's last page load: the file may end before its page view was sent.
  const lastHar = groups.filter(isHarLoad).at(-1) ?? null;
  for (const group of groups) {
    const dpx = group.entries.filter(isDpx);
    const uia = group.entries.filter(isUia);
    if (!group.page && !dpx.length && !uia.length) continue;
    // Read from a HAR: requests only, so clicks between page views aren't known.
    const har = isHarLoad(group);
    const { rel } = clockOf(group);
    const moments = ctxMoments(group);
    const views = pageViews(group);
    const rows: EventRow[] = [];
    // Page views that came in a burst: each after the first, and the run it belongs to.
    const bursts = burstsOf(group, views, (v) => v.e.t);
    // This load began right after the last load's page view, with no click of the visitor's: the
    // page loaded itself again (a reload or a script's redirect), and DY counted both. A page Chrome
    // loaded ahead of a click isn't judged: its page view came before the visitor chose it.
    const reload = (() => {
      const prev = before;
      const first = views[0];
      if (!prev || !first || !group.page || !isFullLoad(group) || group.page.speculative || prerendered(group)) return null;
      const gap = group.page.t - prev.view.e.t;
      if (gap < 0 || gap > BURST_MS) return null;
      const from = prev.view.e.t - BURST_MS;
      if (clickedBetween(prev.group, from, first.e.t) || clickedBetween(group, from, first.e.t)) return null;
      return { prev: prev.view, gap };
    })();
    if (isFullLoad(group) && views.length) before = { view: views.at(-1)!, group };
    else if (isFullLoad(group)) before = null;

    for (const v of views) {
      const ctx = v.ctx;
      const checks: Check[] = [];
      // A burst or a reload is judged once, for the load, by event.views (it names the page views).
      const props = ctx ? keyRows(ctx.raw) : [];
      if (ctx) {
        // Each format check sits on the property it is about.
        for (const c of formatChecks(ctx)) {
          const key = c.id.replace(/^context\./, '');
          const r = props.find((x) => x.key === key);
          if (!r) {
            if (c.status !== 'ok') checks.push(c);
            continue;
          }
          r.status = c.status;
          r.check = c.status === 'ok' ? c.detail.replace(/[:.,].*$/, '') : c.detail.replace(/\.$/, '');
          if (c.status === 'differs' && c.fix) r.fix = c.fix;
        }
      } else checks.push(check('event.ctx', 'Carries the page context', 'unknown', 'No ctx in this page view.'));
      if (v.e.error) checks.push(check('event.sent', 'Reached DY', 'differs', `Not delivered: ${v.e.error}.`));
      rows.push(finish({
        id: v.e.id, t: v.e.t, at: v.at, source: 'uia', name: 'Page view', dyType: null, label: null,
        summary: ctx ? ctxText(ctx) : 'No context',
        props, checks, entry: v.e,
      }, false));
    }

    const purchases: Array<{ e: DyRequestEntry; id: string | null }> = [];
    for (const e of dpx) {
      const ev = decoded.get(e)!;
      const std = ev.dyType ? STANDARD[ev.dyType] ?? null : null;
      const p = ev.props ?? {};
      const checks: Check[] = [];
      let props: PropRow[];
      if (std) {
        props = schemaRows(std.kind, p);
        if (std.kind === 'identify') testLoginRow(props, p, logins.filter((x) => x.t <= e.t).map((x) => x.hash));
        if (std.kind === 'cart') {
          addValue(props, p);
          // The SKU added on a product page is the SKU in its context (not a CART it switched to).
          const ctx = productCtxAt(moments, views, e.t);
          if (ctx && typeof p.productId === 'string') {
            const sku = ctxData(ctx)[0];
            const raw = Array.isArray(ctx.data) ? (ctx.data as unknown[])[0] : undefined;
            if (p.productId === sku) refine(props, 'productId', "The product page's SKU", 'ok');
            else refine(props, 'productId', `The context says ${sku === undefined ? 'no SKU' : shown(raw)}`, 'differs', FIX_SKU);
          }
          if (ev.dyType === 'add-to-cart-v1') {
            const order = eventOrder(allViews, groups, group, e, 'Add to Cart');
            orders.push(order);
            checks.push(check('event.order', ORDER, order.status, order.detail, order.status === 'differs' ? FIX_ORDER : undefined));
          }
        } else if (std.kind === 'purchase' || std.kind === 'sync') {
          cartValue(props, std.kind, p);
          const items = cartItems(p.cart);
          if (items?.length) {
            const { skus, adds, listed } = addedBy(timeline, e);
            const label = 'Every SKU matches an earlier cart event';
            const never = [...new Set(items.map((x) => x.productId).filter((x): x is string => !!x && !skus.has(x)))];
            checks.push(!adds && !listed ? check('event.skus', label, 'unknown', 'No Add to Cart in this visit to compare with.')
              : never.length ? check('event.skus', label, 'differs', `${list(never)} ${never.length === 1 ? 'is' : 'are'} in the cart, but no Add to Cart in this visit sent ${never.length === 1 ? 'it' : 'them'}, and no earlier cart listed ${never.length === 1 ? 'it' : 'them'}.`, FIX_SKUS)
                : check('event.skus', label, 'ok', `${items.length === 1 ? 'The SKU matches' : `All ${plural(items.length, 'SKU')} match`} an Add to Cart${listed ? ' or an earlier cart' : ''}.`));
          }
          if (std.kind === 'sync' && items) {
            const added = addedSince(timeline, e);
            if (added.size) {
              const inCart = new Set(items.map((x) => x.productId));
              const left = [...added.keys()].filter((sku) => !inCart.has(sku));
              checks.push(check('event.synced', 'Lists what was just added', left.length ? 'differs' : 'ok', left.length
                ? `${list(left)} ${left.length === 1 ? 'was' : 'were'} added at ${list(left.map((sku) => clock(added.get(sku)!)))}, but ${left.length === 1 ? 'isn’t' : 'aren’t'} in this cart.`
                : `${added.size === 1 ? 'The SKU' : `All ${plural(added.size, 'SKU')}`} added since the last cart ${added.size === 1 ? 'is' : 'are'} in it.`, left.length ? FIX_SYNCED : undefined));
            }
          }
          if (std.kind === 'purchase') {
            const id = isMissing(p.uniqueTransactionId) || p.uniqueTransactionId === '' ? null : String(p.uniqueTransactionId);
            const before = purchases.length;
            if (before) {
              const same = id !== null && purchases.some((x) => x.id === id);
              checks.push(check('purchase.once', 'One Purchase per order', 'differs', same
                ? `Purchase number ${before + 1} on this page, with the same uniqueTransactionId. DY drops the repeat, but the page fires it again.`
                : `Purchase number ${before + 1} on this page, ${id ? 'with another' : 'with no'} uniqueTransactionId, so DY counts the revenue again.`, same ? FIX_TWICE : FIX_TXN));
            }
            purchases.push({ e, id });
          }
        }
      } else {
        props = Object.keys(p).filter((k) => k !== 'dyType').map((k) => row(k, p[k], '', null));
        if (ev.dyType) checks.push(check('event.type', 'Checked in this build', 'unknown', `${ev.dyType} is a standard event this build doesn't check yet.`));
      }
      // The same event with the same properties again within a second.
      const twin = dpxAll.slice(0, dpxAll.indexOf(e)).reverse().find((x) => e.t - x.t <= TWICE_MS && sameEvent(decoded.get(x)!, ev));
      if (twin) checks.push(check('event.twice', 'Sent once per action', 'differs', `The same event, with the same properties, was sent ${Math.round(e.t - twin.t)} ms earlier.`, FIX_TWICE));
      if (e.error) checks.push(check('event.sent', 'Reached DY', 'differs', `Not delivered: ${e.error}.`));
      rows.push(finish({
        id: e.id, t: e.t, at: rel(e.t), source: 'dpx', name: ev.name, dyType: ev.dyType, label: std?.label ?? null,
        summary: summaryOf(std?.kind ?? null, ev.props), props, checks, entry: e,
      }, !ev.dyType));
    }
    rows.sort((a, b) => b.t - a.t);

    // Page views on this load: one per context the load had, as DY counts a page view per change.
    const loadChecks: Check[] = [];
    const watched = isFullLoad(group);
    // A HAR has no script-load notes: its successful request for DY's script stands in.
    const ranDy = uia.length > 0 || notesOf(group.entries, 'script-load').some((n) => /\/api_(dynamic|static)\.js/.test(String(dataOf(n.data).src ?? ''))) ||
      (har && group.entries.some((e) => e.k === 'dy' && /\/api_(dynamic|static)\.js/.test(e.path) && !e.error && (e.status === undefined || e.status < 400)));
    // A page request Chrome replaced before it loaded has no page views of its own.
    if (group.page && ranDy && (watched || har || uia.length)) {
      const VIEWS = 'One page view per page load and context change, never several at once';
      const expected = Math.max(1, moments.length);
      const odd = views.filter((x) => x.ctx && moments.length && !moments.some((m) => sameCtx(m.ctx, x.ctx)));
      const burst = bursts[0];
      const burstText = burst
        ? `${plural(burst.length, 'page view')} within ${formatGap(burst.at(-1)!.e.t - burst[0].e.t)} at ${formatOffset(burst[0].at)}, with no click between them: ${ctxList(burst.map((x) => x.ctx))}${bursts.length > 1 ? `, and ${plural(bursts.length - 1, 'more burst')} later` : ''}. DY counts each one.`
        : '';
      const reloadText = reload
        ? `This page load began ${formatGap(reload.gap)} after the page before sent its page view, with no click between: the page loaded itself again, and DY counted a page view on each.`
        : '';
      const tooMany = watched && uia.length > expected;
      const parts = [
        reloadText,
        tooMany
          ? `${plural(uia.length, 'page view')} for ${plural(expected, 'context')} on this page load.${odd.length ? ` The one at ${formatOffset(odd[0].at)} carried ${ctxText(odd[0].ctx)}, which the page never set.` : ''}${burst
            ? ` ${burst.length === uia.length ? (burst.length === 2 ? 'Both' : `All ${burst.length}`) : `${burst.length} of them`} came within ${formatGap(burst.at(-1)!.e.t - burst[0].e.t)}, with no click between${bursts.length > 1 ? `, and ${plural(bursts.length - 1, 'more burst')} came later` : ''}.`
            : ''}`
          : burstText,
      ].filter(Boolean);
      const fixes = [reload ? FIX_RELOAD : '', tooMany ? FIX_VIEWS : burst ? FIX_BURST : ''].filter(Boolean);
      // With active cookie consent, DY collects nothing for a visitor who hasn't consented, page views included.
      const consents = consentSteps(group).map((x) => x.accepted);
      const declined = consents.length > 0 && consents.includes(false);
      // DY's own word: its script started this load with noConsent=true (the page's value had no
      // accepted: true, or none at all), so it sends no page view until it's told otherwise.
      const noConsent = !declined && !consents.includes(true) && dyNoConsent(group) === true;
      loadChecks.push(!uia.length && har && group === lastHar
        ? check('event.views', VIEWS, 'unknown', 'No uia page view on this page load, but it’s the last in the HAR, which may end before DY sent one.')
        : !uia.length && declined && !consents.includes(true)
        ? check('event.views', VIEWS, 'na', 'No page view, as expected: the page set DY.userActiveConsent to accepted: false, and DY collects nothing until the visitor consents.')
        : !uia.length && noConsent
        ? check('event.views', VIEWS, 'na', `No page view: DY’s script started this load with noConsent=true${consents.length ? ', as DY.userActiveConsent had no accepted: true' : ''}, and DY collects nothing until it’s told the visitor consented. If the visitor accepted the cookie banner, Identity says whether that reached DY.`)
        : !uia.length && declined
        ? check('event.views', VIEWS, 'unknown', 'No page view. The visitor consented during this page load, after DY.userActiveConsent was accepted: false; DY may count its first page view on the next load.')
        : !uia.length
        ? check('event.views', VIEWS, 'differs', 'No uia page view on this page load.', FIX_NO_VIEW)
        : har && burst && !reload && !tooMany
          ? check('event.views', VIEWS, 'unknown', `${burstText.replace(', with no click between them', '')} A HAR doesn’t show clicks, so whether the visitor clicked between them isn’t known.`, FIX_BURST)
        : parts.length
          ? check('event.views', VIEWS, 'differs', parts.join(' '), fixes.join('. '))
          : check('event.views', VIEWS, 'ok', watched ? `${plural(uia.length, 'page view')}, ${uia.length === 1 ? 'for one context' : `one for each of ${expected} contexts`}.` : `${plural(uia.length, 'page view')}.`));
    }
    // A load whose start fell out of the log: DY's requests still name the page.
    const loadUrl = group.page?.url ?? group.entries.map(sentFromUrl).find((x): x is string => !!x) ?? '';
    const loadT = group.page?.t ?? rows.at(-1)?.t ?? 0;
    // Each page the visitor saw in the load gets its own group; the load's checks sit on its first.
    const pages = pagesOf(group);
    const pageOf = new Map<LogEntry, number>();
    pages.forEach((p, i) => p.entries.forEach((e) => pageOf.set(e, i)));
    pages.forEach((p, i) => {
      const own = rows.filter((x) => (pageOf.get(x.entry) ?? 0) === i);
      const ownViews = views.filter((v) => (pageOf.get(v.e) ?? 0) === i);
      const ownMoments = moments.filter((m) => m.t >= p.t && (i + 1 >= pages.length || m.t < pages[i + 1].t));
      const type = (ownViews.filter((x) => x.ctx).at(-1)?.ctx ?? ownMoments.at(-1)?.ctx ?? (pages.length === 1 ? moments.at(-1)?.ctx : null) ?? null)?.type ?? null;
      const url = i === 0 ? loadUrl : p.url;
      const eg: EventGroup = {
        t: i === 0 ? loadT : p.t, url, path: url ? pathOf(url) : 'An earlier page', type, rows: own,
        checks: i === 0 ? loadChecks : [], cut: !group.page && i === 0, load: loadT, moved: p.moved,
      };
      if (i === 0 && group.page && uia.length) syncLoads.push({ group: eg, has: dpx.some((e) => decoded.get(e)!.dyType === 'sync-cart-v1') });
      if (own.length || eg.checks.length) out.push(eg);
    });
  }

  // Across the tab.
  const tabChecks: Check[] = [];
  // Sync Cart is optional (Oscar, 14 Dec 2026): some sites send it on every page load, some after
  // each cart change, some never. Whether and when it's sent is a note; its values are what's checked.
  if (syncLoads.length) {
    const SYNC = 'Sync Cart (optional)';
    const sent = syncLoads.filter((x) => x.has).length;
    const syncs = dpxAll.filter((e) => decoded.get(e)!.dyType === 'sync-cart-v1').length;
    tabChecks.push(check('event.sync', SYNC, 'na', syncs
      ? `Sent ${plural(syncs, 'time')}, on ${sent} of ${plural(syncLoads.length, 'page load')}. Not every site needs it, and some send it after each cart change instead; its values are checked on each event.`
      : 'Not sent in this visit. Not every site needs it, and some send it only after a cart change.'));
  }
  if (orders.length) {
    const late = orders.filter((o) => o.status === 'differs').length;
    const closest = orders.filter((o) => o.spare !== null).sort((a, b) => a.spare! - b.spare!)[0];
    tabChecks.push(late
      ? check('event.order', ORDER, 'differs', `${orders.length === 1 ? 'The Add to Cart' : `${late} of ${orders.length} Add to Cart events`} reached DY after the next page context, so DY credits ${late === 1 ? 'it' : 'them'} to that context's campaigns.`, FIX_ORDER)
      : orders.some((o) => o.status === 'unknown')
        ? check('event.order', ORDER, 'unknown', `${orders.length === 1 ? 'The Add to Cart' : `${orders.filter((o) => o.status === 'unknown').length} of ${orders.length} Add to Cart events`} had no page view before ${orders.length === 1 ? 'it' : 'them'} in the log.`)
        : check('event.order', ORDER, 'ok', `${orders.length === 1 ? 'The Add to Cart' : `All ${orders.length} Add to Cart events`} reached DY before the next page context${closest ? `, the closest ${formatGap(closest.spare!)} before it` : ''}.`));
  }
  const revenue = dpxAll.map((e) => decoded.get(e)!).filter((ev) => ev.dyType && REVENUE.has(ev.dyType));
  if (revenue.length) {
    const CUR = 'Currency on revenue events';
    const codes = revenue.map((ev) => (isMissing(ev.props?.currency) ? null : String(ev.props!.currency)));
    const sent = [...new Set(codes.filter((x): x is string => x !== null))];
    const none = codes.filter((x) => x === null).length;
    const count = (c: string) => codes.filter((x) => x === c).length;
    const seen = sent.length === 1
      ? `${sent[0]} on ${none ? `${codes.length - none} of ${plural(codes.length, 'revenue event')}` : codes.length === 1 ? 'the revenue event' : `all ${codes.length} revenue events`}`
      : `${list(sent.map((c) => `${c} on ${count(c)}`))} of ${plural(codes.length, 'revenue event')}`;
    // Several currencies are fine. A basket that changes currency mid-visit (a market switch, say)
    // is shown as a note, not a fault: DY takes each event in the currency it names.
    const order = codes.filter((x): x is string => x !== null);
    const switches = order.filter((c, i) => i > 0 && c !== order[i - 1]).length;
    const path = switches ? ` The basket changed currency ${switches === 1 ? 'once' : `${switches} times`} (${order.filter((c, i) => i === 0 || c !== order[i - 1]).join(' → ')}).` : '';
    const missing = none ? ` ${plural(none, 'other')} ${none === 1 ? 'sends' : 'send'} no currency, so DY counts ${none === 1 ? 'it' : 'them'} in the section’s primary currency, which this tool can’t see.` : '';
    tabChecks.push(sent.length
      ? check('event.currency', CUR, none ? 'na' : 'ok', `${seen}.${sent.length > 1 ? ' A section takes several currencies: each event’s currency says which.' : ''}${path}${missing}`)
      : check('event.currency', CUR, 'na', `No currency sent, so DY counts ${codes.length === 1 ? 'the revenue event' : `all ${codes.length} revenue events`} in the section’s primary currency, which this tool can’t see.`));
  }
  const ids = dpxAll.map((e) => decoded.get(e)!).filter((ev) => ev.dyType && STANDARD[ev.dyType]?.kind === 'identify');
  if (ids.length) {
    const TYPE = 'One CUID type across the section';
    const typesSent = [...new Set(ids.map((ev) => (!isMissing(ev.props?.cuidType) ? String(ev.props!.cuidType)
      : (isMissing(ev.props?.cuid) || ev.props?.cuid === '') && !isMissing(ev.props?.hashedEmail) ? 'hashedEmail' : 'id (default)')))];
    tabChecks.push(typesSent.length > 1
      ? check('event.cuidType', TYPE, 'differs', `${list(typesSent)} in this visit.`, FIX_CUID)
      : check('event.cuidType', TYPE, 'ok', `${typesSent[0]} on ${ids.length === 1 ? 'the one event' : `all ${ids.length} events`}.`));
  }

  const rows = out.flatMap((g) => g.rows);
  return {
    groups: out.reverse(),
    checks: tabChecks,
    counts: {
      all: rows.length,
      dpx: rows.filter((r) => r.source === 'dpx').length,
      uia: rows.filter((r) => r.source === 'uia').length,
      differs: rows.filter((r) => r.status === 'differs').length,
    },
    since: rows.length ? Math.min(...rows.map((r) => r.t)) : null,
    pages: out.filter((g) => g.rows.length).length,
  };
}

function sameEvent(a: DyEvent, b: DyEvent): boolean {
  return a.name === b.name && JSON.stringify(a.props) === JSON.stringify(b.props) && a.url === b.url;
}

/** The context's keys, type first, for the property table of a page view. */
function keyRows(raw: Record<string, unknown>): PropRow[] {
  const order = ['type', 'data', 'lng'];
  const keys = [...order.filter((k) => k in raw), ...Object.keys(raw).filter((k) => !order.includes(k))];
  return keys.map((k) => row(k, raw[k], '', null));
}

export type EventFilter = 'all' | 'dpx' | 'uia' | 'differs';

/** A dpx event with no dyType: the site's own event, not one of DY's standard events. */
export function isCustom(r: EventRow): boolean {
  return r.source === 'dpx' && !r.dyType;
}

/** Whether a row shows under a filter. Hidden custom events still show under Differs, so hiding them never hides a problem. */
export function shows(r: EventRow, f: EventFilter, custom = true): boolean {
  if (f === 'differs') return r.status === 'differs';
  if (!custom && isCustom(r)) return false;
  return f === 'all' || r.source === f;
}
