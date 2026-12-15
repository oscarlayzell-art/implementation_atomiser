// The go-live QA journey: a checklist that fills itself as the TAM browses a test journey. Each
// step ticks once the tool has seen it pass, from the moment the TAM started the journey, so
// nothing on the list depends on memory. Built from the same checks as the pages.

import { groupByPage, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import { contextReport, formatChecks } from './context.ts';
import type { EventRow } from './events.ts';
import { reportsOf, rowFindings, type Reports } from './findings.ts';
import { clickLabel, clickTargetOf, clickText, CONSENT_UI, consentSteps, seenLoad } from './identity.ts';
import { isKnownLoad, scriptRanAt } from './setup.ts';
import { dataOf } from './types.ts';
import { ctxMoments, ctxText, pageViews, type Ctx } from './signals.ts';
import type { Check } from './types.ts';

export type QaStepId = 'home' | 'category' | 'product' | 'cart' | 'confirmation' | 'login' | 'identity' | 'consent' | 'engagement';

/**
 * todo: not seen pass yet. ok: seen pass. differs: seen, and something differs. missed: the TAM
 * did it (a click, a form sent, a page opened) and DY saw nothing of it. na: skipped or doesn't apply.
 */
export type QaStatus = 'todo' | 'ok' | 'differs' | 'missed' | 'na';

export interface QaStep {
  id: QaStepId;
  title: string;
  /** What ticks it, in the plan's words. */
  wants: string;
  status: QaStatus;
  /** What the tool has seen for it, or what to do next. */
  text: string;
  /** The checks behind it: those that differ first, for copying. */
  checks: Check[];
  /** The page load that passed or failed it. */
  page: { url: string; t: number } | null;
  /** The TAM skipped it, as it doesn't apply to this site. */
  skipped: boolean;
  /** Counts only once it's tried: until then it's left out of "N of M". */
  optional: boolean;
  /** Worth knowing about the run, not a finding: "The run started with DY’s cookies already set…". */
  note?: string;
}

export interface QaReport {
  since: number;
  steps: QaStep[];
  /** Steps seen pass, of the steps that apply. */
  done: number;
  total: number;
  /** Page loads in the journey so far. */
  loads: number;
}

export const QA_STEPS: Array<{ id: QaStepId; title: string; wants: string; optional?: boolean }> = [
  { id: 'home', title: 'Home', wants: 'HOMEPAGE context set before the scripts, and one uia page view' },
  { id: 'category', title: 'Category', wants: 'A CATEGORY path in DY’s format, added to the category map' },
  { id: 'product', title: 'Product', wants: 'PRODUCT context with one SKU, then an Add to Cart with the same productId and a numeric value' },
  { id: 'cart', title: 'Cart', wants: 'CART context that agrees with Sync Cart and the items added' },
  { id: 'confirmation', title: 'Confirmation', wants: 'purchase-v1 with a uniqueTransactionId, cart lines that match the items added, and a numeric value' },
  { id: 'login', title: 'Login or signup', wants: 'A Login or Signup event with a CUID or hashed email' },
  { id: 'identity', title: 'Identity', wants: '_dyid_server set by the server on every page load, Secure, with _dyid’s value and about a year to run' },
  // Before Consent (the TAM's call, 13 Dec): the consent step ends with consent withdrawn, and then DY sends nothing.
  {
    id: 'engagement',
    title: 'API engagement',
    wants: 'A click on content a Choose call picked, then a CLICK or SLOT_CLICK Engagement call naming it, within 10 s, before you opt out',
    optional: true,
  },
  { id: 'consent', title: 'Consent', wants: 'DY.userActiveConsent set before api_static.js, and _dyid_server removed after consent is withdrawn' },
];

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

function step(id: QaStepId, status: QaStatus, text: string, checks: Check[] = [], page: QaStep['page'] = null): QaStep {
  const def = QA_STEPS.find((s) => s.id === id)!;
  const ordered = [...differing(checks), ...checks.filter((c) => c.status !== 'differs')];
  return { id, title: def.title, wants: def.wants, status, text, checks: ordered, page, skipped: false, optional: !!def.optional };
}

function homeStep(log: LogEntry[], loads: Load[], r: Reports): QaStep {
  const homes = loads.filter((l) => isKnownLoad(l.group) && l.ctxs[0]?.type === 'HOMEPAGE');
  if (!homes.length) {
    // The home page opened, but DY wasn't told it was one.
    const opened = [...loads].reverse().find((l) => isKnownLoad(l.group) && LOCALE_ROOT.test(pathOfUrl(l.group.page!.url)));
    if (opened) return step('home', 'missed', `Home page opened, but ${toldDy(opened)}.`, [], pageOf(opened.group));
    return step('home', 'todo', 'Open the home page.');
  }
  let worst: QaStep | null = null;
  for (const l of [...homes].reverse()) {
    const c = contextReport(log, l.group.page!.t);
    const views = r.events.groups.find((g) => g.t === l.group.page!.t)?.checks.find((x) => x.id === 'event.views') ?? null;
    const checks = [...c.timing, ...c.format, ...(views ? [views] : [])];
    const before = c.timing.find((x) => x.id === 'context.before');
    const uia = pageViews(l.group).length;
    if (!differing(checks).length && before?.status === 'ok' && uia === 1) {
      return step('home', 'ok', `HOMEPAGE set ${before.detail.replace(/^Set /, '').replace(/\.$/, '')}, and one page view.`, checks, pageOf(l.group));
    }
    if (differing(checks).length) worst ??= step('home', 'differs', differing(checks).map((x) => x.label).join('; '), checks, pageOf(l.group));
    else worst ??= step('home', 'todo', uia ? `HOMEPAGE seen: ${before?.detail ?? 'waiting for DY’s scripts'}` : 'HOMEPAGE seen. Waiting for DY’s page view.', checks, pageOf(l.group));
  }
  return worst!;
}

function categoryStep(loads: Load[]): QaStep {
  let bad: QaStep | null = null;
  for (const l of [...loads].reverse()) {
    for (const ctx of [...l.ctxs].reverse()) {
      if (ctx.type !== 'CATEGORY') continue;
      const checks = formatChecks(ctx);
      if (!differing(checks).length) return step('category', 'ok', `${ctxText(ctx)}, added to the category map.`, checks, pageOf(l.group));
      bad ??= step('category', 'differs', `${ctxText(ctx)}: ${differing(checks)[0].detail}`, checks, pageOf(l.group));
    }
  }
  return bad ?? step('category', 'todo', 'Open a category page.');
}

const rowsOf = (r: Reports, dyType: string): Array<{ row: EventRow; t: number }> =>
  r.events.groups.flatMap((g) => g.rows.filter((x) => x.dyType === dyType).map((row) => ({ row, t: g.t })));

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
    .map((p) => ({ id: `event.${p.key.replace(/\s+/g, '-')}`, label: `${label}: ${p.key}`, status: 'ok' as const, detail: `Sent ${p.sent}: ${p.check}`, value: p.sent }));
}

