// The go-live QA journey: a checklist that fills itself as the TAM browses a test journey. Each
// step ticks once the tool has seen it pass, from the moment the TAM started the journey, so
// nothing on the list depends on memory. Built from the same checks as the pages.

import { groupByPage, type LogEntry, type PageGroup } from '../shared/log.ts';
import { contextReport, formatChecks } from './context.ts';
import type { EventRow } from './events.ts';
import { reportsOf, rowFindings, type Reports } from './findings.ts';
import { isKnownLoad } from './setup.ts';
import { ctxMoments, ctxText, pageViews, type Ctx } from './signals.ts';
import type { Check } from './types.ts';

export type QaStepId = 'home' | 'category' | 'product' | 'cart' | 'confirmation' | 'login' | 'identity' | 'consent';

/** todo: not seen pass yet. ok: seen pass. differs: seen, and something differs. na: skipped or doesn't apply. */
export type QaStatus = 'todo' | 'ok' | 'differs' | 'na';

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

export const QA_STEPS: Array<{ id: QaStepId; title: string; wants: string }> = [
  { id: 'home', title: 'Home', wants: 'HOMEPAGE context set before the scripts, and one uia page view' },
  { id: 'category', title: 'Category', wants: 'A CATEGORY path in DY’s format, added to the category map' },
  { id: 'product', title: 'Product', wants: 'PRODUCT context with one SKU, then an Add to Cart with the same productId and a numeric value' },
  { id: 'cart', title: 'Cart', wants: 'CART context that agrees with Sync Cart and the items added' },
  { id: 'confirmation', title: 'Confirmation', wants: 'purchase-v1 with a uniqueTransactionId, cart lines that match the items added, and a numeric value' },
  { id: 'login', title: 'Login or signup', wants: 'A Login or Signup event with a CUID' },
  { id: 'identity', title: 'Identity', wants: '_dyid_server set by the server on every page load, Secure, with _dyid’s value and about a year to run' },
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

function step(id: QaStepId, status: QaStatus, text: string, checks: Check[] = [], page: QaStep['page'] = null): QaStep {
  const def = QA_STEPS.find((s) => s.id === id)!;
  const ordered = [...differing(checks), ...checks.filter((c) => c.status !== 'differs')];
  return { id, title: def.title, wants: def.wants, status, text, checks: ordered, page, skipped: false };
}

function homeStep(log: LogEntry[], loads: Load[], r: Reports): QaStep {
  const homes = loads.filter((l) => isKnownLoad(l.group) && l.ctxs[0]?.type === 'HOMEPAGE');
  if (!homes.length) return step('home', 'todo', 'Open the home page.');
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

function productStep(loads: Load[], r: Reports): QaStep {
  const adds = rowsOf(r, 'add-to-cart-v1');
  const good = adds.filter((x) => x.row.status === 'ok').at(-1);
  if (good) return step('product', 'ok', `Add to Cart: ${good.row.summary}.`, rowChecks(good.row, 'Add to Cart'), pageOf(loadAt(loads, good.t)));
  const bad = adds.at(-1);
  if (bad) {
    const checks = rowChecks(bad.row, 'Add to Cart');
    return step('product', bad.row.status === 'differs' ? 'differs' : 'todo', bad.row.status === 'differs' ? differing(checks).map((c) => c.label).join('; ') : `Add to Cart seen: ${bad.row.summary}.`, checks, pageOf(loadAt(loads, bad.t)));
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
  return other ?? step('cart', 'todo', 'Open the cart page, with something in the cart.');
}

function eventStep(id: 'confirmation' | 'login', loads: Load[], r: Reports, dyTypes: string[], name: string, todo: string): QaStep {
  const rows = dyTypes.flatMap((d) => rowsOf(r, d)).sort((a, b) => a.row.t - b.row.t);
  const good = rows.filter((x) => x.row.status === 'ok').at(-1);
  if (good) return step(id, 'ok', `${good.row.label ?? name}: ${good.row.summary}.`, rowChecks(good.row, good.row.label ?? name), pageOf(loadAt(loads, good.t)));
  const last = rows.at(-1);
  if (!last) return step(id, 'todo', todo);
  const checks = rowChecks(last.row, last.row.label ?? name);
  return last.row.status === 'differs'
    ? step(id, 'differs', differing(checks).map((c) => c.label).join('; '), checks, pageOf(loadAt(loads, last.t)))
    : step(id, 'todo', `${last.row.label ?? name} seen: ${last.row.summary}.`, checks, pageOf(loadAt(loads, last.t)));
}

const IDENTITY_IDS = ['identity.present', 'identity.server', 'identity.every-load', 'identity.secure', 'identity.match', 'identity.expiry'];
/** What the step needs to see pass. "On the device" shows only when _dyid_server is missing. */
const IDENTITY_NEEDED = IDENTITY_IDS.filter((id) => id !== 'identity.present');

function identityStep(loads: Load[], r: Reports): QaStep {
  const checks = [
    ...IDENTITY_IDS.map((id) => r.identity.checks.find((c) => c.id === id)).filter((c): c is Check => !!c),
    ...r.api.loads.flatMap((l) => l.checks).filter((c) => c.id === 'api.first-cookies'),
  ];
  const first = loads.find((l) => isKnownLoad(l.group))?.group.page ?? null;
  const returning = !!first?.sentDyCookies?.includes('_dyid');
  const fresh = returning ? ' The journey started with DY’s cookies already set: clear this site’s cookies before Home to test a first visit.' : '';
  if (!loads.some((l) => isKnownLoad(l.group))) return step('identity', 'todo', 'Clear this site’s cookies, then open the home page.', checks);
  if (differing(checks).length) return step('identity', 'differs', `${differing(checks).map((c) => c.label).join('; ')}.${fresh}`, checks, pageOf(first ? loads[0].group : null));
  const ok = IDENTITY_NEEDED.every((id) => checks.find((c) => c.id === id)?.status === 'ok');
  const fullLoads = loads.filter((l) => isKnownLoad(l.group)).length;
  if (ok && fullLoads >= 2) return step('identity', 'ok', `Set by the server on every page load, Secure, matching _dyid, with ${checks.find((c) => c.id === 'identity.expiry')?.detail ?? 'about a year'} to run.${fresh}`, checks);
  const open = checks.find((c) => c.status === 'unknown');
  const waiting = open ? `${open.label}: ${open.detail}` : !ok ? 'Waiting for the site’s server to set _dyid_server.' : '';
  return step('identity', 'todo', `${fullLoads < 2 ? 'Load another page: every page load should set it. ' : ''}${waiting}${fresh}`.trim(), checks);
}

function consentStep(r: Reports): QaStep {
  const consent = r.identity.consent;
  const opt = r.identity.checks.find((c) => c.id === 'identity.opt-out');
  const checks = [...consent.checks, ...(opt ? [opt] : [])];
  if (r.identity.har) return step('consent', 'todo', 'A HAR can’t show DY.userActiveConsent, so this step needs the live site.', checks);
  if (!consent.used) return step('consent', 'todo', 'DY.userActiveConsent hasn’t been set on a page in this journey. If the site doesn’t use it, skip this step.', checks);
  if (differing(checks).length) return step('consent', 'differs', differing(checks).map((c) => c.label).join('; '), checks);
  const timing = consent.checks.find((c) => c.id === 'consent.timing');
  if (timing?.status !== 'ok') return step('consent', 'todo', timing?.detail ?? 'Waiting for api_static.js.', checks);
  if (opt?.status !== 'ok') return step('consent', 'todo', `Set before api_static.js. Now withdraw consent in the site’s banner and load another page.${opt && opt.detail !== 'Not tested yet' ? ` (${opt.detail})` : ''}`, checks);
  return step('consent', 'ok', `Set before api_static.js, and _dyid_server went after consent was withdrawn: ${opt.detail}.`, checks);
}

/** The journey from `since`, with the steps the TAM skipped. */
export function qaReport(log: LogEntry[], since: number, skipped: QaStepId[] = []): QaReport {
  const journey = log.filter((e) => e.t >= since);
  const groups = groupByPage(journey);
  const loads: Load[] = groups.filter((g) => g.page).map((group) => ({ group, ctxs: contextsOf(group) }));
  const r = reportsOf(journey);
  const steps = [
    homeStep(journey, loads, r),
    categoryStep(loads),
    productStep(loads, r),
    cartStep(journey, loads),
    eventStep('confirmation', loads, r, ['purchase-v1'], 'Purchase', 'Place a test order and reach the confirmation page.'),
    eventStep('login', loads, r, ['login-v1', 'signup-v1'], 'Login', 'Log in or sign up with a test account.'),
    identityStep(loads, r),
    consentStep(r),
  ].map((s) => (skipped.includes(s.id) && s.status !== 'ok' ? { ...s, status: 'na' as const, skipped: true, text: 'Skipped: doesn’t apply to this site.' } : s));
  const applies = steps.filter((s) => s.status !== 'na');
  return { since, steps, done: applies.filter((s) => s.status === 'ok').length, total: applies.length, loads: loads.filter((l) => isKnownLoad(l.group)).length };
}

const MARK: Record<QaStatus, string> = { ok: '✓', differs: '✕', todo: '○', na: '–' };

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

export const QA_STATUS_WORDS: Record<QaStatus, string> = { ok: 'Seen pass', differs: 'Differs', todo: 'Not seen yet', na: 'Skipped' };
