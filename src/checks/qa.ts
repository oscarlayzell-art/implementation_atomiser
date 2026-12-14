// The go-live QA journey: a checklist that fills itself as the TAM browses a test journey. Each
// step ticks once the tool has seen it pass, from the moment the TAM started the journey, so
// nothing on the list depends on memory. Built from the same checks as the pages, and every check
// a page shows as differing belongs to one step (ownedChecks), so a step never reads "Seen pass"
// while its page differs, and every fix has a step to name (14 Dec 2026).

import { groupByPage, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import { contextPages, formatChecks, TIMING_IDS, type ContextPage } from './context.ts';
import { errorsAcross } from './errors.ts';
import type { EventRow } from './events.ts';
import { reportsOf, rowFindings, type FindingPage, type Reports } from './findings.ts';
import { clickLabel, clickTargetOf, clickText, CONSENT_UI, consentSteps, seenLoad } from './identity.ts';
import { isKnownLoad, scriptRanAt, setupReport } from './setup.ts';
import { dataOf } from './types.ts';
import { ctxMoments, ctxText, pageViews, sameCtx, type Ctx } from './signals.ts';
import type { Check, CheckStatus } from './types.ts';

export type QaStepId = 'setup' | 'home' | 'category' | 'product' | 'cart' | 'route' | 'confirmation' | 'login' | 'identity' | 'api' | 'engagement' | 'consent' | 'errors';

/**
 * todo: not seen pass yet. ok: seen pass. differs: seen, and something differs. missed: the TAM
 * did it (a click, a form sent, a page opened) and DY saw nothing of it. na: skipped or doesn't apply.
 */
export type QaStatus = 'todo' | 'ok' | 'differs' | 'missed' | 'na';

/** One row of what a step's page shows for it: an event's property, what was sent, and the rule. */
export interface QaEvidenceRow {
  key: string;
  sent: string;
  rule: string;
  status: CheckStatus | null;
  sub?: boolean;
}

export interface QaEvidence {
  /** The page that shows it. */
  page: FindingPage;
  /** What the rows are about: "Add to Cart". */
  title: string;
  rows: QaEvidenceRow[];
}

/** Where "Show on <Page>" lands: the page, the page load it opens, and the row it outlines. */
export interface QaShow {
  page: FindingPage;
  /** The page load, by its page request's time; null where the page shows the whole visit. */
  load: number | null;
  /** Which page of that load: a single-page site shows several in one load. */
  index?: number;
  /** The row, as the page's rows name themselves (data-show); null for the page as a whole. */
  key: string | null;
}

export interface QaStep {
  id: QaStepId;
  title: string;
  /** What ticks it, in the plan's words. */
  wants: string;
  status: QaStatus;
  /** What the tool has seen for it, or what to do next. */
  text: string;
  /** The checks behind it: those that differ first (from every page load of the journey), for copying. */
  checks: Check[];
  /** The page load that passed or failed it. */
  page: { url: string; t: number } | null;
  /** The TAM skipped it, as it doesn't apply to this site. */
  skipped: boolean;
  /** Counts only once it's tried: until then it's left out of the outcome counts. */
  optional: boolean;
  /** Ticks on its own from the pages loaded: nothing to do for it. */
  auto: boolean;
  /** Why it wasn't tested, as the account manager said: "no test card". */
  reason?: string;
  /** What it would take to tell, when this log can't show it. */
  needs?: string;
  /** The step whose finding keeps this one from being seen. */
  blockedBy?: QaStepId;
  /** Filled from a file a developer recorded, by its name. */
  from?: string;
  /** What is still to do for it, when part of it has been seen and already differs. */
  still?: string;
  /** What its page shows for it, when that is one event. */
  evidence?: QaEvidence;
  show?: QaShow;
}

/** How a step stands, as the panel and every output word it. */
export type QaOutcome = 'ok' | 'differs' | 'missed' | 'blocked' | 'cannot-tell' | 'togo' | 'not-tested' | 'skipped';

export interface QaCounts {
  ok: number;
  differs: number;
  missed: number;
  blocked: number;
  cannotTell: number;
  /** While the run is live: steps still to do. */
  togo: number;
  /** Steps with a reason given, and after End every step not reached. */
  notTested: number;
  skipped: number;
}

export interface QaReport {
  since: number;
  steps: QaStep[];
  /** Steps seen pass, of the steps that apply. */
  done: number;
  total: number;
  /** Page loads in the journey so far. */
  loads: number;
  /** The four outcomes, while the run is live. */
  counts: QaCounts;
  /** The step to do next, while there is one. */
  next: QaStepId | null;
}

export interface QaStepDef {
  id: QaStepId;
  title: string;
  wants: string;
  optional?: boolean;
  auto?: boolean;
  /** Listed only on a journey that has it: "the browser sends Choose". */
  when?: string;
}

export const QA_STEPS: QaStepDef[] = [
  { id: 'setup', title: 'Setup', wants: 'DY’s scripts in the head, once, as plain script tags, on every page load', auto: true },
  { id: 'home', title: 'Home', wants: 'HOMEPAGE context set before the scripts, and one uia page view' },
  { id: 'category', title: 'Category', wants: 'A CATEGORY path in DY’s format, added to the category map' },
  { id: 'product', title: 'Product', wants: 'PRODUCT context with one SKU, then an Add to Cart with the same productId and a numeric value' },
  { id: 'cart', title: 'Cart', wants: 'CART context that agrees with Sync Cart and the items added. If you remove an item: a Remove from Cart with its productId, quantity and value' },
  { id: 'route', title: 'Page changes without a reload', wants: 'A new context with each URL change, and one page view for it', optional: true, when: 'the site changes page without reloading' },
  { id: 'confirmation', title: 'Confirmation', wants: 'purchase-v1 with a uniqueTransactionId, cart lines that match the items added, and a numeric value' },
  { id: 'login', title: 'Login or signup', wants: 'A Login or Signup event with a CUID or hashed email' },
  { id: 'identity', title: 'Identity', wants: '_dyid_server set by the server on every page load, Secure, with _dyid’s value and about a year to run' },
  { id: 'api', title: 'API calls', wants: 'Every Choose and Engagement call from the browser names the visitor the cookies name, and sends the consent the page has', optional: true, when: 'the browser calls DY’s API' },
  // Before Consent (the TAM's call, 13 Dec): the consent step ends with consent withdrawn, and then DY sends nothing.
  {
    id: 'engagement',
    title: 'API engagement',
    wants: 'A click on content a Choose call picked, then a CLICK or SLOT_CLICK Engagement call naming it, within 10 s, before you opt out',
    optional: true,
  },
  { id: 'consent', title: 'Consent', wants: 'DY.userActiveConsent set before api_static.js, and _dyid_server removed after consent is withdrawn' },
  { id: 'errors', title: 'Errors', wants: 'No DY request blocked or failed, and no errors from DY’s code', auto: true },
];

/** The steps every journey lists: the others join when the journey has them. */
export const QA_STEPS_ALWAYS = QA_STEPS.filter((s) => !s.when);

const differing = (checks: Check[]) => checks.filter((c) => c.status === 'differs');
const pageOf = (g: PageGroup | null | undefined) => (g?.page ? { url: g.page.url, t: g.page.t } : null);

/** The contexts a load set (else the ones its page views carried), in order. */
function contextsOf(g: PageGroup): Ctx[] {
  const set = ctxMoments(g).filter((m) => m.source !== 'dy').map((m) => m.ctx);
  return set.length ? set : pageViews(g).map((v) => v.ctx).filter((c): c is Ctx => !!c);
}

interface Load {
  group: PageGroup;
  ctxs: Ctx[];
}


// ---- Attempts: what the TAM did, so a step DY saw nothing of reads "tried", not "not seen" ----------

/** How long after a click or a form sent DY's event may still come, unless a page loads first. */
export const ATTEMPT_WAIT_MS = 10_000;
const ADD_WORDS = /\badd(ed)?\s*(it\s*)?to\s*(cart|basket|bag|trolley)\b|\badd[-_]?to[-_]?(cart|basket|bag|trolley)\b|\bin den warenkorb\b|\bajouter au panier\b|\ba[nñ]adir (a la|al) (cesta|carrito)\b|\baggiungi al carrello\b|\bin winkelwagen\b/i;
const CART_PATH = /(^|\/)(cart|basket|bag|trolley|shopping-?cart|shopping-?bag|warenkorb|panier|carrito|cesta|carrello|winkelwagen)(\/|$|\.)/i;
const CONFIRM_PATH = /(^|\/)(order-?confirmation|order-?received|order-?complete|order-?success|thank-?you|thankyou|confirmation|success|bestellbestaetigung|danke)(\/|$|\.)/i;
const LOGIN_PATH = /(^|\/)(log-?in|sign-?in|signin|register|registration|sign-?up|signup|create-?account|anmelden|connexion|inloggen)(\/|$|\.)/i;
const LOCALE_ROOT = /^\/([a-z]{2}([-_][a-z]{2})?\/?)?$/i;

function pathOfUrl(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** DY's scripts ran on this load: the watcher saw one of them run, or the load sent DY a page view. */
function dyRan(g: PageGroup): boolean {
  return scriptRanAt(g, 'api_dynamic.js') !== null || scriptRanAt(g, 'api_static.js') !== null || pageViews(g).length > 0;
}

interface Journey {
  loads: Load[];
  notes: NoteEntry[];
  /** The newest moment in the log. */
  now: number;
  /** Every page the visitor saw, as the Context page judges each, oldest first. */
  pages: ContextPage[];
}

/** The load a moment fell in. */
function loadOf(j: Journey, t: number): Load | null {
  return [...j.loads].reverse().find((l) => (l.group.page?.t ?? Infinity) <= t) ?? null;
}

/** Long enough since t for DY's answer to have come: a page loaded after it, or the wait passed. */
function settled(j: Journey, t: number): boolean {
  return j.now - t >= ATTEMPT_WAIT_MS || j.loads.some((l) => (l.group.page?.t ?? 0) > t);
}

/** Why DY saw nothing, from the loads involved: its scripts didn't run there, or they did and sent nothing. */
function whyNothing(loads: Load[], what: string): string {
  const paths = [...new Set(loads.map((l) => pathOfUrl(l.group.page?.url ?? '')))];
  const ran = loads.filter((l) => dyRan(l.group));
  if (!loads.length) return `no ${what} reached DY.`;
  if (!ran.length) return `DY’s scripts didn’t run on ${list(paths)}, so no ${what} could reach DY.`;
  const quiet = ran.every((l) => !pageViews(l.group).length);
  return `no ${what} reached DY, though its scripts ran on ${list([...new Set(ran.map((l) => pathOfUrl(l.group.page?.url ?? '')))])}${quiet ? `. No context was set there, so DY got no page view either` : ''}.`;
}

/** What the page told DY on a load, in a few words. */
function toldDy(l: Load): string {
  if (!dyRan(l.group)) return 'DY’s scripts didn’t run there';
  const type = l.ctxs.at(-1)?.type;
  return type ? `the context was ${type}` : 'no context was set';
}

const lowerFirst = (t: string): string => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

const targetOf = clickTargetOf;

type Extra = Partial<Pick<QaStep, 'evidence' | 'show' | 'needs' | 'still'>>;

function step(id: QaStepId, status: QaStatus, text: string, checks: Check[] = [], page: QaStep['page'] = null, extra: Extra = {}): QaStep {
  const def = QA_STEPS.find((s) => s.id === id)!;
  const ordered = [...differing(checks), ...checks.filter((c) => c.status !== 'differs')];
  return { id, title: def.title, wants: def.wants, status, text, checks: ordered, page, skipped: false, optional: !!def.optional, auto: !!def.auto, ...extra };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** How a page's rows name a check, for "Show on <Page>" (CheckRow's data-show). */
export const showKey = (c: Pick<Check, 'id' | 'label'>): string => `${c.id}|${c.label}`;
const at = (p: ContextPage): QaStep['page'] => ({ url: p.url, t: p.load });
const ctxShow = (p: ContextPage, c?: Check): QaShow => ({ page: 'context', load: p.load, index: p.index, key: c ? showKey(c) : null });

/** An event's row as the Events page shows it: each property, what was sent, and the rule. */
function evidenceOf(row: EventRow): QaEvidence {
  return {
    page: 'events',
    title: row.label ?? row.name,
    rows: [
      ...row.props.map((p) => ({ key: p.key, sent: p.sent, rule: p.check, status: p.status, ...(p.sub ? { sub: true } : {}) })),
      ...row.checks.map((c) => ({ key: c.label, sent: '', rule: c.detail, status: c.status })),
    ],
  };
}

const rowShow = (row: EventRow, load: number | null): QaShow => ({ page: 'events', load, key: `ev:${row.id}` });

// ---- The pages of each type, as the Context page judges them --------------------------------------

/** Checks that compare a context with DY's other signals, by the page type they are about. */
const SIGNALS: Record<string, string[]> = { PRODUCT: ['context.sku', 'context.order'], CART: ['context.cart'] };
const ALL_SIGNALS = Object.values(SIGNALS).flat();
/** "Changes with the URL" is the page-change step's, whatever the page reached. */
const ROUTE = 'context.route';

interface TypedPage {
  p: ContextPage;
  /** The page's context of that type. */
  ctx: Ctx;
  /** What the Context page shows for it on that page load, and the load's page views. */
  checks: Check[];
  /** Reached without a reload, and its context didn't follow the URL in time: the page-change step says so. */
  late: boolean;
}

/** A load that changed page without reloading: its page views are the page-change step's to count. */
const movedIn = (j: Journey, load: number): boolean => j.pages.some((q) => q.load === load && q.index > 0);

/**
 * The journey's pages of one type, newest first. A page counts by the context it ended on; a load
 * of one page also by a context it set on the way (a product page that switches to CART in place).
 */
function typed(j: Journey, r: Reports, type: string): TypedPage[] {
  const out: TypedPage[] = [];
  for (const p of [...j.pages].reverse()) {
    const single = !movedIn(j, p.load);
    const l = j.loads.find((x) => x.group.page?.t === p.load);
    const own = p.ctx?.type === type;
    const ctx = own ? p.ctx! : single ? [...(l?.ctxs ?? [])].reverse().find((c) => c.type === type) ?? null : null;
    if (!ctx) continue;
    const mine = SIGNALS[type] ?? [];
    const views = single ? r.events.groups.find((g) => g.t === p.load)?.checks.find((x) => x.id === 'event.views') ?? null : null;
    const checks = own
      ? p.checks.filter((c) => c.id !== ROUTE && (!ALL_SIGNALS.includes(c.id) || mine.includes(c.id)))
      : [...p.checks.filter((c) => TIMING_IDS.has(c.id)), ...formatChecks(ctx), ...p.checks.filter((c) => mine.includes(c.id))];
    out.push({ p, ctx, checks: [...checks, ...(views ? [views] : [])], late: p.checks.some((c) => c.id === ROUTE && c.status === 'differs') });
  }
  // A page whose context came late after a page change can't pass a step: one that loaded right goes first.
  return [...out.filter((x) => !x.late), ...out.filter((x) => x.late)];
}

/** Said on a step whose only page of its type was reached by a page change that the context didn't follow. */
const LATE = 'Reached without a reload, and the context didn’t follow the URL in time: “Page changes without a reload” has it. Open this page with a full page load to finish this step.';

// ---- Setup and Errors: automatic -------------------------------------------------------------------

function setupStep(j: Journey): QaStep {
  const known = j.loads.filter((l) => isKnownLoad(l.group));
  if (!known.length) return step('setup', 'todo', 'Ticks on its own from the first page you load.');
  const reports = known.map((l) => ({ l, r: setupReport(l.group) }));
  const last = reports.at(-1)!;
  const show: QaShow = { page: 'setup', load: last.l.group.page!.t, key: null };
  const okOn = (id: string) => reports.filter((x) => x.r.checks.some((c) => c.id === id && c.status === 'ok')).length;
  const found = okOn('setup.found');
  if (!found || okOn('setup.loaded') < found) {
    const open = last.r.checks.find((c) => c.status === 'unknown');
    return step('setup', 'todo', open ? `${open.label}: ${open.detail}` : 'Waiting for DY’s scripts to load.', last.r.checks, pageOf(last.l.group), { show });
  }
  const how = [okOn('setup.head') >= found ? 'in the head' : '', okOn('setup.once') >= found ? 'once' : ''].filter(Boolean);
  const rest = known.length - found;
  return step('setup', 'ok', `DY’s scripts ${how.length ? `${how.join(', ')}, ` : ''}on ${found} of ${plural(known.length, 'page load')}.${rest ? ` The watcher didn’t see the other ${rest === 1 ? 'one' : rest} start.` : ''}`, last.r.checks, pageOf(last.l.group), { show });
}

function errorsStep(j: Journey, r: Reports): QaStep {
  const known = j.loads.filter((l) => isKnownLoad(l.group)).length;
  const checks = errorsAcross(r.errors);
  const cur = r.errors.current !== null ? r.errors.loads[r.errors.current] ?? null : null;
  const show: QaShow = { page: 'errors', load: cur?.t ?? null, key: null };
  if (!known) return step('errors', 'todo', 'Ticks on its own from the first page you load.', checks);
  const failed = checks.find((c) => c.id === 'errors.failed');
  if (failed?.status === 'ok') return step('errors', 'ok', `No blocked or failed DY requests on ${plural(known, 'page load')}.`, checks, null, { show });
  return step('errors', 'todo', failed && failed.status !== 'differs' ? failed.detail : 'Waiting for a page load to finish.', checks, null, { show });
}

function homeStep(j: Journey, r: Reports): QaStep {
  const homes = typed(j, r, 'HOMEPAGE');
  if (!homes.length) {
    // The home page opened, but DY wasn't told it was one.
    const opened = [...j.loads].reverse().find((l) => isKnownLoad(l.group) && LOCALE_ROOT.test(pathOfUrl(l.group.page!.url)));
    if (opened) return step('home', 'missed', `Home page opened, but ${toldDy(opened)}.`, [], pageOf(opened.group), { show: { page: 'context', load: opened.group.page!.t, key: null } });
    return step('home', 'todo', 'Open the home page.');
  }
  let worst: QaStep | null = null;
  for (const { p, checks, late } of homes) {
    const show = ctxShow(p);
    if (late) {
      worst ??= step('home', 'todo', `HOMEPAGE seen. ${LATE}`, checks, at(p), { show });
      continue;
    }
    const before = checks.find((x) => x.id === 'context.before');
    // A home page reached without a reload is timed by the URL change (the page-change step's check), not by the scripts.
    const timed = p.index === 0 ? before?.status === 'ok' : true;
    if (!differing(checks).length && timed && p.views === 1) {
      const how = p.index === 0 ? before!.detail.replace(/^Set /, '').replace(/\.$/, '') : 'with the page change';
      return step('home', 'ok', `HOMEPAGE set ${how}, and one page view.`, checks, at(p), { show });
    }
    if (differing(checks).length) worst ??= step('home', 'differs', differing(checks).map((x) => x.label).join('; '), checks, at(p), { show: ctxShow(p, differing(checks)[0]) });
    else worst ??= step('home', 'todo', p.views ? `HOMEPAGE seen: ${before?.detail ?? 'waiting for DY’s scripts'}` : 'HOMEPAGE seen. Waiting for DY’s page view.', checks, at(p), { show });
  }
  return worst!;
}

function categoryStep(j: Journey, r: Reports): QaStep {
  let bad: QaStep | null = null;
  for (const { p, ctx, checks, late } of typed(j, r, 'CATEGORY')) {
    if (late) {
      bad ??= step('category', 'todo', `${ctxText(ctx)} seen. ${LATE}`, checks, at(p), { show: ctxShow(p) });
      continue;
    }
    // Its own format decides; what else its page shows for the load joins the list (and ownedChecks).
    const format = formatChecks(ctx);
    if (!differing(format).length) return step('category', 'ok', `${ctxText(ctx)}, added to the category map.`, checks, at(p), { show: ctxShow(p) });
    bad ??= step('category', 'differs', `${ctxText(ctx)}: ${differing(format)[0].detail}`, checks, at(p), { show: ctxShow(p, differing(format)[0]) });
  }
  return bad ?? step('category', 'todo', 'Open a category page.');
}

const rowsOf = (r: Reports, dyType: string): Array<{ row: EventRow; t: number; load: number }> =>
  r.events.groups.flatMap((g) => g.rows.filter((x) => x.dyType === dyType).map((row) => ({ row, t: g.t, load: g.load })));

const loadAt = (loads: Load[], t: number) => loads.find((l) => l.group.page?.t === t)?.group ?? null;

/** A row as checks: what differs on it first, then a line for the row itself. */
function rowChecks(row: EventRow, label: string): Check[] {
  const differs = rowFindings(row);
  return differs.length ? differs : [{ id: `event.${row.dyType ?? 'row'}`, label, status: row.status === 'ok' ? 'ok' : 'unknown', detail: row.summary }];
}

/** A row's properties that passed, as checks, so a step shows what was right as well. */
function passed(row: EventRow, label: string): Check[] {
  return row.props
    .filter((p) => p.status === 'ok' && !p.sub)
    .map((p) => ({ id: `event.${p.key.replace(/\s+/g, '-')}`, label: `${label}: ${p.key}`, status: 'ok' as const, detail: `Sent ${p.sent}: ${p.check}` }));
}

/** What differs, in a line: "Add to Cart: value sent null: Missing. …", then how many more. */
function findingText(checks: Check[]): string {
  const [first, ...rest] = checks;
  if (!first) return '';
  const head = /^Sent /.test(first.detail) ? `${first.label} sent ${first.detail.slice(5)}` : `${first.label}: ${first.detail}`;
  return `${head.replace(/\.$/, '')}${rest.length ? `. Also: ${rest.map((c) => c.label).join('; ')}` : ''}.`;
}

function productStep(j: Journey, r: Reports): QaStep {
  const { loads } = j;
  const adds = rowsOf(r, 'add-to-cart-v1');
  const products = typed(j, r, 'PRODUCT');
  // What the Context page shows for the product page the event was sent from.
  const ctxOn = (load: number) => products.find((x) => x.p.load === load)?.checks ?? [];
  const good = adds.filter((x) => x.row.status === 'ok').at(-1);
  if (good) {
    return step('product', 'ok', `Add to Cart: ${good.row.summary}.`, [...rowChecks(good.row, 'Add to Cart'), ...ctxOn(good.load)], pageOf(loadAt(loads, good.t)),
      { evidence: evidenceOf(good.row), show: rowShow(good.row, good.load) });
  }
  const bad = adds.at(-1);
  if (bad) {
    const checks = [...rowChecks(bad.row, 'Add to Cart'), ...passed(bad.row, 'Add to Cart'), ...ctxOn(bad.load)];
    return step('product', bad.row.status === 'differs' ? 'differs' : 'todo', bad.row.status === 'differs' ? findingText(differing(rowChecks(bad.row, 'Add to Cart'))) : `Add to Cart seen: ${bad.row.summary}.`, checks, pageOf(loadAt(loads, bad.t)),
      { evidence: evidenceOf(bad.row), show: rowShow(bad.row, bad.load) });
  }
  // An add-to-cart button clicked, and no Add to Cart reached DY.
  const click = j.notes.filter((n) => n.kind === 'user-click' && ADD_WORDS.test(clickText(n)) && settled(j, n.t)).at(-1);
  if (click) {
    const l = loadOf(j, click.t);
    const ctx = l ? [...l.ctxs].reverse().find((c) => c.type === 'PRODUCT') : null;
    return step('product', 'missed', `“${clickLabel(click)}” clicked${ctx ? ` on ${ctxText(ctx)}` : ''}, but ${whyNothing(l ? [l] : [], 'Add to Cart')}`, ctx ? formatChecks(ctx) : [], pageOf(l?.group),
      { show: { page: 'events', load: l?.group.page?.t ?? null, key: null } });
  }
  for (const { p, ctx, checks } of products) {
    const format = formatChecks(ctx);
    if (differing(format).length) return step('product', 'differs', `${ctxText(ctx)}: ${differing(format)[0].detail}`, checks, at(p), { show: ctxShow(p, differing(format)[0]), still: 'Add it to the cart.' });
    return step('product', 'todo', `${ctxText(ctx)} seen. Now add it to the cart.`, checks, at(p), { show: ctxShow(p) });
  }
  return step('product', 'todo', 'Open a product page and add it to the cart.');
}

function cartStep(j: Journey, r: Reports): QaStep {
  const { loads } = j;
  // A Remove from Cart, when the TAM removed an item: its row joins the step.
  const removed = rowsOf(r, 'remove-from-cart-v1').at(-1) ?? null;
  const removeChecks = removed ? rowChecks(removed.row, 'Remove from Cart') : [];
  const removedText = removed?.row.status === 'ok' ? ` Remove from Cart: ${removed.row.summary}.` : '';
  let other: QaStep | null = null;
  for (const { p, ctx, checks: all, late } of typed(j, r, 'CART')) {
    // The cart page as it ended: a context that moved on from CART isn't the cart's.
    if (p.ctx?.type !== 'CART') continue;
    if (late) {
      other ??= step('cart', 'todo', `${ctxText(ctx)} seen. ${LATE}`, [...all, ...removeChecks], at(p), { show: ctxShow(p) });
      continue;
    }
    const cart = all.find((x) => x.id === 'context.cart');
    const judged = [...formatChecks(ctx), ...(cart ? [cart] : [])];
    const checks = [...all, ...removeChecks];
    if (cart?.status === 'ok' && !differing(judged).length) return step('cart', 'ok', `${cart.detail}${removedText}`, checks, at(p), { show: ctxShow(p, cart) });
    if (differing(judged).length) other ??= step('cart', 'differs', differing(judged)[0].detail, checks, at(p), { show: ctxShow(p, differing(judged)[0]) });
    else other ??= step('cart', 'todo', `${ctxText(ctx)} seen. ${cart?.detail ?? 'Nothing to compare it with yet.'}`, checks, at(p), { show: ctxShow(p) });
  }
  if (other) return other;
  const opened = [...loads].reverse().find((l) => isKnownLoad(l.group) && CART_PATH.test(pathOfUrl(l.group.page!.url)));
  if (opened) return step('cart', 'missed', `Cart page opened, but ${toldDy(opened)}.`, removeChecks, pageOf(opened.group), { show: { page: 'context', load: opened.group.page!.t, key: null } });
  return step('cart', 'todo', 'Open the cart page, with something in the cart.', removeChecks);
}

/** Sites that change page without reloading: each page change brings its context, and DY one page view. */
function routeStep(j: Journey): QaStep | null {
  const moved = j.pages.filter((p) => p.index > 0);
  if (!moved.length) return null;
  const LABEL = 'One page view for each page change';
  const FIX = 'Set the new context once per page change, after the URL changes: DY sends one page view for each change';
  const routes = moved.map((p) => p.checks.find((c) => c.id === 'context.route')).filter((c): c is Check => !!c);
  // DY counts a new page when the URL or the context changes, unless type and data stay the same
  // (dy.dev/docs/spa, 14 Dec 2026): then no page view is due.
  const changed = moved.filter((p) => !sameCtx(p.ctx, j.pages.find((q) => q.load === p.load && q.index === p.index - 1)?.ctx ?? null));
  // The page view may still be on its way for a page reached in the last few seconds.
  const end = (p: ContextPage) => j.pages.find((q) => q.load === p.load && q.index === p.index + 1)?.t ?? j.now;
  const none = changed.filter((p) => p.views === 0 && end(p) - p.t >= ATTEMPT_WAIT_MS / 2);
  const many = changed.filter((p) => p.views > 1);
  const one = changed.filter((p) => p.views === 1);
  const bad = none[0] ?? many[0] ?? null;
  const more = none.length + many.length > 1 ? `, and ${plural(none.length + many.length - 1, 'more page')}` : '';
  const view: Check = bad
    ? { id: 'context.route-view', label: LABEL, status: 'differs', detail: bad.views === 0
      ? `No page view after the page changed to ${pathOfUrl(bad.url)} (${ctxText(bad.ctx)})${more}, so DY didn’t count it.`
      : `${bad.views} page views after the page changed to ${pathOfUrl(bad.url)} (${ctxText(bad.ctx)})${more}: DY counts each one.`, fix: FIX }
    : one.length ? { id: 'context.route-view', label: LABEL, status: 'ok', detail: `${one.length === 1 ? 'The page change' : `Each of ${one.length} page changes`} sent one page view.` }
      : changed.length ? { id: 'context.route-view', label: LABEL, status: 'unknown', detail: 'Waiting for DY’s page view after the page change.' }
        : { id: 'context.route-view', label: LABEL, status: 'na', detail: 'The context stayed the same across the page changes, so DY counts no new page.' };
  const checks = [...routes, view];
  const judged = bad ?? moved.at(-1)!;
  const show = ctxShow(judged, differing(checks).find((c) => c.id === 'context.route'));
  if (differing(checks).length) return step('route', 'differs', findingText(differing(checks)), checks, at(judged), { show });
  if (view.status === 'ok' && routes.every((c) => c.status === 'ok')) {
    return step('route', 'ok', `The context changed with ${moved.length === 1 ? 'the page change' : `each of ${moved.length} page changes`}, and DY got one page view for ${one.length === 1 ? 'it' : 'each'}.`, checks, at(judged), { show });
  }
  return step('route', 'todo', view.status === 'na' ? view.detail : `${plural(moved.length, 'page change')} without a reload seen. ${view.detail}`, checks, at(judged), { show });
}

function eventStep(id: 'confirmation' | 'login', loads: Load[], r: Reports, dyTypes: string[], name: string, todo: string, tried: () => QaStep | null = () => null): QaStep {
  const rows = dyTypes.flatMap((d) => rowsOf(r, d)).sort((a, b) => a.row.t - b.row.t);
  const good = rows.filter((x) => x.row.status === 'ok').at(-1);
  if (good) {
    return step(id, 'ok', `${good.row.label ?? name}: ${good.row.summary}.`, rowChecks(good.row, good.row.label ?? name), pageOf(loadAt(loads, good.t)),
      { evidence: evidenceOf(good.row), show: rowShow(good.row, good.load) });
  }
  const last = rows.at(-1);
  if (!last) return tried() ?? step(id, 'todo', todo);
  const checks = rowChecks(last.row, last.row.label ?? name);
  const extra = { evidence: evidenceOf(last.row), show: rowShow(last.row, last.load) };
  return last.row.status === 'differs'
    ? step(id, 'differs', differing(checks).map((c) => c.label).join('; '), checks, pageOf(loadAt(loads, last.t)), extra)
    : step(id, 'todo', `${last.row.label ?? name} seen: ${last.row.summary}.`, checks, pageOf(loadAt(loads, last.t)), extra);
}

const IDENTITY_IDS = ['identity.present', 'identity.server', 'identity.every-load', 'identity.secure', 'identity.match', 'identity.expiry', 'identity.scope', 'identity.same-site'];
/** What the step needs to see pass. "On the device" shows only when _dyid_server is missing. */
const IDENTITY_NEEDED = ['identity.server', 'identity.every-load', 'identity.secure', 'identity.match', 'identity.expiry'];
/** Why the server must set it, said when a script does. */
const SAFARI = 'Safari keeps a cookie that a script writes for 7 days at most, so a returning Safari visitor would get a new ID.';

/** The identity checks in a plain sentence: what is right in a few words, then what differs. */
function identityText(checks: Check[], r: Reports): string {
  const by = (id: string) => checks.find((c) => c.id === id);
  const good: string[] = [];
  if (by('identity.match')?.status === 'ok') good.push('matches _dyid');
  if (by('identity.secure')?.status === 'ok') good.push('Secure');
  const exp = by('identity.expiry');
  if (exp?.status === 'ok') good.push(`${exp.detail} to run`);
  const every = by('identity.every-load');
  if (every?.status === 'ok') good.push(`set on ${every.detail}`);
  const bad = differing(checks);
  const present = by('identity.present');
  const lead = present?.status === 'differs' ? `_dyid is set, but ${present.detail.replace(/^_dyid_server/, '_dyid_server')}.`
    : `_dyid_server ${r.identity.before ? 'was' : 'is'} there${good.length ? ` (${list(good)})` : ''}${bad.length ? ', but:' : '.'}`;
  // Some details read alone ("written by gtm.js …"); others need their check's name ("1 of 2 loads").
  const alone = ['identity.server', 'identity.scope', 'identity.same-site'];
  const parts = bad.filter((c) => c.id !== 'identity.present')
    .map((c) => (alone.includes(c.id) ? lowerFirst(c.detail) : `${lowerFirst(c.label)}: ${c.detail}`).replace(/\.$/, ''));
  const why = by('identity.server')?.status === 'differs' && /^Written /.test(by('identity.server')!.detail) ? ` ${SAFARI}` : '';
  const unread = r.identity.cookiesUnread ? ' Chrome’s reads of this site’s cookies came back empty, so this uses the changes Chrome reported.' : '';
  return `${lead}${parts.length ? ` ${parts.join('; ')}.` : ''}${why}${unread}`;
}

function identityStep(loads: Load[], r: Reports): QaStep {
  // "API first: the script kept the IDs Choose returned" is the API calls step's (its page shows it).
  const checks = IDENTITY_IDS.map((id) => r.identity.checks.find((c) => c.id === id)).filter((c): c is Check => !!c);
  const show = (c?: Check): Extra => ({ show: { page: 'identity', load: null, key: c ? showKey(c) : null } });
  const first = loads.find((l) => isKnownLoad(l.group))?.group.page ?? null;
  const returning = !!first?.sentDyCookies?.includes('_dyid');
  const fresh = returning ? ' The journey started with DY’s cookies already set: clear this site’s cookies before Home to test a first visit.' : '';
  if (!loads.some((l) => isKnownLoad(l.group))) return step('identity', 'todo', 'Clear this site’s cookies, then open the home page.', checks);
  const unread = r.identity.cookiesUnread ? { needs: 'a reload of the page: Chrome answered the tool’s reads of this site’s cookies with nothing' } : {};
  // After an opt-out removed it, the checks judge the cookie as it was before.
  const opted = r.identity.before ? `Before you opted out at ${new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }).format(r.identity.before.at)}: ` : '';
  if (differing(checks).length) return step('identity', 'differs', `${opted}${identityText(checks, r)}${fresh}`, checks, pageOf(first ? loads[0].group : null), show(differing(checks)[0]));
  const ok = IDENTITY_NEEDED.every((id) => checks.find((c) => c.id === id)?.status === 'ok');
  const fullLoads = loads.filter((l) => isKnownLoad(l.group)).length;
  if (ok && fullLoads >= 2) return step('identity', 'ok', `${opted}Set by the server on every page load, Secure, matching _dyid, with ${checks.find((c) => c.id === 'identity.expiry')?.detail ?? 'about a year'} to run.${fresh}`, checks, null, show());
  const open = checks.find((c) => c.status === 'unknown');
  const waiting = open ? `${open.label}: ${open.detail}` : !ok ? 'Waiting for the site’s server to set _dyid_server.' : '';
  return step('identity', 'todo', `${fullLoads < 2 ? 'Load another page: every page load should set it. ' : ''}${waiting}${fresh}`.trim(), checks, null, { ...show(), ...unread });
}

/** Clicks in a consent banner after the visitor had consented, with a page load after them that kept
 * accepted true throughout: the settings changed (likely withdrawn) and DY wasn't told. */
function consentUnchanged(j: Journey): NoteEntry | null {
  const steps = j.loads.map((l) => ({ l, steps: consentSteps(l.group) }));
  const firstTrue = steps.flatMap((x) => x.steps).find((x) => x.accepted === true);
  if (!firstTrue) return null;
  // A click in the banner, and the clicks and choices on the same page within a minute after it
  // (a settings panel's switches and its save button may carry no consent words of their own).
  const all = j.notes.filter((n) => (n.kind === 'user-click' || n.kind === 'user-choice') && n.t > firstTrue.t);
  const opens = all.filter((n) => CONSENT_UI.test(clickText(n)));
  const clicks = all.filter((n) => opens.some((o) => n.t >= o.t && n.t - o.t <= 60_000 && n.url === o.url));
  const last = clicks.at(-1);
  if (!last) return null;
  const after = steps.filter((x) => (x.l.group.page?.t ?? 0) > last.t && x.steps.length);
  if (!after.length || after.some((x) => x.steps.some((y) => y.accepted === false))) return null;
  // A click that only opened the banner and accepted again changes nothing: a choice switched
  // off, or a button that saves the choices, says something changed.
  const changed = clicks.some((n) => n.kind === 'user-choice' && targetOf(n).checked === false)
    || clicks.some((n) => /reject|decline|refuse|essential|necessary|only|ablehnen|refuser|rechazar/i.test(clickLabel(n)));
  return changed ? last : null;
}

function consentStep(j: Journey, r: Reports): QaStep {
  const consent = r.identity.consent;
  const opt = r.identity.checks.find((c) => c.id === 'identity.opt-out');
  const checks = [...consent.checks, ...(opt ? [opt] : [])];
  const show = (c?: Check): Extra => ({ show: { page: 'identity', load: null, key: c ? showKey(c) : null } });
  if (r.identity.har) return step('consent', 'todo', 'A HAR can’t show DY.userActiveConsent, so this step needs the live site.', checks, null, { ...show(), needs: 'the live site: a HAR can’t show DY.userActiveConsent' });
  if (!consent.used) return step('consent', 'todo', 'DY.userActiveConsent hasn’t been set on a page in this journey. If the site doesn’t use it, skip this step.', checks, null, show());
  // The visitor accepted the banner and DY was never told: DY saw nothing of the journey after it.
  const accept = consent.checks.find((c) => c.id === 'consent.accept');
  if (accept?.status === 'differs' && !accept.detail.includes('DY was told only')) {
    const first = j.notes.filter((n) => n.kind === 'user-click' && accept.detail.includes(`“${clickLabel(n)}”`)).at(-1);
    return step('consent', 'missed', accept.detail, checks, pageOf(first ? loadOf(j, first.t)?.group : undefined), show(accept));
  }
  if (differing(checks).length) {
    const [first, ...rest] = differing(checks);
    return step('consent', 'differs', `${first.label}: ${lowerFirst(first.detail.replace(/\.$/, ''))}.${rest.length ? ` Also: ${rest.map((c) => c.label).join('; ')}.` : ''}`, checks, null, show(first));
  }
  const timing = consent.checks.find((c) => c.id === 'consent.timing');
  if (timing?.status !== 'ok') return step('consent', 'todo', timing?.detail ?? 'Waiting for api_static.js.', checks, null, show());
  const unchanged = opt?.detail === 'Not tested yet' ? consentUnchanged(j) : null;
  if (unchanged) {
    return step('consent', 'missed', 'Consent was turned down in the site’s banner, but DY.userActiveConsent stayed true on the page loads after, so DY was never told.', checks, pageOf(loadOf(j, unchanged.t)?.group), show());
  }
  if (opt?.status !== 'ok') return step('consent', 'todo', `Set before api_static.js. Now withdraw consent in the site’s banner and load another page.${opt && opt.detail !== 'Not tested yet' ? ` (${opt.detail})` : ''}`, checks, null, show());
  return step('consent', 'ok', `Set before api_static.js, and _dyid_server went after consent was withdrawn: ${opt.detail}.`, checks, null, show());
}

function confirmationTried(j: Journey): QaStep | null {
  const opened = [...j.loads].reverse().find((l) => isKnownLoad(l.group) && CONFIRM_PATH.test(pathOfUrl(l.group.page!.url)) && settled(j, l.group.page!.t));
  return opened ? step('confirmation', 'missed', `Order confirmation page opened, but ${whyNothing([opened], 'Purchase')}`, [], pageOf(opened.group), { show: { page: 'events', load: opened.group.page!.t, key: null } }) : null;
}

function loginTried(j: Journey): QaStep | null {
  const sent = j.notes.filter((n) => n.kind === 'user-login' && settled(j, n.t)).at(-1);
  if (sent) {
    const d = dataOf(sent.data);
    const signup = Number(d.passwords) > 1 || Number(d.fields) > 4;
    const at = j.loads.findIndex((l) => l === loadOf(j, sent.t));
    const involved = at >= 0 ? j.loads.slice(at, at + 2) : [];
    return step('login', 'missed', `${signup ? 'Sign-up' : 'Login'} form sent, but ${whyNothing(involved, signup ? 'Signup event' : 'Login event')}`, [], pageOf(involved[0]?.group), { show: { page: 'events', load: involved[0]?.group.page?.t ?? null, key: null } });
  }
  const page = [...j.loads].reverse().find((l) => LOGIN_PATH.test(pathOfUrl(l.group.page?.url ?? '')));
  return page ? step('login', 'todo', 'Login page opened. Log in or sign up with a test account to finish this step.', [], pageOf(page.group)) : null;
}

/**
 * Optional: a click on content Choose picked (in the browser or on the site's server) should be
 * reported to DY with a CLICK or SLOT_CLICK Engagement call. From the API page's own checks.
 */
function engagementStep(j: Journey, r: Reports, logMark: LogMarkOf): QaStep {
  const a = r.api;
  const clicks = a.checks.find((c) => c.id === 'api.clicks') ?? null;
  const ids = a.checks.find((c) => c.id === 'api.engagement-ids') ?? null;
  const checks = [clicks, ids].filter((c): c is Check => !!c);
  const picked = a.calls.some((c) => c.kind === 'choose' && (c.answer?.choices.length ?? 0) > 0) || a.server.length > 0;
  if (!picked) return step('engagement', 'todo', 'No Choose call has picked content on this journey yet. Open a page with an API campaign, or leave this step out: it’s optional.', checks);
  const pageAt = (t: number) => pageOf(loadOf(j, t)?.group);
  if (ids?.status === 'differs') return step('engagement', 'differs', ids.detail, checks, pageAt(a.calls.find((c) => c.kind === 'engagement')?.t ?? j.now));
  // Wait 10 s after the last click: the Engagement call often leaves from the next page.
  const waiting = a.clicks.filter((c) => !c.reported && j.now - c.t < ATTEMPT_WAIT_MS);
  const unreported = a.clicks.filter((c) => !c.reported && j.now - c.t >= ATTEMPT_WAIT_MS);
  // The TAM's marks from the API page, once they've looked in DY's API logs.
  const found = unreported.filter((c) => logMark(c.t) === 'found');
  const notThere = unreported.filter((c) => logMark(c.t) === 'missing');
  const missed = unreported.filter((c) => !logMark(c.t));
  const name = (c: (typeof a.clicks)[number]) => (c.opened ? `the product ${c.opened}` : `“${c.text.replace(/\s+/g, ' ').trim().slice(0, 40) || c.where}”`);
  const more = (xs: unknown[]) => (xs.length > 1 ? ` (and ${xs.length - 1} more)` : '');
  if (notThere.length) {
    const c = notThere.at(-1)!;
    return step('engagement', 'differs', `You marked your click on ${name(c)}${more(notThere)} as not in DY’s API logs: DY never heard about it. Report each click with a CLICK or SLOT_CLICK Engagement call, from the browser or the site’s server.`, checks, pageAt(c.t));
  }
  if (missed.length) {
    const c = missed.at(-1)!;
    const server = missed.some((x) => x.server);
    return step(
      'engagement',
      'missed',
      `No CLICK or SLOT_CLICK left the browser within 10 s of your click on ${name(c)}${more(missed)}. ${server ? 'A Choose on the site’s server picked it, so the server may report the click: check' : 'If the site’s server reports clicks, check'} DY’s API logs for this visitor’s dyid, then mark it on the API page.`,
      checks,
      pageAt(c.t),
    );
  }
  if (waiting.length) return step('engagement', 'todo', `Waiting up to 10 s for the Engagement call after your click on ${name(waiting.at(-1)!)}.`, checks, pageAt(waiting.at(-1)!.t));
  if (a.clicks.length && a.clicks.every((c) => c.reported || found.includes(c))) {
    const types = [...new Set(a.clicks.flatMap((c) => (c.reported ? [c.reported.type] : [])))];
    const c = a.clicks.at(-1)!;
    const text = !found.length
      ? `${a.clicks.length === 1 ? `Your click on ${name(c)} was` : `All ${a.clicks.length} clicks on content Choose picked were`} followed by ${types.join(' and ')} naming it.`
      : found.length === a.clicks.length
        ? `${a.clicks.length === 1 ? `Your click on ${name(c)}` : `All ${a.clicks.length} clicks on content Choose picked`} reached DY from outside the browser: you found ${a.clicks.length === 1 ? 'it' : 'them'} in DY’s API logs.`
        : (() => {
            const n = a.clicks.length - found.length;
            return `${n} of ${a.clicks.length} clicks ${n === 1 ? 'was' : 'were'} followed by ${types.join(' and ')} naming ${n === 1 ? 'it' : 'them'}; you found the other ${found.length === 1 ? 'one' : found.length} in DY’s API logs.`;
          })();
    return step('engagement', 'ok', text, checks, pageAt(c.t));
  }
  return step('engagement', 'todo', 'Click a product or banner that a Choose call picked (the API page lists them). It ticks when a CLICK or SLOT_CLICK naming it reaches DY.', checks);
}

// ---- API calls from the browser -------------------------------------------------------------------

/** The API page's checks that are the engagement step's: every other one is the API calls step's. */
const ENGAGEMENT_IDS = ['api.clicks', 'api.engagement-ids'];

/**
 * Listed when the browser calls DY's API: every call names the visitor the cookies name, gets an
 * answer, and sends the consent the page has. From the API page's own checks.
 */
function apiStep(j: Journey, r: Reports): QaStep | null {
  const a = r.api;
  const mine = a.calls.filter((c) => c.kind !== 'other');
  if (!mine.length) return null;
  // "Calls made on the site's server" is a question for the site's team, not a verdict.
  const checks = [...a.checks.filter((c) => !ENGAGEMENT_IDS.includes(c.id) && c.id !== 'api.server'), ...a.loads.flatMap((l) => l.checks)];
  const show: QaShow = { page: 'api', load: null, key: null };
  const by = (id: string) => checks.find((c) => c.id === id);
  const chooses = mine.filter((c) => c.kind === 'choose').length;
  const said = [chooses ? plural(chooses, 'Choose call') : '', mine.length - chooses ? plural(mine.length - chooses, 'Engagement call') : ''].filter(Boolean).join(' and ');
  const page = pageOf(loadOf(j, mine.at(-1)!.t)?.group);
  const named = ['api.one-device', 'api.ids-sent', 'api.ids-match'].map(by).find((c) => c?.status === 'ok');
  if (by('api.failed')?.status === 'ok' && named) {
    return step('api', 'ok', `${said} from the browser. ${named.detail}${by('api.consent')?.status === 'ok' ? ' The consent each call sent matched the page.' : ''}`, checks, page, { show });
  }
  const open = checks.find((c) => c.status === 'unknown');
  return step('api', 'todo', `${said} from the browser. ${open ? `${open.label}: ${open.detail}` : 'Waiting for their answers.'}`, checks, page, { show });
}

// ---- Every differing check has a step ---------------------------------------------------------------

const TYPE_STEP: Record<string, QaStepId> = { HOMEPAGE: 'home', CATEGORY: 'category', PRODUCT: 'product', CART: 'cart' };
const EVENT_STEP: Record<string, QaStepId> = {
  'add-to-cart-v1': 'product', 'remove-from-cart-v1': 'cart', 'sync-cart-v1': 'cart', 'purchase-v1': 'confirmation', 'login-v1': 'login', 'signup-v1': 'login',
};
/** Checks that belong to a step whatever page they were seen on. */
const CHECK_STEP: Record<string, QaStepId> = {
  'context.cart': 'cart', 'context.sku': 'product', 'context.order': 'product', 'context.route': 'route',
  'event.sync': 'cart', 'event.order': 'product', 'event.currency': 'product', 'event.cuidType': 'login',
  'identity.opt-out': 'consent',
};

interface Owned {
  check: Check;
  show: QaShow;
  page: QaStep['page'];
  /** How many times it was seen across the journey. */
  n: number;
}

/**
 * Every check a page shows as differing on this journey, under the step it belongs to: by what it
 * is about (CHECK_STEP, an event's type), else by the type of the page it was seen on. A check on a
 * page of no step's type (an account page's context, a custom event sent there) has no step.
 */
function ownedChecks(j: Journey, r: Reports): Map<QaStepId, Owned[]> {
  const out = new Map<QaStepId, Map<string, Owned>>();
  const add = (to: QaStepId | undefined, check: Check, show: QaShow, page: QaStep['page']) => {
    if (!to) return;
    const mine = out.get(to) ?? new Map<string, Owned>();
    const key = showKey(check);
    // The newest sighting speaks for it.
    mine.set(key, { check, show, page, n: (mine.get(key)?.n ?? 0) + 1 });
    out.set(to, mine);
  };
  for (const l of j.loads) {
    if (!isKnownLoad(l.group)) continue;
    const page = pageOf(l.group);
    for (const c of differing(setupReport(l.group).checks)) add('setup', c, { page: 'setup', load: l.group.page!.t, key: showKey(c) }, page);
  }
  for (const p of j.pages) {
    // As it loaded: the first context the load set; a page reached without a reload, the one it ended on.
    const first = p.index === 0 ? j.loads.find((x) => x.group.page?.t === p.load)?.ctxs[0]?.type ?? null : null;
    const type = first && TYPE_STEP[first] ? first : p.ctx?.type ?? null;
    for (const c of differing(p.checks)) add(CHECK_STEP[c.id] ?? (type ? TYPE_STEP[type] : undefined), c, ctxShow(p, c), at(p));
  }
  for (const g of r.events.groups) {
    const mine = g.type ? TYPE_STEP[g.type] : undefined;
    const page = g.url ? { url: g.url, t: g.load } : null;
    for (const c of differing(g.checks)) {
      // One page view per page change is the page-change step's to count.
      const to = c.id === 'event.views' && movedIn(j, g.load) ? 'route' : CHECK_STEP[c.id] ?? mine;
      add(to, c, { page: 'events', load: g.load, key: showKey(c) }, page);
    }
    for (const row of g.rows) {
      // An event with no step of its own (a custom event, a wishlist add) is its page's step's to carry.
      const to = row.source === 'uia' ? mine : (row.dyType ? EVENT_STEP[row.dyType] : undefined) ?? mine;
      for (const c of rowFindings(row)) add(to, c, rowShow(row, g.load), page);
    }
  }
  for (const c of differing(r.events.checks)) add(CHECK_STEP[c.id], c, { page: 'events', load: null, key: showKey(c) }, null);
  const api = [...r.api.checks, ...r.api.loads.flatMap((l) => l.checks)];
  for (const c of differing(api)) add(ENGAGEMENT_IDS.includes(c.id) ? 'engagement' : 'api', c, { page: 'api', load: null, key: showKey(c) }, null);
  for (const c of differing([...r.identity.checks, ...r.identity.consent.checks])) {
    add(CHECK_STEP[c.id] ?? (c.id.startsWith('consent.') ? 'consent' : 'identity'), c, { page: 'identity', load: null, key: showKey(c) }, null);
  }
  const cur = r.errors.current !== null ? r.errors.loads[r.errors.current] ?? null : null;
  for (const c of differing(errorsAcross(r.errors))) add('errors', c, { page: 'errors', load: cur?.t ?? null, key: showKey(c) }, cur ? { url: cur.url, t: cur.t } : null);
  return new Map([...out].map(([id, m]) => [id, [...m.values()]]));
}

/**
 * A step with what its pages show as differing anywhere on the journey: it can't read "Seen pass"
 * (or "Not seen yet") while one of its checks differs on a page load, and its list names them all.
 */
function withOwned(s: QaStep, own: Owned[] = []): QaStep {
  const have = new Set(differing(s.checks).map(showKey));
  const extra = own.filter((o) => !have.has(showKey(o.check)));
  const checks = extra.length ? [...differing(s.checks), ...extra.map((o) => o.check), ...s.checks.filter((c) => c.status !== 'differs')] : s.checks;
  // Already differing, or tried with nothing reaching DY: its own words lead, the rest join the list.
  if (s.status !== 'ok' && s.status !== 'todo') return extra.length ? { ...s, checks } : s;
  const differs = differing(checks);
  if (!differs.length) return s;
  // Where the page shows the first of them: the newest sighting on the journey.
  const seen = own.find((o) => showKey(o.check) === showKey(differs[0])) ?? null;
  const times = seen && seen.n > 1 ? ` Seen ${seen.n} times on this journey.` : '';
  const passed = s.status === 'ok' ? ` Otherwise: ${s.text}` : '';
  return {
    ...s,
    status: 'differs',
    text: `${findingText(differs)}${times}${passed}`,
    checks,
    page: seen?.page ?? s.page,
    ...(seen ? { show: seen.show } : {}),
    // Part of it was seen and something to do remains: Next still names it.
    ...(s.status === 'todo' && !s.auto ? { still: s.still ?? s.text } : {}),
  };
}

// ---- The report -------------------------------------------------------------------------------------

/** The TAM's mark on a click checked in DY's API logs (the API page sets it), by the click's time. */
export type LogMarkOf = (t: number) => 'found' | 'missing' | undefined;
const NO_MARKS: LogMarkOf = () => undefined;

/**
 * A step filled from a file a developer recorded (a HAR of a test order). The fix list writes a
 * ticket for each check of it that differs, as it does for any step.
 */
export interface QaAttached {
  id: QaStepId;
  /** The file's name. */
  file: string;
  step: QaStep;
}

export interface QaOptions {
  /** Steps the TAM skipped, as they don't apply to this site. */
  skipped?: QaStepId[];
  /** Steps the TAM said can't be tested in this run, with why: { confirmation: 'no test card' }. */
  notTested?: Partial<Record<QaStepId, string>>;
  /** Steps filled from a developer's file. */
  attached?: QaAttached[];
  logMark?: LogMarkOf;
}

/** A run's kept state (QaState in src/shared/log.ts) as the options qaReport reads. */
export function optionsOf(state: { skipped?: string[]; notTested?: Record<string, string>; attached?: Array<{ id: string; file: string; step: unknown }> } | null | undefined, logMark?: LogMarkOf): QaOptions {
  return {
    skipped: (state?.skipped ?? []) as QaStepId[],
    ...(state?.notTested ? { notTested: state.notTested as Partial<Record<QaStepId, string>> } : {}),
    ...(state?.attached?.length ? { attached: state.attached as QaAttached[] } : {}),
    ...(logMark ? { logMark } : {}),
  };
}

/** Steps that wait on DY collecting data: one cause (DY never told of the consent) keeps them all from being seen. */
const NEEDS_CONSENT: QaStepId[] = ['home', 'category', 'product', 'cart', 'route', 'confirmation', 'login', 'identity'];
/** An unknown that more browsing won't settle: the log can't show it. */
const CANNOT_TELL = /\bHAR\b|log has no|came back empty|with nothing|doesn’t record|didn’t record|doesn't record|before 0\.\d/;

/** The journey from `since`. The third argument is the options, or (as before 0.7.24) the steps the TAM skipped. */
export function qaReport(log: LogEntry[], since: number, opts: QaStepId[] | QaOptions = {}, mark?: LogMarkOf): QaReport {
  const o: QaOptions = Array.isArray(opts) ? { skipped: opts } : opts;
  const skipped = o.skipped ?? [];
  const logMark = mark ?? o.logMark ?? NO_MARKS;
  const journey = log.filter((e) => e.t >= since);
  const groups = groupByPage(journey);
  // Pages Chrome rendered ahead of a click that never came weren't visited: they aren't steps.
  const loads: Load[] = groups.filter((g) => g.page && seenLoad(g)).map((group) => ({ group, ctxs: contextsOf(group) }));
  const r = reportsOf(journey);
  const notes = journey.filter((e): e is NoteEntry => e.k === 'note').sort((a, b) => a.t - b.t);
  const j: Journey = { loads, notes, now: journey.reduce((m, e) => Math.max(m, e.t), since), pages: contextPages(journey, seenLoad) };
  const own = ownedChecks(j, r);
  const apiShow: QaShow = { page: 'api', load: null, key: null };
  const built: Array<QaStep | null> = [
    setupStep(j),
    homeStep(j, r),
    categoryStep(j, r),
    productStep(j, r),
    cartStep(j, r),
    routeStep(j),
    eventStep('confirmation', loads, r, ['purchase-v1'], 'Purchase', 'Place a test order and reach the confirmation page.', () => confirmationTried(j)),
    eventStep('login', loads, r, ['login-v1', 'signup-v1'], 'Login', 'Log in or sign up with a test account.', () => loginTried(j)),
    identityStep(loads, r),
    apiStep(j, r),
    { show: apiShow, ...engagementStep(j, r, logMark) },
    consentStep(j, r),
    errorsStep(j, r),
  ];
  let steps = built.filter((s): s is QaStep => !!s).map((s) => withOwned(s, own.get(s.id)));
  // A developer's file fills a step this journey never reached.
  steps = steps.map((s) => {
    const a = o.attached?.find((x) => x.id === s.id);
    return a && (s.status === 'todo' || s.status === 'missed') ? { ...a.step, from: a.file } : s;
  });
  steps = steps.map((s) => (skipped.includes(s.id) && s.status !== 'ok' ? { ...s, status: 'na' as const, skipped: true, text: 'Skipped: doesn’t apply to this site.' } : s));
  // One cause can keep several steps from being seen: the visitor accepted, and DY was never told.
  const consent = steps.find((s) => s.id === 'consent');
  const untold = consent?.status === 'missed' && consent.checks.some((c) => c.id === 'consent.accept' && c.status === 'differs');
  steps = steps.map((s): QaStep => {
    if (s.status === 'todo' && o.notTested?.[s.id] && !s.from) return { ...s, reason: o.notTested[s.id]!, text: `Not tested: ${o.notTested[s.id]}.` };
    if (untold && NEEDS_CONSENT.includes(s.id) && (s.status === 'todo' || s.status === 'missed')) {
      return { ...s, status: 'todo', blockedBy: 'consent', text: 'DY wasn’t told the visitor consented, so nothing for this step could reach it. Fix Consent, then test this step again.' };
    }
    if (s.status === 'todo' && !s.needs) {
      const stuck = s.checks.find((c) => c.status === 'unknown' && CANNOT_TELL.test(c.detail));
      if (stuck) return { ...s, needs: stuck.detail };
    }
    return s;
  });
  // An optional step counts once it's tried.
  const applies = steps.filter(counted);
  const next = steps.find((s) => (outcomeOf(s) === 'togo' && !(s.optional && !s.page) && !s.auto) || (s.status === 'differs' && !!s.still)) ?? null;
  return {
    since,
    steps,
    done: applies.filter((s) => s.status === 'ok').length,
    total: applies.length,
    loads: loads.filter((l) => isKnownLoad(l.group)).length,
    counts: qaCounts(steps),
    next: next?.id ?? null,
  };
}

// ---- Outcomes, in words ------------------------------------------------------------------------------

type Outcomed = Pick<QaStep, 'status'> & Partial<Pick<QaStep, 'reason' | 'needs' | 'blockedBy' | 'optional'>>;

/** A step counts unless it was skipped, or is optional and wasn't tried. */
const counted = (s: Outcomed): boolean => s.status !== 'na' && !(s.optional && s.status === 'todo');

/** How a step stands. After End (`ended`), a step still to do was not tested. */
export function outcomeOf(s: Outcomed, ended = false): QaOutcome {
  if (s.status === 'ok') return 'ok';
  if (s.status === 'differs') return 'differs';
  if (s.status === 'missed') return 'missed';
  if (s.status === 'na') return 'skipped';
  if (s.blockedBy) return 'blocked';
  if (s.reason) return 'not-tested';
  if (s.needs) return 'cannot-tell';
  return ended ? 'not-tested' : 'togo';
}

export function qaCounts(steps: Outcomed[], ended = false): QaCounts {
  const c: QaCounts = { ok: 0, differs: 0, missed: 0, blocked: 0, cannotTell: 0, togo: 0, notTested: 0, skipped: 0 };
  const key: Record<QaOutcome, keyof QaCounts> = { ok: 'ok', differs: 'differs', missed: 'missed', blocked: 'blocked', 'cannot-tell': 'cannotTell', togo: 'togo', 'not-tested': 'notTested', skipped: 'skipped' };
  for (const s of steps) if (counted(s) || s.status === 'na') c[key[outcomeOf(s, ended)]]++;
  return c;
}

const titleOf = (id: QaStepId): string => QA_STEPS.find((s) => s.id === id)?.title ?? id;

/** "6 seen pass · 2 differ · 2 tried, DY saw nothing · 1 to go": the run's outcome, in place of "6 of 11". */
export function outcomeLine(c: QaCounts, blocker: QaStepId | null = 'consent'): string {
  const parts = [
    c.ok ? `${c.ok} seen pass` : '',
    c.differs ? `${c.differs} ${c.differs === 1 ? 'differs' : 'differ'}` : '',
    c.missed ? `${c.missed} tried, DY saw nothing` : '',
    c.blocked ? `${c.blocked} blocked by ${blocker ? titleOf(blocker) : 'another step'}` : '',
    c.cannotTell ? `${c.cannotTell} cannot tell` : '',
    c.togo ? `${c.togo} to go` : '',
    c.notTested ? `${c.notTested} not tested` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Nothing seen yet';
}

export const QA_STATUS_WORDS: Record<QaStatus, string> = { ok: 'Seen pass', differs: 'Differs', missed: 'Tried, DY saw nothing', todo: 'Not seen yet', na: 'Skipped' };

/** The word on a step: its status, with "Not seen yet" split into why (14 Dec 2026). */
export function stepWord(s: Outcomed, ended = false): string {
  const o = outcomeOf(s, ended);
  return o === 'blocked' ? `Blocked by ${titleOf(s.blockedBy!)}` : o === 'not-tested' ? 'Not tested' : o === 'cannot-tell' ? 'Cannot tell' : QA_STATUS_WORDS[s.status];
}

/** Why a step wasn't tested, for an output: the reason given, else that the run didn't reach it. */
export function whyNotTested(s: Pick<QaStep, 'reason' | 'needs' | 'optional'>): string {
  return s.reason ?? (s.needs ? `cannot tell without ${s.needs.replace(/\.$/, '')}` : s.optional ? 'optional, not tried in this run' : 'not reached in this run');
}

const MARK: Record<QaStatus, string> = { ok: '✓', differs: '✕', missed: '!', todo: '○', na: '–' };

const sentence = (text: string): string => {
  const t = text.trim();
  return !t || /[.!?…”)]$/.test(t) ? t : `${t}.`;
};

/** The whole checklist as a note, for the go-live sign-off or the customer's developers. */
export function qaNote(q: Pick<QaReport, 'since' | 'steps'>, site: string | null, stamp: (t: number) => string, ended = false): string {
  const lines = [`Go-live QA${site ? ` on ${site}` : ''}, started ${stamp(q.since)}: ${outcomeLine(qaCounts(q.steps, ended))}`];
  for (const s of q.steps) {
    const word = outcomeOf(s, ended);
    const said = word === 'blocked' || word === 'cannot-tell' || (word === 'not-tested' && !s.reason) ? `${stepWord(s, ended)}. ${s.text}` : s.text;
    lines.push(`${MARK[s.status]} ${s.title}: ${said}`);
    if (s.status === 'differs') for (const c of s.checks.filter((x) => x.status === 'differs')) lines.push(`    ${c.label}: ${sentence(c.detail)}${c.fix ? ` Next step: ${sentence(c.fix)}` : ''}`);
  }
  return lines.join('\n');
}