/** What differs, in a line: "Add to Cart: value sent null: Missing. …", then how many more. */
function findingText(checks: Check[]): string {
  const [first, ...rest] = checks;
  if (!first) return '';
  // "Add to Cart: productId sent "1082880036"; the context says "10828800"": what was sent, then what DY expected.
  const sent = /^Sent (.*?): (.*)$/.exec(first.detail);
  const head = sent ? `${first.label} sent ${sent[1]}; ${lowerFirst(sent[2])}` : /^Sent /.test(first.detail) ? `${first.label} sent ${first.detail.slice(5)}` : `${first.label}: ${first.detail}`;
  return `${head.replace(/\.$/, '')}${rest.length ? `. Also: ${rest.map((c) => c.label).join('; ')}` : ''}.`;
}

function productStep(j: Journey, r: Reports): QaStep {
  const { loads } = j;
  const adds = rowsOf(r, 'add-to-cart-v1');
  const good = adds.filter((x) => x.row.status === 'ok').at(-1);
  if (good) return step('product', 'ok', `Add to Cart: ${good.row.summary}.`, rowChecks(good.row, 'Add to Cart'), pageOf(loadAt(loads, good.t)));
  const bad = adds.at(-1);
  if (bad) {
    const checks = [...rowChecks(bad.row, 'Add to Cart'), ...passed(bad.row, 'Add to Cart')];
    return step('product', bad.row.status === 'differs' ? 'differs' : 'todo', bad.row.status === 'differs' ? findingText(differing(checks)) : `Add to Cart seen: ${bad.row.summary}.`, checks, pageOf(loadAt(loads, bad.t)));
  }
  // An add-to-cart button clicked, and no Add to Cart reached DY.
  const click = j.notes.filter((n) => n.kind === 'user-click' && ADD_WORDS.test(clickText(n)) && settled(j, n.t)).at(-1);
  if (click) {
    const l = loadOf(j, click.t);
    const ctx = l ? [...l.ctxs].reverse().find((c) => c.type === 'PRODUCT') : null;
    return step('product', 'missed', `“${clickLabel(click)}” clicked${ctx ? ` on ${ctxText(ctx)}` : ''}, but ${whyNothing(l ? [l] : [], 'Add to Cart')}`, ctx ? formatChecks(ctx) : [], pageOf(l?.group));
  }
  for (const l of [...loads].reverse()) {
    const ctx = [...l.ctxs].reverse().find((c) => c.type === 'PRODUCT');
    if (!ctx) continue;
    const checks = formatChecks(ctx);
    if (differing(checks).length) return step('product', 'differs', `${ctxText(ctx)}: ${differing(checks)[0].detail}`, checks, pageOf(l.group));
    return step('product', 'todo', `${ctxText(ctx)} seen. Now add it to the cart.`, checks, pageOf(l.group));
  }
  return step('product', 'todo', 'Open a product page and add it to the cart.');
}

