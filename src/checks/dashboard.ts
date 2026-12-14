// The dashboard: five answers about the page in view (is DY installed, does DY know this page, is
// it tracking, is it personalising, is anything broken), a header of facts, and a body that
// changes with the context type DY was told. A Purchase leads whenever one fires. Built from the
// reports the pages show, so the dashboard and the pages always agree.

import { isNoDecision } from '../shared/api.ts';
import type { Region } from '../shared/dy.ts';
import { lifeLabel } from '../shared/text.ts';
import type { EventRow, PropRow } from './events.ts';
import { apiLoadOf, eventGroupOf, experienceLoadOf, leading, type Reports } from './findings.ts';
import { dyNoConsent, visitorDyidAt } from './identity.ts';
import { shopifyAppOn } from './validation-ticket.ts';
import { htmlHeadOf, isHarLoad, isKnownLoad } from './setup.ts';
import { ctxData, ctxText, type Ctx } from './signals.ts';
import type { Check, CheckStatus } from './types.ts';

export type AnswerId = 'installed' | 'knows' | 'tracking' | 'personalising' | 'broken';
export type AnswerPage = 'setup' | 'context' | 'events' | 'experiences' | 'api' | 'errors' | 'identity';

export interface Answer {
  id: AnswerId;
  question: string;
  /** One line, in large type. */
  answer: string;
  /** What it rests on, or the first thing that differs. */
  sub: string;
  status: CheckStatus;
  page: AnswerPage;
}

export interface BodyRow {
  label: string;
  /** As sent, such as "89.00" or productId SKU-1. */
  value: string;
  /** DY against DY. */
  check: { status: CheckStatus; text: string } | null;
  /** A page fact or a pointer, shown for reference without a verdict. */
  note: string | null;
  /** The value is an ID that masking hides. */
  secret?: boolean;
  /** More of its kind on this page that differ, which the note names. */
  more?: number;
}

/** How many of a table's values differ: its rows, and the others a row's note names. */
export function differingIn(bodies: Array<Body | null>): number {
  return bodies.flatMap((b) => b?.rows ?? []).reduce((n, row) => n + (row.check?.status === 'differs' ? 1 : 0) + (row.more ?? 0), 0);
}

export interface Body {
  title: string;
  aside: string;
  rows: BodyRow[];
}

export type TileId = 'scripts' | 'type' | 'active-consent' | 'visitor';

/** One of Home's four large answers about the implementation (0.7.25). */
export interface ImplTile {
  id: TileId;
  label: string;
  /** One or two words, in large type. A dash until it's known. */
  value: string;
  /** A few words under it. */
  note: string | null;
  /** The value as DY holds it, such as enabled true. */
  raw: { key: string; value: string } | null;
  /** null: a fact, which carries no mark. */
  status: CheckStatus | null;
  page: AnswerPage;
}

/** The two consent answers read together: is DY tracking this visitor? */
export interface Verdict {
  text: string;
  sub: string | null;
  status: CheckStatus;
  page: AnswerPage;
}

export type LineId = 'context' | 'tracking' | 'campaigns' | 'identity' | 'errors';

/** One line about the page in view. The note shows only when there is something to say. */
export interface PageLine {
  id: LineId;
  topic: string;
  value: string;
  note: string | null;
  status: CheckStatus;
  page: AnswerPage;
}