function cartStep(log: LogEntry[], loads: Load[]): QaStep {
  let other: QaStep | null = null;
  for (const l of [...loads].reverse()) {
    if (!l.ctxs.some((c) => c.type === 'CART')) continue;
    const c = contextReport(log, l.group.page!.t);
    if (c.ctx?.type !== 'CART') continue;
    const cart = c.signals.find((x) => x.id === 'context.cart');
    const checks = [...c.format, ...(cart ? [cart] : [])];
    if (cart?.status === 'ok' && !differing(checks).length) return step('cart', 'ok', cart.detail, checks, pageOf(l.group));
    if (differing(checks).length) other ??= step('cart', 'differs', differing(checks)[0].detail, checks, pageOf(l.group));
    else other ??= step('cart', 'todo', `${ctxText(c.ctx)} seen. ${cart?.detail ?? 'Nothing to compare it with yet.'}`, checks, pageOf(l.group));
  }
  if (other) return other;
  const opened = [...loads].reverse().find((l) => isKnownLoad(l.group) && CART_PATH.test(pathOfUrl(l.group.page!.url)));
  if (opened) return step('cart', 'missed', `Cart page opened, but ${toldDy(opened)}.`, [], pageOf(opened.group));
  return step('cart', 'todo', 'Open the cart page, with something in the cart.');
}