export interface DashboardReport {
  /** The implementation, in four answers, and whether DY is tracking the visitor. */
  tiles: ImplTile[];
  verdict: Verdict | null;
  /** This page, a line each. */
  lines: PageLine[];
  url: string | null;
  sectionId: string | null;
  region: Region | null;
  /** The page type DY was told, such as PRODUCT. */
  type: string | null;
  /** The setup found, such as "script + API · Choose first". */
  setup: string;
  /** When the context was first set on this load, and how. */
  /** at: ms into the page load the page set it; inHtml: read from a HAR, whose HTML sets it (no time known). */
  context: { at: number | null; inHtml: boolean; status: CheckStatus; text: string } | null;
  /** When the page load started. */
  loadedAt: number | null;
  counts: { events: number; api: number; errors: number };
  answers: Answer[];
  /** A Purchase on this load: it leads, whatever the context. */
  purchase: Body | null;
  /** What this page type is checked for. */
  body: Body | null;
  identity: { status: CheckStatus; title: string; value: string | null; sub: string } | null;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** One line, cut at a word when it's long. */
function short(text: string, max = 80): string {
  const one = text.replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

function lower(text: string): string {
  return text && !/^[A-Z]{2}|^[A-Z][a-z]*[A-Z]|^_/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** "Differs: Add to Cart sent its value as text", from the first check that differs, High first. */
function differsText(checks: Check[]): string | null {
  const first = leading(checks)[0];
  if (!first) return null;
  // A one-word detail, such as Secure's "No", reads best with its label.
  const terse = first.detail.trim().split(/\s+/).length <= 2;
  return `Differs: ${short(terse ? `${first.label}: ${first.detail}` : `${first.label}. ${first.detail}`, 110)}`;
}

/**
 * A few words on the first check that differs, High first. A check's label names what DY expects in
 * a few words, so the note says which one differs and the page the line opens says how: its detail
 * is evidence, often a long sentence. A one or two word detail ("No") joins its label, and a label
 * too long for the line gives way to the start of the detail.
 */
function noteOf(checks: Check[], max = 64): string | null {
  const first = leading(checks)[0];
  if (!first) return null;
  const detail = first.detail.trim();
  if (detail.split(/\s+/).length <= 2) return short(`${first.label}: ${detail}`, max);
  return first.label.length <= 44 ? `Differs: ${first.label}` : short(detail, max);
}

/** A setup check that differs, in the two or three words a tile has room for. */
const SETUP_NOTE: Record<string, string> = {
  'setup.found': 'A script is missing',
  'setup.loaded': 'A script failed',
  'setup.head': 'In the body',
  'setup.plain': 'async or defer',
  'setup.own-code': 'Added by a script',
  'setup.once': 'Added twice',
  'setup.data-centre': 'Wrong data centre',
  'setup.preconnect': 'Preconnect missing',
};

/** "Google Tag Manager (GTM-ABC1234)" as "GTM". */
const managerWord = (m: string): string => m.replace(/\s*\(.*\)$/, '').replace(/^Google Tag Manager$/, 'GTM').replace(/^the /, '');

/** DY.userActiveConsent as it stands, in a few characters. */
function rawConsent(value: unknown): { key: string; value: string } {
  if (value && typeof value === 'object' && typeof (value as { accepted?: unknown }).accepted === 'boolean') return { key: 'accepted', value: String((value as { accepted: boolean }).accepted) };
  let text: string;
  try {
    text = value === undefined ? 'undefined' : JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }
  return { key: 'value', value: text.length > 14 ? `${text.slice(0, 13)}…` : text };
}

function statusOf(checks: Check[], fallback: CheckStatus): CheckStatus {
  return checks.some((c) => c.status === 'differs') ? 'differs' : fallback;
}

function rowCheck(p: PropRow | undefined): BodyRow['check'] {
  return p?.status ? { status: p.status, text: p.check } : null;
}

const unquote = (s: string) => s.replace(/^"(.*)"$/, '$1');

function ctxAnswer(c: Ctx | null): string {
  if (!c) return 'No context on this page';
  const data = ctxData(c);
  if (c.type === 'CART') return `CART · ${plural(data.length, 'SKU')}`;
  if (c.type === 'PRODUCT') return `PRODUCT · ${data[0] ?? 'no SKU'}`;
  return ctxText(c);
}

/** One row per prop the dashboard shows for an event, with its check. */
function propRow(row: EventRow, key: string, label = key, secret = false): BodyRow | null {
  const p = row.props.find((x) => x.key === key);
  if (!p) return null;
  return { label, value: p.sent, check: rowCheck(p), note: null, ...(secret ? { secret } : {}) };
}

function purchaseBody(row: EventRow): Body {
  const rows: BodyRow[] = [];
  const push = (r: BodyRow | null) => r && rows.push(r);
  push(propRow(row, 'value', 'Value'));
  push(propRow(row, 'currency', 'Currency'));
  const items = row.props.filter((p) => p.sub);
  const cart = row.props.find((p) => p.key === 'cart');
  const skus = row.checks.find((c) => c.id === 'event.skus');
  rows.push({
    label: 'Cart',
    value: items.length ? plural(items.length, 'line') : cart?.sent ?? '(not sent)',
    check: skus ? { status: skus.status, text: skus.detail.replace(/\.$/, '') } : cart?.status ? { status: cart.status, text: cart.check } : null,
    note: null,
  });
  push(propRow(row, 'uniqueTransactionId', 'Transaction ID', true));
  const twice = row.checks.find((c) => c.id === 'purchase.once');
  if (twice?.status === 'differs') rows.push({ label: 'Fired', value: 'again on this page', check: { status: 'differs', text: twice.detail }, note: null });
  return { title: 'Purchase on this page', aside: row.status === 'differs' ? `${plural(row.differs, 'check')} differ${row.differs === 1 ? 's' : ''}` : 'checked DY against DY', rows };
}

function typeBody(r: Reports, ctx: Ctx | null): Body | null {
  if (!ctx?.type) return null;
  const group = eventGroupOf(r);
  const rows: BodyRow[] = [];
  const signal = (id: string) => r.context.signals.find((c) => c.id === id) ?? null;
  const format = (id: string) => r.context.format.find((c) => c.id === id) ?? null;
  const asCheck = (c: Check | null): BodyRow['check'] => (c ? { status: c.status, text: short(c.detail, 140) } : null);
  const lng = (): void => {
    const sent = r.context.reference.lng;
    if (!sent) return;
    const lang = r.context.reference.lang;
    rows.push({ label: 'Language', value: sent, check: asCheck(format('context.lng')), note: lang ? `html lang is ${lang}, for reference` : null });
  };
  const views = group?.rows.filter((x) => x.source === 'uia') ?? [];
  const viewsCheck = group?.checks.find((c) => c.id === 'event.views') ?? null;
  const pageView = (): BodyRow => ({
    label: 'Page view',
    value: views.length ? `${plural(views.length, 'uia page view')}` : 'None yet',
    check: viewsCheck ? asCheck(viewsCheck) : views.length === 1 ? { status: 'ok', text: 'One for this page' } : null,
    note: null,
  });
  const adds = (group?.rows ?? []).filter((x) => x.dyType === 'add-to-cart-v1');
  switch (ctx.type) {
    case 'PRODUCT': {
      // The page's SKU against the next Add to Cart: the first on this page (rows are newest first).
      const add = adds.at(-1);
      if (add) {
        const id = add.props.find((p) => p.key === 'productId');
        const othersDiffer = adds.filter((x) => x !== add && x.props.some((p) => p.key === 'productId' && p.status === 'differs')).length;
        const note = adds.length > 1 ? `${plural(adds.length, 'Add to Cart event')} on this page, the first shown${othersDiffer ? `; ${othersDiffer} more ${othersDiffer === 1 ? 'differs' : 'differ'}` : ''}` : null;
        rows.push({ label: 'Add to Cart', value: id ? `productId ${unquote(id.sent)}` : 'Sent', check: rowCheck(id), note, ...(othersDiffer ? { more: othersDiffer } : {}) });
        const value = propRow(add, 'value', 'Value');
        if (value) rows.push(value);
      } else rows.push({ label: 'Add to Cart', value: 'None on this page yet', check: null, note: 'Add the product to the cart to check its SKU and value' });
      const from = r.context.reachedFrom;
      rows.push(from?.length
        ? { label: 'Category', value: from.join(' › '), check: null, note: 'Reached from this path in the category map' }
        : { label: 'Category', value: 'Not reached from a category page', check: null, note: 'Open it from a category page to place it in the map' });
      lng();
      return { title: 'On this product page', aside: 'checked DY against DY', rows };
    }
    case 'CATEGORY': {
      const data = ctxData(ctx);
      rows.push({ label: 'Category path', value: data.length ? data.join(' › ') : '(no data)', check: asCheck(format('context.data')), note: null });
      rows.push({ label: 'Category map', value: plural(r.context.categories, 'category', 'categories'), check: null, note: 'Mapped as you browse this tab' });
      const crumb = r.context.reference.breadcrumb;
      if (crumb?.length) rows.push({ label: 'Breadcrumb', value: crumb.join(' › '), check: null, note: 'From the page, for reference' });
      lng();
      return { title: 'On this category page', aside: 'checked DY against DY', rows };
    }
    case 'CART': {
      const data = ctxData(ctx);
      rows.push({ label: 'Cart context', value: data.length ? data.slice(0, 3).join(', ') + (data.length > 3 ? ` and ${data.length - 3} more` : '') : '[] (empty)', check: asCheck(signal('context.cart')), note: null });
      const sync = (group?.rows ?? []).find((x) => x.dyType === 'sync-cart-v1');
      const syncItems = sync?.props.filter((p) => p.sub).length ?? 0;
      rows.push(sync
        ? { label: 'Sync Cart', value: plural(syncItems, 'item'), check: sync.status === 'differs' ? { status: 'differs', text: short(rowFindingText(sync)) } : null, note: null }
        : { label: 'Sync Cart', value: 'None on this page load', check: null, note: null });
      const added = r.events.groups.flatMap((g) => g.rows).filter((x) => x.dyType === 'add-to-cart-v1').length;
      rows.push({ label: 'Added in this visit', value: plural(added, 'Add to Cart event'), check: null, note: null });
      return { title: 'On this cart page', aside: 'checked DY against DY', rows };
    }
    case 'HOMEPAGE': {
      rows.push({ label: 'Context data', value: ctxData(ctx).length ? JSON.stringify(ctx.data) : 'None', check: asCheck(format('context.data')), note: null });
      rows.push(pageView());
      const exp = experienceLoadOf(r);
      const served = exp ? exp.script.length + exp.choose.reduce((n, c) => n + c.served.length, 0) : 0;
      const calls = apiLoadOf(r)?.calls.filter((c) => c.kind === 'choose').length ?? 0;
      rows.push({ label: 'Campaigns', value: `${plural(served, 'campaign')} served`, check: null, note: calls ? `${plural(calls, 'Choose call')} on this page` : null });
      lng();
      return { title: 'On this home page', aside: 'checked DY against DY', rows };
    }
    default: {
      rows.push({ label: 'Context', value: ctxText(ctx), check: asCheck(r.context.timing.find((c) => c.id === 'context.own') ?? null), note: null });
      rows.push(pageView());
      lng();
      return { title: 'On this page', aside: 'checked DY against DY', rows };
    }
  }
}

function rowFindingText(row: EventRow): string {
  const p = row.props.find((x) => x.status === 'differs');
  if (p) return `${p.key}: ${p.check}`;
  const c = row.checks.find((x) => x.status === 'differs');
  return c ? `${c.label}: ${c.detail}` : 'differs';
}

export function dashboardReport(r: Reports): DashboardReport {
  const setup = r.setup;
  const current = r.current;
  const full = r.groups.filter(isKnownLoad);
  const loadIndex = current ? full.indexOf(current) : -1;
  const ctx = r.context.ctx;
  const group = eventGroupOf(r);
  const apiLoad = apiLoadOf(r);
  const expLoad = experienceLoadOf(r);
  const errs = r.errors;
  const here = (x: { load: number }) => errs.current !== null && x.load === errs.current;
  const hereErrors = errs.errors.filter((x) => here(x) && x.level === 'error');
  const hereFailed = errs.failed.filter(here);

  // ---- 1. Is DY installed? ----
  const setupChecks = setup?.checks ?? [];
  const scripts = setup?.scripts ?? [];
  const missing = ['api_dynamic.js', 'api_static.js'].filter((f) => !scripts.some((s) => s.file === f && s.loaded !== false));
  const installedAnswer = !setup || setup.installed === 'unknown'
    ? 'Not known yet'
    : setup.installed === 'yes' ? 'Both scripts loaded'
      : setup.installed === 'no' ? (apiLoad?.calls.length ? 'API only: no DY script' : 'No DY script on this page')
        : missing.length === 1 ? `${missing[0]} ${scripts.some((s) => s.file === missing[0]) ? 'failed' : 'is missing'}` : 'Partly installed';
  const facts = [
    ...scripts.map((s) => `${s.file.replace('.js', '')} ${s.cache === 'memory' ? 'from memory' : s.start !== null && s.end !== null ? `${Math.max(0, s.end - s.start)} ms` : s.loaded ? 'loaded' : '…'}`),
    ...(setup?.position ? [setup.position.label.toLowerCase().replace(/^tag/, 'tag')] : []),
    ...(scripts.length ? [scripts.some((s) => s.attrs.length) ? scripts.flatMap((s) => s.attrs).filter((a, i, all) => all.indexOf(a) === i).join(' and ') : 'not async'] : []),
  ];
  const installed: Answer = {
    id: 'installed',
    question: 'Is DY installed?',
    answer: installedAnswer,
    sub: differsText(setupChecks) ?? (facts.join(' · ') || 'Waiting for DY’s scripts'),
    status: statusOf(setupChecks, setup?.installed === 'yes' ? 'ok' : setup?.installed === 'no' || setup?.installed === 'partly' ? 'differs' : 'unknown'),
    page: 'setup',
  };

  // ---- 2. Does DY know this page? ----
  const ctxChecks = [...r.context.timing, ...r.context.format, ...r.context.signals];
  const okSignal = r.context.signals.find((c) => c.status === 'ok' && (c.id === 'context.sku' || c.id === 'context.cart'));
  const before = r.context.timing.find((c) => c.id === 'context.before');
  const steady = r.context.timing.find((c) => c.id === 'context.steady');
  const knowsSub = differsText(ctxChecks)
    ?? (okSignal ? short(okSignal.detail) : ctx ? (before?.status === 'ok' ? `Set ${steady?.status === 'ok' ? 'once, ' : ''}before the scripts` : r.context.by ? `Set ${r.context.by}` : 'From DY’s page view') : 'No context seen on this page load');
  const knows: Answer = {
    id: 'knows',
    question: 'Does DY know this page?',
    answer: ctxAnswer(ctx),
    sub: knowsSub,
    status: statusOf(ctxChecks, ctx ? 'ok' : 'unknown'),
    page: 'context',
  };

  // ---- 3. Is it tracking? ----
  const rows = group?.rows ?? [];
  const uia = rows.filter((x) => x.source === 'uia').length;
  const dpx = rows.filter((x) => x.source === 'dpx');
  const trackingChecks = [...(group?.checks ?? []), ...rows.flatMap((row) => {
    const p = row.props.find((x) => x.status === 'differs');
    const out: Check[] = row.checks.filter((c) => c.status === 'differs').map((c) => ({ ...c, label: `${row.label ?? row.name}: ${c.label}` }));
    if (p) out.unshift({ id: `event.${p.key}`, label: `${row.label ?? row.name}: ${p.key} ${p.sent}`, status: 'differs', detail: p.check });
    return out;
  })];
  const names = [...new Set(dpx.map((x) => x.label ?? x.name))];
  const tracking: Answer = {
    id: 'tracking',
    question: 'Is it tracking?',
    answer: !uia && !dpx.length ? 'No page view yet'
      : `${uia === 1 ? 'Page view' : uia ? `${uia} page views` : 'No page view'}${dpx.length ? ` and ${plural(dpx.length, 'event')}` : ', no events yet'}`,
    sub: differsText(trackingChecks) ?? (names.length ? names.slice(0, 4).join(', ') : 'Events show here as they happen'),
    status: statusOf(trackingChecks, uia ? 'ok' : 'unknown'),
    page: 'events',
  };
  // DY tracks nothing while it holds the visitor as not consented. Say so, and why, rather than
  // waiting for events that can't come: the visitor accepted the banner and DY was never told.
  const accepted = r.identity.consent.checks.find((c) => c.id === 'consent.accept' && c.status === 'differs');
  const noConsent = !uia && !dpx.length && (group?.checks ?? []).some((c) => c.id === 'event.views' && c.status === 'na' && c.detail.includes('noConsent=true'));
  if (noConsent && accepted) {
    Object.assign(tracking, { answer: 'No: DY wasn’t told of the consent', sub: 'The visitor accepted the cookie banner, but DY still started with noConsent=true', status: 'differs', page: 'identity' });
  } else if (noConsent) {
    Object.assign(tracking, { answer: 'Not until the visitor consents', sub: 'DY’s script started with noConsent=true', status: 'na', page: 'identity' });
  }

  // ---- 4. Is it personalising? ----
  const scriptServed = expLoad?.script.length ?? 0;
  const chooseServed = expLoad?.choose.flatMap((c) => c.served) ?? [];
  const decided = chooseServed.filter((s) => !isNoDecision(s.choice));
  const server = r.api.server.filter((s) => apiLoad && s.load === apiLoad.index);
  const chooseCalls = apiLoad?.calls.filter((c) => c.kind === 'choose') ?? [];
  const served = scriptServed + decided.length + server.length;
  const apiChecks = [...(apiLoad?.checks ?? []), ...r.api.checks.filter((c) => c.id !== 'api.clicks' || apiLoad?.clicks.length)];
  const allNo = chooseServed.length > 0 && !decided.length;
  const servedBits = [
    chooseCalls.length ? `${plural(chooseCalls.length, 'Choose call')}, ${plural(chooseServed.length, 'decision')}` : null,
    server.length ? `${plural(server.length, 'decision')} from Choose on the server` : null,
    scriptServed ? `${plural(scriptServed, 'campaign')} from the script` : null,
  ].filter(Boolean).join(' · ');
  const setupSeen = r.api.setup.label !== 'nothing seen yet';
  const personalisingSub = differsText(apiChecks) ?? (servedBits || (setupSeen ? `Setup found: ${r.api.setup.label}` : 'Waiting for DY’s script or a Choose call'));
  const personalising: Answer = {
    id: 'personalising',
    question: 'Is it personalising?',
    answer: allNo ? 'Every Choose came back NO_DECISION' : served ? `${plural(served, 'campaign')} served` : 'No campaigns served yet',
    sub: personalisingSub,
    status: statusOf(apiChecks, served ? 'ok' : 'unknown'),
    page: chooseCalls.length || server.length ? 'api' : 'experiences',
  };

  // ---- 5. Is anything broken? ----
  // The page's security policy can block DY without a trace of the request: its check says so.
  const csp = errs.checks.find((c) => c.id === 'errors.csp' && c.status === 'differs');
  const brokenBits = [
    hereErrors.length ? `${plural(hereErrors.length, 'error')} from DY` : null,
    hereFailed.length ? `${plural(hereFailed.length, 'DY request')} failed` : null,
    csp && !hereFailed.some((f) => f.how === 'csp') ? 'the page’s Content Security Policy blocks DY' : null,
  ].filter(Boolean);
  const firstError = hereErrors.at(-1);
  const firstFailed = hereFailed.at(-1);
  // Read from a HAR: no console, so only the requests can say nothing broke.
  const noConsole = !!current && errs.checks.some((c) => c.id === 'errors.console' && c.status === 'unknown');
  const broken: Answer = {
    id: 'broken',
    question: 'Is anything broken?',
    answer: !current ? 'Not known yet' : brokenBits.length ? brokenBits.join(', ').replace(/^./, (c) => c.toUpperCase()) : noConsole ? 'No failed DY requests' : 'Nothing broken seen',
    sub: firstError
      ? short(`${firstError.message}${firstError.file ? ` (${firstError.file})` : ''}`, 110)
      : firstFailed
        ? short(`${firstFailed.what}: ${lower(firstFailed.reason)}`, 110)
        : csp
          ? short(csp.detail, 110)
          : !current ? 'No page load watched yet'
            : noConsole ? 'A HAR doesn’t hold the console, so script errors can’t be seen'
            : errs.hidden ? `No DY errors seen. Chrome hid the details of ${plural(errs.hidden, 'error')} from other hosts` : 'No DY errors, failed requests or blocks on this page load',
    status: !current ? 'unknown' : brokenBits.length ? 'differs' : noConsole ? 'unknown' : 'ok',
    page: 'errors',
  };

  // ---- Header ----
  const firstSet = r.context.moments.find((m) => m.source !== 'dy') ?? null;
  const inHtml = !firstSet && !!current && isHarLoad(current) && htmlHeadOf(current)?.context != null;
  const timing = r.context.timing;
  const timingDiffers = timing.find((c) => c.status === 'differs');
  const context = firstSet || ctx
    ? {
        at: firstSet?.at ?? null,
        inHtml,
        status: timingDiffers ? 'differs' as const : before?.status === 'ok' ? 'ok' as const : 'unknown' as const,
        text: timingDiffers ? lower(short(timingDiffers.detail, 70)) : before?.status === 'ok' ? `${steady?.status === 'ok' ? 'once, ' : ''}before the scripts` : firstSet ? 'by the page' : 'from DY’s page view',
      }
    : null;

  // ---- Body ----
  const purchaseRow = rows.find((x) => x.dyType === 'purchase-v1');
  const purchase = purchaseRow ? purchaseBody(purchaseRow) : null;
  const body = typeBody(r, ctx);

  // ---- Identity ----
  const id = r.identity;
  let identity: DashboardReport['identity'] = null;
  if (id.dyid || id.dyidServer) {
    const left = id.dyidServer?.expires ? id.dyidServer.expires - id.now : null;
    const setHere = loadIndex >= 0 && id.serverSets.some((s) => s.load === loadIndex && s.how === 'server' && s.name === '_dyid_server' && !s.deleted);
    const subBits = [
      left !== null ? `${lifeLabel(Math.max(0, left))} left` : id.dyidServer ? 'a session cookie' : null,
      id.dyidServer ? (setHere ? 'set by the server on this load' : 'not set again on this load') : null,
    ].filter(Boolean);
    const other = differsText(id.checks.filter((c) => c.id !== 'identity.match' && c.id !== 'identity.present'));
    identity = !id.dyidServer
      ? { status: 'differs', title: '_dyid_server isn’t set', value: id.dyid?.value ?? null, sub: 'Only _dyid, the script’s cookie, is on this site' }
      : !id.dyid
        ? { status: 'unknown', title: 'Only _dyid_server is set', value: id.dyidServer.value, sub: subBits.join(' · ') }
        : id.match
          ? { status: statusOf(id.checks, 'ok'), title: '_dyid matches _dyid_server', value: id.dyid.value, sub: other ?? subBits.join(' · ') }
          : { status: 'differs', title: '_dyid_server differs from _dyid', value: id.dyid.value, sub: 'One visitor has two IDs' };
  }

  // ---- The implementation, in four answers (0.7.25) ----
  const type = r.api.setup.type;
  const pureApi = type.name === 'Pure API';
  const har = !!current && isHarLoad(current);
  const leadSetup = leading(setupChecks)[0] ?? null;
  // undefined: not known who added it. null: it was in the page's HTML.
  const known = scripts.filter((s) => s.addedBy !== undefined);
  const adder = known.length ? known[0].addedBy ?? null : undefined;
  const how = adder === undefined ? null
    : shopifyAppOn(r.log) ? 'DY’s Shopify app'
      : adder === null || adder.inline ? (setup?.position ? 'In the HTML head' : 'In the HTML')
        : adder.manager ? `Added by ${managerWord(adder.manager)}` : 'Added by a script';
  const addedByCode = setupChecks.some((c) => c.id === 'setup.own-code' && c.status === 'differs');
  const scriptsTile: ImplTile = {
    id: 'scripts',
    label: 'DY scripts',
    value: !setup || setup.installed === 'unknown' ? '–' : setup.installed === 'yes' ? 'Loaded' : setup.installed === 'partly' ? 'Partly' : 'None',
    note: !setup || setup.installed === 'unknown' ? null
      : setup.installed === 'no' ? (pureApi ? 'Expected for Pure API' : 'No DY script here')
        // Added by a tag manager or a script: that says how, and is why they run async too.
        : addedByCode && how?.startsWith('Added by') ? how
          : leadSetup ? SETUP_NOTE[leadSetup.id] ?? short(leadSetup.label, 40)
            : how,
    raw: null,
    // No script on a Pure API site is the setup, not a fault.
    status: setup?.installed === 'no' && pureApi ? 'na' : installed.status,
    page: 'setup',
  };
  const typeTile: ImplTile = { id: 'type', label: 'Type', value: type.name ?? '–', note: type.detail, raw: null, status: null, page: 'api' };

  // Consent: the section's setting, the visitor's value, and what DY did with the two.
  const started = current ? dyNoConsent(current) : null;
  // DY sent nothing on this load because it started without the visitor's consent.
  const quiet = noConsent || (started === true && !uia && !dpx.length);
  const visitor = visitorDyidAt(r.log, Infinity);
  const consent = id.consent;
  const sent = [...r.api.loads.flatMap((l) => l.calls)].sort((a, b) => a.t - b.t).map((c) => c.ids.consent).filter((x): x is boolean => x !== null).at(-1) ?? null;
  const consentDiffers = consent.checks.some((c) => c.status === 'differs');
  const accTile: ImplTile = {
    id: 'active-consent',
    label: 'Active Consent',
    value: visitor.activeConsent === null ? (setup && setup.installed !== 'unknown' ? 'Not known' : '–') : visitor.activeConsent ? 'On' : 'Off',
    note: visitor.activeConsent !== null ? null : har ? 'Not in a HAR' : setup?.installed === 'no' ? 'Read from DY’s script' : null,
    raw: visitor.activeConsent === null ? null : { key: 'enabled', value: String(visitor.activeConsent) },
    status: null,
    page: 'identity',
  };
  const fromApi = !consent.used && sent !== null;
  const visitorTile: ImplTile = {
    id: 'visitor',
    label: 'Visitor consent',
    value: accepted ? 'Not told'
      : visitor.accepted === true || (fromApi && sent) ? 'Accepted'
        : visitor.accepted === false || (fromApi && !sent) ? 'Declined'
          : consent.used ? 'Not set'
            : !setup || setup.installed === 'unknown' ? '–' : har ? 'Not known' : 'Not set',
    // What differs shows under DY's own value; a banner accepted in vain is the line below's to say.
    note: consentDiffers && !accepted ? noteOf(consent.checks, 48) : fromApi ? 'Sent in Choose' : !consent.used && har ? 'Not in a HAR' : null,
    raw: consent.used ? rawConsent(consent.value) : fromApi ? { key: 'accepted', value: String(sent) } : null,
    status: consentDiffers ? 'differs' : visitor.accepted !== null || fromApi ? 'ok' : 'unknown',
    page: 'identity',
  };
  const verdict: Verdict | null = started === true
    ? accepted
      ? { text: 'DY is not tracking this visitor', sub: 'Banner accepted. DY was never told.', status: 'differs', page: 'identity' }
      : { text: 'DY is not tracking this visitor', sub: visitor.accepted === false ? 'The visitor declined' : 'No consent yet', status: 'na', page: 'identity' }
    : uia > 0 || started === false
      ? visitor.activeConsent === false
        ? { text: 'DY is tracking this visitor', sub: 'Active Consent is off: every visitor is tracked', status: 'ok', page: 'events' }
        // Tracked on this load while the visitor's value now reads false: said, with no verdict (an
        // opt-out made after the page view looks the same, and Identity checks what follows it).
        : visitor.accepted === false
          ? { text: 'DY is tracking this visitor', sub: 'Visitor consent reads false', status: 'unknown', page: 'identity' }
          : { text: 'DY is tracking this visitor', sub: null, status: 'ok', page: 'events' }
      : fromApi
        ? { text: sent ? 'Choose says this visitor consented' : 'Choose says this visitor declined', sub: null, status: sent ? 'ok' : 'na', page: 'api' }
        : null;

  // ---- This page, a line each ----
  const noteIf = (a: Answer, checks: Check[]): string | null => (a.status === 'differs' ? noteOf(checks) : null);
  const errorBits = [
    hereErrors.length ? plural(hereErrors.length, 'DY error') : null,
    hereFailed.length ? `${hereFailed.length} failed` : null,
    csp && !hereFailed.some((f) => f.how === 'csp') ? 'CSP blocks DY' : null,
  ].filter(Boolean);
  const lines: PageLine[] = [
    { id: 'context', topic: 'Context', value: ctx ? ctxAnswer(ctx).replace(/\s*·\s*$/, '') : 'No context', note: noteIf(knows, ctxChecks), status: knows.status, page: 'context' },
    {
      id: 'tracking',
      topic: 'Tracking',
      value: `${uia === 1 ? 'Page view' : uia ? `${uia} page views` : 'No page view'}${dpx.length ? ` + ${plural(dpx.length, 'event')}` : ''}`,
      note: quiet ? (accepted ? 'DY wasn’t told of the consent' : 'Not until the visitor consents') : noteIf(tracking, trackingChecks),
      status: quiet ? (accepted ? 'differs' : 'na') : tracking.status,
      page: tracking.page,
    },
    { id: 'campaigns', topic: 'Campaigns', value: allNo ? 'All NO_DECISION' : served ? `${served} served` : 'None served', note: noteIf(personalising, apiChecks), status: personalising.status, page: personalising.page },
    identity
      ? {
          id: 'identity',
          topic: 'Identity',
          value: !id.dyidServer ? 'No _dyid_server' : !id.dyid ? 'Only _dyid_server' : id.match ? 'IDs match' : 'IDs differ',
          note: identity.status === 'differs' ? (id.dyidServer && id.dyid && id.match ? noteOf(id.checks) : identity.sub) : null,
          status: identity.status,
          page: 'identity',
        }
      : { id: 'identity', topic: 'Identity', value: 'No DY cookies', note: null, status: started === true ? 'na' : 'unknown', page: 'identity' },
    {
      id: 'errors',
      topic: 'Errors',
      value: !current ? 'Not known yet' : errorBits.length ? errorBits.join(', ') : noConsole ? 'No failed requests' : 'Nothing broken',
      note: broken.status === 'differs' ? short(broken.sub, 64) : null,
      status: broken.status,
      page: 'errors',
    },
  ];

  return {
    tiles: [scriptsTile, typeTile, accTile, visitorTile],
    verdict,
    lines,
    url: current?.page?.url ?? null,
    sectionId: setup?.sectionId ?? null,
    region: setup?.region ?? null,
    type: ctx?.type ?? null,
    setup: r.api.setup.label,
    context,
    loadedAt: current?.page?.t ?? null,
    counts: { events: rows.length, api: apiLoad?.calls.length ?? 0, errors: hereErrors.length + hereFailed.length },
    answers: [installed, knows, tracking, personalising, broken],
    purchase,
    body,
    identity,
  };
}