function eventStep(id: 'confirmation' | 'login', loads: Load[], r: Reports, dyTypes: string[], name: string, todo: string, tried: () => QaStep | null = () => null): QaStep {
  const rows = dyTypes.flatMap((d) => rowsOf(r, d)).sort((a, b) => a.row.t - b.row.t);
  const good = rows.filter((x) => x.row.status === 'ok').at(-1);
  if (good) return step(id, 'ok', `${good.row.label ?? name}: ${good.row.summary}.`, rowChecks(good.row, good.row.label ?? name), pageOf(loadAt(loads, good.t)));
  const last = rows.at(-1);
  if (!last) return tried() ?? step(id, 'todo', todo);
  const checks = rowChecks(last.row, last.row.label ?? name);
  return last.row.status === 'differs'
    ? step(id, 'differs', differing(checks).map((c) => c.label).join('; '), checks, pageOf(loadAt(loads, last.t)))
    : step(id, 'todo', `${last.row.label ?? name} seen: ${last.row.summary}.`, checks, pageOf(loadAt(loads, last.t)));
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

/** What differs about _dyid_server, in one line: the first test that differs. The rest are in the step's tests. */
function identityHeadline(checks: Check[], r: Reports): string {
  const bad = differing(checks);
  const c = bad.find((x) => x.id === 'identity.present') ?? bad[0];
  if (!c) return identityText(checks, r);
  const was = r.identity.before ? 'wasn’t' : 'isn’t';
  const every = c.id === 'identity.every-load' ? /^(\d+) of (\d+)/.exec(c.detail) : null;
  const line =
    c.id === 'identity.present' ? `_dyid is set, but ${c.detail.replace(/\.$/, '')}.`
    : every ? `_dyid_server ${was} renewed on ${Number(every[2]) - Number(every[1])} of ${every[2]} page loads.`
    : c.id === 'identity.secure' ? `_dyid_server ${was} Secure.`
    : c.id === 'identity.match' ? '_dyid_server holds a different value from _dyid.'
    : c.id === 'identity.expiry' ? `_dyid_server expiry: ${lowerFirst(c.detail.replace(/\.$/, ''))}.`
    : c.id === 'identity.same-site' ? '_dyid_server is SameSite=Strict, so visits from links on other sites reach the server without it.'
    : c.id === 'identity.server' ? `_dyid_server ${lowerFirst(c.detail.replace(/\.$/, ''))}.`
    : `${c.label}: ${c.detail.replace(/\.$/, '')}.`;
  const why = c.id === 'identity.server' && /^Written /.test(c.detail) ? ` ${SAFARI}` : '';
  return `${line}${why}`;
}

function identityStep(loads: Load[], r: Reports): QaStep {
  const checks = [
    ...IDENTITY_IDS.map((id) => r.identity.checks.find((c) => c.id === id)).filter((c): c is Check => !!c),
    ...r.api.loads.flatMap((l) => l.checks).filter((c) => c.id === 'api.first-cookies'),
  ];
  const first = loads.find((l) => isKnownLoad(l.group))?.group.page ?? null;
  const returning = !!first?.sentDyCookies?.includes('_dyid');
  const fresh = returning ? ' The journey started with DY’s cookies already set: clear this site’s cookies before Home to test a first visit.' : '';
  if (!loads.some((l) => isKnownLoad(l.group))) return step('identity', 'todo', 'Clear this site’s cookies, then open the home page.', checks);
  // After an opt-out removed it, the checks judge the cookie as it was before.
  const opted = r.identity.before ? `Before you opted out at ${new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }).format(r.identity.before.at)}: ` : '';
  if (differing(checks).length) {
    const unread = r.identity.cookiesUnread ? 'Chrome’s reads of this site’s cookies came back empty, so this uses the changes Chrome reported.' : '';
    const note = [returning ? 'The run started with DY’s cookies already set. To test a first visit, clear this site’s cookies before Home.' : '', unread].filter(Boolean).join(' ');
    return { ...step('identity', 'differs', `${opted}${identityHeadline(checks, r)}`, checks, pageOf(first ? loads[0].group : null)), ...(note ? { note } : {}) };
  }
  const ok = IDENTITY_NEEDED.every((id) => checks.find((c) => c.id === id)?.status === 'ok');
  const fullLoads = loads.filter((l) => isKnownLoad(l.group)).length;
  if (ok && fullLoads >= 2) return step('identity', 'ok', `${opted}Set by the server on every page load, Secure, matching _dyid, with ${checks.find((c) => c.id === 'identity.expiry')?.detail ?? 'about a year'} to run.${fresh}`, checks);
  const open = checks.find((c) => c.status === 'unknown');
  const waiting = open ? `${open.label}: ${open.detail}` : !ok ? 'Waiting for the site’s server to set _dyid_server.' : '';
  return step('identity', 'todo', `${fullLoads < 2 ? 'Load another page: every page load should set it. ' : ''}${waiting}${fresh}`.trim(), checks);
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
  if (r.identity.har) return step('consent', 'todo', 'A HAR can’t show DY.userActiveConsent, so this step needs the live site.', checks);
  if (!consent.used) return step('consent', 'todo', 'DY.userActiveConsent hasn’t been set on a page in this journey. If the site doesn’t use it, skip this step.', checks);
  // The visitor accepted the banner and DY was never told: DY saw nothing of the journey after it.
  const accept = consent.checks.find((c) => c.id === 'consent.accept');
  if (accept?.status === 'differs' && !accept.detail.includes('DY was told only')) {
    const first = j.notes.filter((n) => n.kind === 'user-click' && accept.detail.includes(`“${clickLabel(n)}”`)).at(-1);
    return step('consent', 'missed', accept.detail, checks, pageOf(first ? loadOf(j, first.t)?.group : undefined));
  }
  if (differing(checks).length) {
    const [first, ...rest] = differing(checks);
    return step('consent', 'differs', `${first.label}: ${lowerFirst(first.detail.replace(/\.$/, ''))}.${rest.length ? ` Also: ${rest.map((c) => c.label).join('; ')}.` : ''}`, checks);
  }
  const timing = consent.checks.find((c) => c.id === 'consent.timing');
  if (timing?.status !== 'ok') return step('consent', 'todo', timing?.detail ?? 'Waiting for api_static.js.', checks);
  const unchanged = opt?.detail === 'Not tested yet' ? consentUnchanged(j) : null;
  if (unchanged) {
    return step('consent', 'missed', 'Consent was turned down in the site’s banner, but DY.userActiveConsent stayed true on the page loads after, so DY was never told.', checks, pageOf(loadOf(j, unchanged.t)?.group));
  }
  if (opt?.status !== 'ok') return step('consent', 'todo', `Set before api_static.js. Now withdraw consent in the site’s banner and load another page.${opt && opt.detail !== 'Not tested yet' ? ` (${opt.detail})` : ''}`, checks);
  return step('consent', 'ok', `Set before api_static.js, and _dyid_server went after consent was withdrawn: ${opt.detail}.`, checks);
}

function confirmationTried(j: Journey): QaStep | null {
  const opened = [...j.loads].reverse().find((l) => isKnownLoad(l.group) && CONFIRM_PATH.test(pathOfUrl(l.group.page!.url)) && settled(j, l.group.page!.t));
  return opened ? step('confirmation', 'missed', `Order confirmation page opened, but ${whyNothing([opened], 'Purchase')}`, [], pageOf(opened.group)) : null;
}

function loginTried(j: Journey): QaStep | null {
  const sent = j.notes.filter((n) => n.kind === 'user-login' && settled(j, n.t)).at(-1);
  if (sent) {
    const d = dataOf(sent.data);
    const signup = Number(d.passwords) > 1 || Number(d.fields) > 4;
    const at = j.loads.findIndex((l) => l === loadOf(j, sent.t));
    const involved = at >= 0 ? j.loads.slice(at, at + 2) : [];
    return step('login', 'missed', `${signup ? 'Sign-up' : 'Login'} form sent, but ${whyNothing(involved, signup ? 'Signup event' : 'Login event')}`, [], pageOf(involved[0]?.group));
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

/** The journey from `since`, with the steps the TAM skipped. */
/** The TAM's mark on a click checked in DY's API logs (the API page sets it), by the click's time. */
export type LogMarkOf = (t: number) => 'found' | 'missing' | undefined;
const NO_MARKS: LogMarkOf = () => undefined;

export function qaReport(log: LogEntry[], since: number, skipped: QaStepId[] = [], logMark: LogMarkOf = NO_MARKS): QaReport {
  const journey = log.filter((e) => e.t >= since);
  const groups = groupByPage(journey);
  // Pages Chrome rendered ahead of a click that never came weren't visited: they aren't steps.
  const loads: Load[] = groups.filter((g) => g.page && seenLoad(g)).map((group) => ({ group, ctxs: contextsOf(group) }));
  const r = reportsOf(journey);
  const notes = journey.filter((e): e is NoteEntry => e.k === 'note').sort((a, b) => a.t - b.t);
  const j: Journey = { loads, notes, now: journey.reduce((m, e) => Math.max(m, e.t), since) };
  const steps = [
    homeStep(journey, loads, r),
    categoryStep(loads),
    productStep(j, r),
    cartStep(journey, loads),
    eventStep('confirmation', loads, r, ['purchase-v1'], 'Purchase', 'Place a test order and reach the confirmation page.', () => confirmationTried(j)),
    eventStep('login', loads, r, ['login-v1', 'signup-v1'], 'Login', 'Log in or sign up with a test account.', () => loginTried(j)),
    identityStep(loads, r),
    engagementStep(j, r, logMark),
    consentStep(j, r),
  ].map((s) => (skipped.includes(s.id) && s.status !== 'ok' ? { ...s, status: 'na' as const, skipped: true, text: 'Skipped: doesn’t apply to this site.' } : s));
  // An optional step counts once it's tried.
  const applies = steps.filter((s) => s.status !== 'na' && !(s.optional && s.status === 'todo'));
  return { since, steps, done: applies.filter((s) => s.status === 'ok').length, total: applies.length, loads: loads.filter((l) => isKnownLoad(l.group)).length };
}

const MARK: Record<QaStatus, string> = { ok: '✓', differs: '✕', missed: '!', todo: '○', na: '–' };

const sentence = (text: string): string => {
  const t = text.trim();
  return !t || /[.!?…”)]$/.test(t) ? t : `${t}.`;
};

/** The whole checklist as a note, for the go-live sign-off or the customer's developers. */
export function qaNote(q: QaReport, site: string | null, stamp: (t: number) => string): string {
  const lines = [`Go-live QA${site ? ` on ${site}` : ''}, started ${stamp(q.since)}: ${q.done} of ${q.total} steps seen pass`];
  for (const s of q.steps) {
    lines.push(`${MARK[s.status]} ${s.title}: ${s.text}`);
    if (s.status === 'differs') for (const c of s.checks.filter((x) => x.status === 'differs')) lines.push(`    ${c.label}: ${sentence(c.detail)}${c.fix ? ` Next step: ${sentence(c.fix)}` : ''}`);
  }
  return lines.join('\n');
}

export const QA_STATUS_WORDS: Record<QaStatus, string> = { ok: 'Seen pass', differs: 'Differs', missed: 'Tried, DY saw nothing', todo: 'Not seen yet', na: 'Skipped' };
