// One fix list from every check, for the customer's team: the fixes in the order to do them, the
// questions only they can answer, and what already works. The Share menu renders it three ways
// (share.ts): the business review, a ticket per fix, and a brief for a coding assistant. Fixes
// the pilot wrote up (fixes-catalogue.ts) merge their checks into one; every other check that
// differs becomes a fix of its own, in the check's own words. Pure, so it's tested in Node.

import { siteOf } from '../shared/site.ts';
import type { LogEntry, PageGroup } from '../shared/log.ts';
import { hostText, lifeLabel } from '../shared/text.ts';
import { eventsSeen, type EventRow, type EventSeen } from './events.ts';
import {
  GROUP_OF_PAGE, OUTCOME_OF_PAGE, WORKING, burstFix, clicksFix, clicksQuestion, cspFix, missedStepFix, noViewFix, serverCookieFix, serverQuestion, skuFix, snippetFix, summaryText, valueFix,
  type ClickFacts, type CspDirective, type NoViewLoad, type ServerCookieFacts, type SnippetFacts, type ValueFacts,
} from './fixes-catalogue.ts';
import { CLICK_WINDOW_MS } from './api.ts';
import { outcomeOf, showKey, stepWord, whyNotTested, type QaOutcome, type QaReport, type QaShow, type QaStep, type QaStepId } from './qa.ts';
import { isApiUrl } from '../shared/api.ts';
import { contextPages, contextReport } from './context.ts';
import { dyCspVerdict, governing, parsePolicy } from './csp.ts';
import { errorsAcross, policiesOf } from './errors.ts';
import { seenLines, ticketWords, type TicketFacts } from './fixes-check-tickets.ts';
import { consentSteps, seenLoad } from './identity.ts';
import { reportsOf, rowFindings, type FindingPage, type Reports } from './findings.ts';
import { isKnownLoad, managerOn, notesOf, setByPage, setupReport, type SetupReport } from './setup.ts';
import { dataOf, type Check } from './types.ts';

export interface Code {
  lang: string;
  text: string;
}

export interface FixItem {
  /** Stable: 'snippet', 'add-to-cart-value', 'dyid-server', or the check's own ID. */
  id: string;
  /** The checks it closes. */
  checks: string[];
  /** For a fix made from one check: that check's label, to find it from the check. */
  checkLabel?: string;
  /** The pages it was seen on, for a re-test ("open /account/login"). */
  paths?: string[];
  /**
   * "Watch out for" lines that name another fix by its title, and hold only while that fix is in
   * what's shared. When the other fix is left out or done, reviewOf (qa-runs.ts) drops the line
   * and gives the AI brief back the steps (`alone`) that the other fix would have covered.
   */
  refs?: Array<{ fix: string; line: string; alone?: string[] }>;
  /**
   * DY received nothing for it: a step tried with nothing reaching DY, a page with no page view,
   * DY's scripts missing or blocked. Until the account manager sets priorities, these lead (reviewOf).
   */
  nothing?: boolean;
  /** Shared from Go-live QA: the steps it comes from, for "From the Identity step" and the links both ways. */
  steps?: StepRef[];
  /** Where its page shows it, for "Show on Events". */
  show?: QaShow;
  /** Set by reviewOf (qa-runs.ts): the account manager's priority. */
  priority?: 'high' | 'medium' | 'low';
  /** Set by reviewOf: when a run first saw it. */
  since?: number;
  /** Set by reviewOf: against the last run. */
  retest?: 'still' | 'untested' | 'new';
  page: FindingPage;
  /** The business version's heading. */
  group: string;
  /** What fixing it gives, for the summary: "complete your basket data". */
  outcome: string | null;
  business: {
    title: string;
    why: string;
    seen: string;
    who: string;
    done: string;
    effort: string | null;
    /** The title once a re-test confirms the fix: "Basket adds now reach DY with their value". */
    fixed?: string;
  };
  developer: {
    title: string;
    seen: string;
    who: string;
    effort: string | null;
    why: string;
    saw: string[];
    evidence: Code | null;
    sawAfter: string | null;
    expects: string;
    docs: { title: string; url: string } | null;
    /** How to fix: paragraphs, each with code after it when it has some. */
    fix: Array<{ text?: string; code?: Code }>;
    watch: string[];
    where: string;
    /** What the developer can check alone (DevTools lines), then "DY re-checks, and the Identity step passes." */
    done: string[];
  };
  ai: {
    title: string;
    evidence: string[];
    table: { head: string[]; rows: string[][] } | null;
    evidenceCode: Code | null;
    expected: string;
    where: string;
    change: Array<{ text?: string; code?: Code }>;
    humanSteps: string[];
    donts: string[];
    acceptance: string[];
  };
}

/** A Go-live QA step, as a fix or a question names it. */
export interface StepRef {
  id: QaStepId;
  title: string;
}

/** How a Go-live QA step stood when its fixes were shared: a run that's shared counts as ended. */
export interface TestedStep extends StepRef {
  outcome: QaOutcome;
  /** "Seen pass", "Differs", "Not tested", "Blocked by Consent"… */
  word: string;
  /** What the step saw, in its own words. */
  text: string;
  /** Why it wasn't tested, or what it would take to tell. */
  why?: string;
  auto?: boolean;
  /** Counts only once it's tried. */
  optional?: boolean;
  /** Filled from a file a developer recorded, by its name. */
  from?: string;
}

export interface FixQuestion {
  id: string;
  checks: string[];
  /** Shared from Go-live QA: the steps it comes from. */
  steps?: StepRef[];
  title: string;
  business: string;
  developer: string[];
  ai: string;
  /** One line, for the JSON. */
  ask: string;
}

export interface FixList {
  /** The host checked: www.example.com. */
  host: string | null;
  sectionId: string | null;
  region: 'EU' | 'US' | null;
  tool: string;
  from: number | null;
  to: number | null;
  loads: number;
  /** "checkout.har, a HAR saved by Chrome", when it was read from a file. */
  source: string | null;
  /** The summary's first sentence ("DY is installed on every page…"), when it has one. */
  installed: string | null;
  summary: string;
  working: string[];
  fixes: FixItem[];
  questions: FixQuestion[];
  /** "Google Tag Manager", when one adds DY's scripts. */
  tagManager: string | null;
  /** Every page load, oldest first, for the report's appendix. */
  pages: Array<{ t: number; path: string; type: string | null; received: string }>;
  /** The visitor IDs at the end. Not masked: they aren't sensitive (decided 13 Dec 2026). */
  ids: Array<{ name: string; value: string; domain: string; expiry: string; by: string | null }>;
  /** Shared from Go-live QA: how each step stood, for the "What we tested" block. */
  tested?: TestedStep[];
  /** Every event DY received, by name: the ones this build validates and the ones it only names. */
  events?: EventSeen[];
  /** The lng each page's context sent, most pages first: a fact, with no verdict. */
  languages?: Array<{ lng: string; pages: number }>;
  /** How the visit was made, as far as the log shows: "new visitor", "consent accepted". */
  conditions?: string[];
  /** The account manager's choices and the last run, once reviewOf (qa-runs.ts) has applied them. */
  review?: FixReview;
}

/** What reviewOf adds: fixes confirmed since the last run, or marked done, and how many were left out. */
export interface FixReview {
  /** The run this one was compared with. */
  against: { since: number; until: number } | null;
  fixed: Array<{ key: string; title: string; how: string; at: number | null; by: 'retest' | 'manual' }>;
  /** Fixes left out of what's shared. */
  left: number;
  /** Questions held back: the account manager hasn't confirmed them. */
  unasked?: number;
}

export interface FixOptions {
  version: string;
  /** For clock times in the business and developer versions; the AI version is in UTC. */
  timeZone?: string;
  source?: string | null;
  reports?: Reports;
  /** The account manager's mark on a click checked in DY's API logs (the API page sets it), by its time. */
  logMark?: (t: number) => 'found' | 'missing' | undefined;
  /** Shared from Go-live QA: what its steps caught joins the fixes. */
  qa?: Pick<QaReport, 'steps'>;
  /** The browser the visit was made in, when the panel knows it: "Chrome". */
  browser?: string | null;
}

const PAGE_ORDER: FindingPage[] = ['setup', 'context', 'events', 'api', 'identity', 'errors'];
const TYPE_NAME: Record<string, string> = { HOMEPAGE: 'home', CATEGORY: 'category', PRODUCT: 'product', CART: 'cart' };
/** The Identity checks about _dyid_server, in the order the cookie ticket picks its lead. */
const COOKIE_CHECKS = ['identity.present', 'identity.server', 'identity.every-load', 'identity.scope', 'identity.same-site', 'identity.match', 'identity.expiry', 'identity.secure', 'identity.opt-out'];

export function clockText(t: number, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone }).format(t);
}

function pathOfUrl(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split(/[?#]/)[0];
  }
}

/** Top-level keys one per line, values compact: how the pilot shows an event's props. */
export function prettyTop(v: unknown): string {
  const o = dataOf(v);
  const keys = Object.keys(o);
  if (!keys.length) return JSON.stringify(v);
  const spaced = (x: unknown) => JSON.stringify(x).replace(/,(?=["{[\d-]|true|false|null)/g, ', ').replace(/":/g, '": ').replace(/\{"/g, '{ "').replace(/\}/g, ' }').replace(/\{ \}/g, '{}');
  return `{\n${keys.map((k, i) => `  ${JSON.stringify(k)}: ${spaced(o[k])}${i < keys.length - 1 ? ',' : ''}`).join('\n')}\n}`;
}

/** A context as JSON with type, data and lng first, as DY's docs write it. */
function ctxJson(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const o = dataOf(v);
  const ordered: Record<string, unknown> = {};
  for (const k of ['type', 'data', 'lng']) if (k in o) ordered[k] = o[k];
  for (const k of Object.keys(o)) if (!(k in ordered)) ordered[k] = o[k];
  try {
    return JSON.stringify(Object.keys(o).length ? ordered : v);
  } catch {
    return null;
  }
}

function propsOf(row: EventRow): Record<string, unknown> | null {
  const v = dataOf(row.entry?.body?.value);
  const raw = v.props ?? dataOf(row.entry?.params).props;
  if (typeof raw === 'string') {
    try {
      return dataOf(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return raw && typeof raw === 'object' ? dataOf(raw) : null;
}

function money(n: string | null, currency: string | null): string | null {
  if (!n || !currency) return null;
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(Number(n));
  } catch {
    return `${n} ${currency}`;
  }
}

interface Occurrence {
  page: FindingPage;
  check: Check;
  path: string | null;
  /** The page load it is on, when it is on one (its page's time). */
  load?: number;
  /** When it was seen: its page load's start, or the event's own time. */
  t?: number;
  /** Who set the value it judges: "by an inline script (line 12)". */
  by?: string | null;
  /** Where its page shows it. */
  show?: QaShow;
}

/** Every differing check, with the page load it was seen on, oldest first. */
function occurrences(log: LogEntry[], r: Reports, setups: Array<{ group: PageGroup; report: SetupReport }>): Occurrence[] {
  const out: Occurrence[] = [];
  for (const { group, report } of setups) {
    const t = group.page!.t;
    for (const c of report.checks) out.push({ page: 'setup', check: c, path: pathOfUrl(group.page!.url), t, show: { page: 'setup', load: t, key: showKey(c) } });
  }
  // The Context page judges the load it shows; a fix list covers every load (the cart's context on
  // /basket/ as much as the home page's at the end).
  for (const { group } of setups) {
    const t = group.page!.t;
    const ctx = contextReport(log, t);
    for (const c of [...ctx.timing, ...ctx.format, ...ctx.signals]) {
      out.push({ page: 'context', check: c, path: ctx.url ? pathOfUrl(ctx.url) : null, load: t, t, by: ctx.by, show: { page: 'context', load: t, key: showKey(c) } });
    }
  }
  for (const c of r.events.checks) out.push({ page: 'events', check: c, path: null, show: { page: 'events', load: null, key: showKey(c) } });
  for (const g of [...r.events.groups].reverse()) {
    for (const c of g.checks) out.push({ page: 'events', check: c, path: g.path, load: g.load, t: g.t, show: { page: 'events', load: g.load, key: showKey(c) } });
    for (const row of g.rows) for (const c of rowFindings(row)) out.push({ page: 'events', check: c, path: g.path, t: row.t, show: { page: 'events', load: g.load, key: `ev:${row.id}` } });
  }
  for (const c of r.api.checks) out.push({ page: 'api', check: c, path: null, show: { page: 'api', load: null, key: showKey(c) } });
  for (const l of r.api.loads) {
    for (const c of l.checks) out.push({ page: 'api', check: c, path: l.group.page ? pathOfUrl(l.group.page.url) : null, t: l.group.page?.t, show: { page: 'api', load: null, key: showKey(c) } });
  }
  if (r.api.device) out.push({ page: 'api', check: r.api.device, path: null, show: { page: 'api', load: null, key: showKey(r.api.device) } });
  for (const c of r.identity.checks) out.push({ page: 'identity', check: c, path: null, show: { page: 'identity', load: null, key: showKey(c) } });
  for (const c of r.identity.consent.checks) out.push({ page: 'identity', check: c, path: null, by: r.identity.consent.by, show: { page: 'identity', load: null, key: showKey(c) } });
  // Every page load's errors and failed requests, not only the load the Errors page shows.
  const shownErrors = r.errors.current !== null ? r.errors.loads[r.errors.current]?.t ?? null : null;
  for (const c of errorsAcross(r.errors)) out.push({ page: 'errors', check: c, path: null, show: { page: 'errors', load: shownErrors, key: showKey(c) } });
  return out;
}

/** What a ticket made from one check needs to know about the visit. */
interface TicketContext {
  /** Page loads with DY's scripts, for "Seen on 3 of 14 page loads". */
  loads: number;
  region: 'EU' | 'US' | null;
  sectionId: string | null;
  timeZone?: string;
}

/** Checks that say DY got nothing at all: its scripts missing or blocked, a request that never arrived. */
const NOTHING_CHECKS = new Set(['setup.found', 'setup.loaded', 'errors.failed', 'event.sent']);

function genericFix(page: FindingPage, same: Occurrence[], t: TicketContext): FixItem {
  const c = same[0].check;
  const { loads } = t;
  const paths = [...new Set(same.map((o) => o.path).filter((p): p is string => !!p))];
  const n = same.length;
  const perLoad = same.every((o) => o.path);
  const seenDev = page === 'setup' ? `Seen on ${n} of ${loads} page loads` : perLoad ? `Seen on ${n} page ${n === 1 ? 'load' : 'loads'}` : n > 1 ? `Seen ${n} times` : 'Seen once';
  const seenBiz = page === 'setup' && n === loads ? `Seen on every page (${n} of ${loads} loads)` : perLoad ? `Seen on ${n} page ${n === 1 ? 'load' : 'loads'}` : n > 1 ? `Seen ${n} times on this visit` : 'Seen on this visit';
  // The Identity table's rows are about _dyid_server without saying so: a ticket has to.
  const subject = page === 'identity' && !['identity.present', 'identity.match'].includes(c.id) && !c.id.startsWith('consent.') ? '_dyid_server' : null;
  // DY expects the site's server to write _dyid_server, so its fixes are the back end's.
  const server = page === 'api' || !!subject;
  const label = subject ? `${subject}: ${c.label}` : c.label;
  // A table cell's detail can be one word ("No"): out of its table it needs its label.
  const stop = (x: string) => (/[.!?]$/.test(x) ? x : `${x}.`);
  const said = (d: string) => stop(d.split(/\s+/).length <= 3 ? `${c.label}: ${d.replace(/\.$/, '')}${subject ? ` (${subject})` : ''}` : d);
  const details = [...new Set(same.map((o) => said(o.check.detail)))];
  const saw = [details[0], ...(details.length > 1 ? [`${details.length - 1} more like it.`] : [])];
  if (paths.length) saw.push(`Pages: ${paths.slice(0, 5).map((p) => `\`${p}\``).join(', ')}${paths.length > 5 ? ` and ${paths.length - 5} more` : ''}.`);
  // The floor under every ticket: where and when it was first seen, who set the value, DY's doc for
  // the component and a check the developer can run; full wording where the catalogue has it.
  const facts: TicketFacts = {
    page,
    same: same.map((o) => ({ check: o.check, path: o.path, t: o.t, by: o.by })),
    region: t.region,
    sectionId: t.sectionId,
    clock: (at) => clockText(at, t.timeZone),
    clockUtc: (at) => clockText(at, 'UTC'),
  };
  const w = ticketWords(facts);
  // A next step can run long ("Add what DY lists to the policy: https://…"): the title is its first clause or sentence, the steps have all of it.
  const lead = c.fix?.split(': ')[0].split('. ')[0];
  const fixTitle = lead && subject ? `${lead} (${subject})` : lead;
  return {
    id: c.id,
    checks: [c.id],
    checkLabel: c.label,
    ...(NOTHING_CHECKS.has(c.id) || w.nothing ? { nothing: true } : {}),
    page,
    group: w.group ?? GROUP_OF_PAGE[page] ?? 'Other',
    outcome: w.outcome !== undefined ? w.outcome : OUTCOME_OF_PAGE[page] ?? null,
    business: {
      // A check's label says what DY expects: on its own it reads like a pass.
      title: `DY expects: ${label}`,
      // A one-word detail says little to a business reader: the next step says more.
      why: c.detail.split(/\s+/).length <= 3 && c.fix ? stop(c.fix) : details[0],
      seen: seenBiz,
      who: server ? 'Fixed by your back-end developers' : 'Fixed by your web developers',
      done: 'a re-check shows this as DY expects.',
      effort: null,
      fixed: `Now as DY expects: ${label}`,
      ...w.business,
    },
    developer: {
      title: fixTitle ?? label,
      seen: seenDev,
      who: server ? 'Back-end developers' : 'Web developers',
      effort: null,
      why: '',
      evidence: null,
      sawAfter: null,
      expects: `${label}.`,
      docs: null,
      fix: c.fix ? [{ text: stop(c.fix) }] : [],
      watch: [],
      where: '',
      done: [],
      ...w.developer,
      saw: [...saw, ...seenLines(facts)],
    },
    ai: {
      title: fixTitle ?? label,
      table: null,
      evidenceCode: null,
      expected: `${label}.`,
      where: '',
      change: c.fix ? [{ text: stop(c.fix) }] : [],
      humanSteps: [],
      donts: [],
      acceptance: [`This holds after the change: ${label}.`],
      ...w.ai,
      evidence: [...saw, ...seenLines(facts, true)],
    },
  };
}

export function fixList(log: LogEntry[], opts: FixOptions): FixList {
  const r = opts.reports ?? reportsOf(log);
  const tz = opts.timeZone;
  const groups = [...r.groups].filter((g) => g.page && isKnownLoad(g));
  const setups = groups.map((g) => ({ group: g, report: setupReport(g) }));
  const withScripts = setups.filter((s) => s.report.scripts.length);
  const firstUrl = groups[0]?.page?.url ?? null;
  const host = firstUrl ? hostText(firstUrl) : null;
  const sectionId = setups.find((s) => s.report.sectionId)?.report.sectionId ?? null;
  const region = setups.find((s) => s.report.region)?.report.region ?? null;
  const times = log.map((e) => e.t).filter((t) => Number.isFinite(t));
  const all = occurrences(log, r, setups);
  const differs = all.filter((o) => o.check.status === 'differs');
  const absorbed = new Set<Occurrence>();
  const fixes: FixItem[] = [];
  // The sightings behind each fix: where it shows on its page, and which QA steps it comes from.
  const seenBy = new Map<FixItem, Occurrence[]>();
  const put = (fix: FixItem, from: Occurrence[]): FixItem => {
    fixes.push(fix);
    seenBy.set(fix, from);
    return fix;
  };
  const ticket: TicketContext = { loads: withScripts.length || groups.length, region, sectionId, timeZone: tz };
  const has = (id: string) => differs.some((o) => o.check.id === id);
  let tagManager: { name: string; container: string | null } | null = null;
  // The snippet fix moves the context too, when the tag manager that adds DY's scripts sets it.
  let snippetMovesContext = false;
  // Another fix names the snippet fix by its ticket title: a number would be wrong as soon as the
  // account manager's priorities re-order the list (reviewOf, qa-runs.ts).
  const snippetTitle = (): string | null => fixes.find((f) => f.id === 'snippet')?.developer.title ?? null;

  // ---- Fix 1: the snippet, when a script such as a tag manager added it --------------------------
  const ownDiffers = setups.filter((s) => s.report.checks.some((c) => c.id === 'setup.own-code' && c.status === 'differs'));
  if (ownDiffers.length) {
    const scripts = ownDiffers.flatMap((s) => s.report.scripts);
    const adder = scripts.map((s) => s.copies.find((c) => c && !c.inline)).find((a) => a) ?? null;
    const m = adder?.manager ? /^(.*?)(?: \(([^)]+)\))?$/.exec(adder.manager) : null;
    const managerName = m?.[1] ?? 'another script';
    const container = m?.[2] ?? null;
    if (m) tagManager = { name: managerName, container };
    const loose = [...new Set(scripts.flatMap((s) => (s.attrs.length ? s.attrs : s.runsAsync ? ['async'] : [])))];
    const contexts = new Map<string, string | null>();
    let contextByManager = false;
    for (const g of groups) {
      const path = pathOfUrl(g.page!.url);
      const notes = notesOf(g.entries, 'context').filter(setByPage);
      const last = notes.at(-1);
      let json: string | null = null;
      json = last ? ctxJson(dataOf(last.data).value) : null;
      if (!contexts.has(path) || json) contexts.set(path, json);
      for (const n of notes) {
        const by = dataOf(n.data).by;
        if (adder?.manager && Array.isArray(by) && managerOn(by.map(String)) === adder.manager) contextByManager = true;
      }
    }
    const preconnect = ownDiffers.flatMap((s) => s.report.checks).find((c) => c.id === 'setup.preconnect' && c.status === 'differs');
    const facts: SnippetFacts = {
      managerName,
      container,
      where: adder?.where ?? null,
      loose,
      loads: ownDiffers.length,
      of: withScripts.length,
      pages: ownDiffers.map((s) => pathOfUrl(s.group.page!.url)),
      contextByManager,
      contexts: [...contexts].map(([path, json]) => ({ path, json })).slice(0, 8),
      sectionId,
      region,
      preconnectNote: preconnect ? `${preconnect.detail}` : null,
    };
    const from = differs.filter((o) => o.page === 'setup' && (o.check.id === 'setup.own-code' || o.check.id === 'setup.plain'));
    for (const o of from) absorbed.add(o);
    snippetMovesContext = contextByManager;
    const checks = ['setup.own-code', ...(has('setup.plain') ? ['setup.plain'] : [])];
    put({ ...snippetFix(facts, checks), page: 'setup' }, from);
  }

  // ---- SKUs sent as numbers in a page context's data (the TAM's call, 13 Dec: its own finding, not a
  // watch-out under the snippet): in the context (Context) and on the page view carrying it (Events).
  const numeric = (o: Occurrence) => (o.check.id === 'context.data' || o.check.id === 'event.data') && o.check.status === 'differs' ? /numbers, not only strings: ([^\s.,;]+)/.exec(o.check.detail)?.[1] ?? null : null;
  const skuSeen = differs.filter((o) => numeric(o));
  if (skuSeen.length) {
    // The loads whose own context sent a number in data, newest context of each.
    const loads: Array<{ path: string; type: string; json: string | null; manager: string | null }> = [];
    for (const g of groups) {
      const ctx = notesOf(g.entries, 'context').filter(setByPage).at(-1);
      const value = ctx ? dataOf(dataOf(ctx.data).value) : null;
      if (!value || !Array.isArray(value.data) || !value.data.some((x) => typeof x === 'number')) continue;
      const by = dataOf(ctx!.data).by;
      loads.push({ path: pathOfUrl(g.page!.url), type: String(value.type ?? 'OTHER').toUpperCase(), json: ctxJson(value), manager: Array.isArray(by) ? managerOn(by.map(String)) : null });
    }
    const first = loads[0] ?? null;
    const type = first?.type ?? 'CART';
    const same = loads.filter((l) => l.type === type);
    const paths = [...new Set(same.length ? same.map((l) => l.path) : skuSeen.map((o) => o.path).filter((x): x is string => !!x))];
    for (const o of skuSeen) absorbed.add(o);
    const checks = [...new Set(skuSeen.map((o) => o.check.id))].sort((a, b) => (a === 'context.data' ? -1 : b === 'context.data' ? 1 : 0));
    put({
      ...skuFix({ type, paths, sku: numeric(skuSeen[0])!, json: first?.json ?? null, manager: first?.manager ?? null, loads: Math.max(same.length, 1), snippet: snippetMovesContext ? snippetTitle() : null }, checks),
      page: 'context',
      paths,
    }, skuSeen);
  }

  // ---- Fix 2: Add to Cart's value ---------------------------------------------------------------
  const carts: Array<{ row: EventRow; path: string }> = [];
  for (const g of [...r.events.groups].reverse()) for (const row of g.rows) if (row.dyType === 'add-to-cart-v1' || row.name === 'Add to Cart') carts.push({ row, path: g.path });
  const noValue = carts.filter((x) => x.row.props.some((p) => p.key === 'value' && p.status === 'differs'));
  if (noValue.length) {
    const { row, path } = noValue[0];
    const prop = row.props.find((p) => p.key === 'value')!;
    const nums = /([\d.]+) × ([\d.]+) = ([\d.]+)/.exec(`${prop.check} ${prop.fix ?? ''}`);
    const props = propsOf(row);
    const currency = typeof props?.currency === 'string' ? props.currency : null;
    const expected = nums?.[3] ?? /here ([\d.]+)/.exec(prop.fix ?? '')?.[1] ?? null;
    const facts: ValueFacts = {
      at: clockText(row.t, tz),
      atUtc: `${clockText(row.t, 'UTC')} UTC`,
      path,
      props: props ? prettyTop(props) : null,
      sent: prop.sent,
      price: nums?.[1] ?? null,
      quantity: nums?.[2] ?? (typeof props?.quantity === 'number' ? String(props.quantity) : null),
      expected,
      currency,
      productId: typeof props?.productId === 'string' ? props.productId : null,
      count: noValue.length,
      of: carts.length,
      money: money(expected, currency),
    };
    const from = differs.filter((o) => o.page === 'events' && o.check.id === 'event.value' && /^Add to Cart: value$/.test(o.check.label));
    for (const o of from) absorbed.add(o);
    put({ ...valueFix(facts), page: 'events' }, from);
  }

  // ---- Fix 3: _dyid_server, one ticket for whatever its checks find ------------------------------
  // Who writes it, on which page loads, its domain, life, Secure, SameSite and value, and what
  // happens to it on opt-out are one change in one place: the Set-Cookie header the server sends.
  const cookieSeen = differs.filter((o) => o.page === 'identity' && COOKIE_CHECKS.includes(o.check.id));
  if (cookieSeen.length) {
    const id = r.identity;
    const dif = (cid: string): Check | null => cookieSeen.find((o) => o.check.id === cid)?.check ?? null;
    const script = !!dif('identity.server');
    const sets = id.serverSets.filter((x) => x.name === '_dyid_server' && !x.deleted);
    const set = sets.find((x) => x.how === 'script' && !x.byDy) ?? null;
    const writer = script ? set?.by.replace(/^by /, '') ?? id.dyidServerBy?.replace(/^(written )?by /, '') ?? null : null;
    // After an opt-out removed it, the cookie as it was before.
    const cookie = id.dyidServer ?? id.before?.dyidServer ?? null;
    const cookieHost = cookie?.domain ?? host ?? '';
    const every = /(\d+) of (\d+)/.exec(id.checks.find((c) => c.id === 'identity.every-load')?.detail ?? '');
    const setLoads = every ? Number(every[1]) : new Set(sets.map((x) => x.load)).size;
    const optOut = dif('identity.opt-out')?.detail ?? null;
    const ok = (cid: string) => id.checks.find((c) => c.id === cid && c.status === 'ok');
    const right = [
      ok('identity.match') ? 'it matches _dyid' : null,
      ok('identity.secure') ? 'is Secure' : null,
      ok('identity.expiry') ? `runs for ${ok('identity.expiry')!.detail}` : null,
      ok('identity.every-load') ? `was set on ${ok('identity.every-load')!.detail}` : null,
    ].filter((x): x is string => !!x);
    const serverAt = /at \+([\d,]+) ms/.exec(dif('identity.server')?.detail ?? '');
    const facts: ServerCookieFacts = {
      writer,
      writerOutside: !!writer && (/ from /.test(writer) || /gtm\.js|gtag|utag|launch-|tiqcdn|adobedtm/i.test(writer)),
      at: !script ? null : serverAt ? Number(serverAt[1].replace(/,/g, '')) : set?.at ?? null,
      hostOnly: !!cookie && !cookie.domain.startsWith('.'),
      host: cookieHost.replace(/^\./, ''),
      root: siteOf(cookieHost.replace(/^\./, '') || 'example.com'),
      // The life it has today, unless that is what differs.
      maxAge: dif('identity.expiry') ? null : (set ?? sets.at(-1))?.maxAge ?? null,
      setLoads,
      ofLoads: every ? Number(every[2]) : setLoads,
      right,
      optOut: optOut ? `${optOut.charAt(0).toUpperCase()}${optOut.slice(1)}${/[.]$/.test(optOut) ? '' : '.'}` : null,
      // The tag manager that adds DY's scripts also writes the cookie when its script is the writer.
      container: writer && tagManager?.container && /gtm\.js/.test(writer) && /Google Tag Manager/.test(tagManager.name) ? tagManager.container : null,
      scope: !!dif('identity.scope'),
      consent: !!dif('identity.opt-out'),
      script,
      absent: !!dif('identity.present'),
      everyLoad: dif('identity.every-load')?.detail ?? null,
      scopeText: dif('identity.scope')?.detail ?? null,
      sameSite: dif('identity.same-site')?.detail ?? null,
      insecure: !!dif('identity.secure'),
      expiry: dif('identity.expiry')?.detail ?? null,
      mismatch: !!dif('identity.match'),
    };
    // The check that leads comes first: COOKIE_CHECKS is in the order the ticket picks its title.
    const checks = COOKIE_CHECKS.filter((cid) => dif(cid));
    put({ ...serverCookieFix(facts, checks), page: 'identity' }, cookieSeen);
    for (const o of cookieSeen) absorbed.add(o);
  }

  // ---- Fix 4: page views, none on a page or several at once --------------------------------------
  const views = differs.filter((o) => o.page === 'events' && o.check.id === 'event.views' && !absorbed.has(o));
  // Only loads whose context was empty or missing: with a context set, the cause lies elsewhere.
  const noView = views.filter((o) => o.check.detail.startsWith('No uia page view')).map((o) => {
    const g = groups.find((x) => x.page!.t === o.load);
    const notes = g ? notesOf(g.entries, 'context').filter(setByPage) : [];
    const last = notes.at(-1);
    const value = last ? dataOf(last.data).value : undefined;
    const typed = !!value && typeof value === 'object' && !!(value as { type?: unknown }).type;
    const by = last ? dataOf(last.data).by : null;
    const load: NoViewLoad = {
      path: o.path ?? (g ? pathOfUrl(g.page!.url) : '/'),
      context: last ? 'empty' : 'missing',
      manager: Array.isArray(by) ? managerOn(by.map(String)) : null,
    };
    return { o, load, typed };
  }).filter((x) => !x.typed);
  const none = noView.map((x) => x.o);
  if (none.length) {
    const loads = noView.map((x) => x.load);
    const preConsent = all.some((o) => o.check.id === 'event.views' && o.check.status === 'na' && o.check.detail.includes('userActiveConsent'));
    // On those loads, Context's "no type", and "set before the scripts run" when the page set no
    // context at all, are the same empty context.
    // (on any load of those pages: before consent DY sends no page view, but the context is as empty).
    const emptyPaths = loads.map((l) => l.path);
    const sameCtx = differs.filter((o) => o.page === 'context' && !absorbed.has(o) && !!o.path && emptyPaths.includes(o.path)
      && (o.check.id === 'context.type' || (o.check.id === 'context.before' && /to undefined|no context/i.test(o.check.detail))));
    const fix = noViewFix({ loads, snippet: snippetMovesContext && loads.some((l) => l.manager) ? snippetTitle() : null, beforeConsent: preConsent });
    put({ ...fix, checks: [...fix.checks, ...new Set(sameCtx.map((o) => o.check.id))], paths: [...new Set(loads.map((l) => l.path))], page: 'events' }, [...none, ...sameCtx]);
    for (const o of [...none, ...sameCtx]) absorbed.add(o);
  }
  const bursts = views.filter((o) => !absorbed.has(o) && /page views? within|came within/.test(o.check.detail));
  if (bursts.length) {
    const d = bursts[0].check.detail;
    const n = Number(/(\d+) page views/.exec(d)?.[1] ?? 2);
    const time = /within ([\d.,]+ ?(?:ms|s))/.exec(d)?.[1] ?? 'a moment';
    const types = /with no click between them: (.+?)(?:, and \d+ more bursts? later)?\. DY counts/.exec(d)?.[1] ?? null;
    // Each page view of a burst also differs on its own row ("One page view at a time"): the same fix.
    const rowsToo = differs.filter((o) => o.page === 'events' && o.check.id === 'event.burst' && !absorbed.has(o));
    // On the load Context shows, one change (the context set once per page or route) also closes
    // "Doesn't switch while the page loads", and the OTHER DY used after the page emptied the context.
    const ctxToo = differs.filter((o) => o.page === 'context' && !absorbed.has(o) && bursts.some((b) => b.load === o.load)
      && (o.check.id === 'context.steady' || (o.check.id === 'context.own' && /emptied the context/.test(o.check.detail))));
    const fix = burstFix({ n, time, path: bursts[0].path ?? '/', types, loads: bursts.length });
    const closes = [...fix.checks, ...(rowsToo.length ? ['event.burst'] : []), ...new Set(ctxToo.map((o) => o.check.id))];
    put({ ...fix, checks: closes, paths: [...new Set(bursts.map((o) => o.path).filter((p): p is string => !!p))], page: 'events' }, [...bursts, ...rowsToo, ...ctxToo]);
    for (const o of [...bursts, ...rowsToo, ...ctxToo]) absorbed.add(o);
  }

  // ---- Fix 5: the site's security policy ----------------------------------------------------------
  const csp = differs.find((o) => o.page === 'errors' && o.check.id === 'errors.csp' && !absorbed.has(o));
  const shownAt = r.errors.current !== null ? r.errors.loads[r.errors.current]?.t : undefined;
  const shown = csp ? groups.find((g) => g.page!.t === shownAt) ?? groups.at(-1) : undefined;
  const policies = shown ? policiesOf(shown) ?? [] : [];
  if (csp && shown && policies.length) {
    // As the Errors page judges it: Choose or Engagement called from the browser.
    const usesApi = log.some((e) => (e.k === 'dy' && isApiUrl(e.url)) || (e.k === 'note' && /^(fetch|xhr)(-error)?$/.test(e.kind) && isApiUrl(String(dataOf(e.data).url ?? ''))));
    const verdict = dyCspVerdict(policies, shown.page!.url, setupReport(shown).region, usesApi);
    const kindOf = (why: string): CspDirective['kind'] => (/style/i.test(why) ? 'style' : /image/i.test(why) ? 'img' : /script|variation code/i.test(why) ? 'script' : 'connect');
    const directives: CspDirective[] = [];
    for (const m of verdict.misses) {
      let d = directives.find((x) => x.directive === m.directive);
      if (!d) {
        const g = policies.map((text) => governing(parsePolicy(text), m.directive)).find((x) => x && x.name === m.directive) ?? null;
        d = { directive: m.directive, missing: [], kind: kindOf(m.why), current: g ? [g.name, ...g.sources].join(' ') : null };
        directives.push(d);
      }
      if (!d.missing.includes(m.missing)) d.missing.push(m.missing);
    }
    if (directives.length) {
      const header = !!shown.page!.csp?.enforce?.length;
      put({ ...cspFix({ directives, source: header ? 'header' : 'meta tag', path: pathOfUrl(shown.page!.url) }), page: 'errors' }, [csp]);
      absorbed.add(csp);
    }
  }

  // ---- Every other check that differs: a fix of its own --------------------------------------------
  const byKey = new Map<string, Occurrence[]>();
  for (const o of differs) {
    if (absorbed.has(o)) continue;
    const key = `${o.page}:${o.check.id}:${o.check.label}`;
    byKey.set(key, [...(byKey.get(key) ?? []), o]);
  }
  for (const same of byKey.values()) put(genericFix(same[0].page, same, ticket), same);
  // The snippet fix, done as written, brings the preconnect links and the head position with it.
  const snippet = fixes.find((f) => f.id === 'snippet');
  for (const f of snippet ? fixes.filter((x) => x.id === 'setup.preconnect' || x.id === 'setup.head') : []) {
    const line = `The fix “${snippet!.developer.title}” moves the whole snippet: done as written, this one comes with it.`;
    f.refs = [{ fix: 'snippet', line }];
    f.developer.watch = [line, ...f.developer.watch];
  }

  // ---- Clicks on content Choose returned (Go-live QA's API engagement step) ----------------------
  // A click is tested once its Engagement call had 10 s to leave. One with none is a fix when the
  // account manager found it missing from DY's API logs, a question while nobody has looked.
  const end = times.length ? Math.max(...times) : 0;
  const mark = opts.logMark ?? (() => undefined);
  const tested = r.api.clicks.filter((c) => c.reported || end - c.t >= CLICK_WINDOW_MS);
  const unreported = tested.filter((c) => !c.reported);
  const notThere = unreported.filter((c) => mark(c.t) === 'missing');
  const unchecked = unreported.filter((c) => !mark(c.t));
  const found = unreported.filter((c) => mark(c.t) === 'found');
  const clickFacts = (xs: typeof tested): ClickFacts => {
    const c = xs.at(-1)!;
    const g = groups.filter((x) => x.page!.t <= c.t).at(-1);
    return {
      clicks: tested.length,
      unreported: xs.length,
      what: c.opened ? `the product ${c.opened}` : `“${c.text.replace(/\s+/g, ' ').trim().slice(0, 40) || 'content'}”`,
      where: c.where || null,
      path: g ? pathOfUrl(g.page!.url) : null,
      at: clockText(c.t, tz),
      atUtc: `${clockText(c.t, 'UTC')} UTC`,
      server: xs.some((x) => x.server),
      collect: region === 'EU' ? 'direct-collect.dy-api.eu' : 'direct-collect.dy-api.com',
    };
  };
  if (notThere.length) {
    const facts = clickFacts(notThere);
    put({ ...clicksFix(facts), page: 'api', paths: facts.path ? [facts.path] : [], show: { page: 'api', load: null, key: null } }, []);
  }

  // ---- Shared from Go-live QA: what its steps caught that no fix above covers ---------------------
  // A step tried with nothing reaching DY ("Tried, DY saw nothing") is a fix of its own; a step that
  // differs on a check no fix closes gets that check's fix. API engagement is the clicks above.
  // Accepting the banner never reached DY: the consent fix of its own, in place of the check's
  // plain one, whether or not Go-live QA is shared.
  const acceptAt = fixes.findIndex((f) => f.id === 'consent.accept');
  const acceptCheck = r.identity.consent.checks.find((c) => c.id === 'consent.accept');
  if (acceptAt >= 0 && acceptCheck && !acceptCheck.detail.includes('DY was told only')) {
    const old = fixes[acceptAt];
    const path = old.paths?.[0] ?? null;
    const item = { ...missedStepFix({ step: 'consent', title: 'Consent', text: acceptCheck.detail, path, accept: true }), id: 'consent.accept', page: old.page, paths: old.paths ?? [] };
    // Its code also sets the value above DY's scripts: the value and timing rows close with it.
    const folded = fixes.filter((f) => f.id === 'consent.value' || f.id === 'consent.timing');
    item.checks = [...item.checks, ...folded.flatMap((f) => f.checks)];
    fixes[acceptAt] = item;
    seenBy.set(item, [old, ...folded].flatMap((f) => seenBy.get(f) ?? []));
    for (const f of folded) fixes.splice(fixes.indexOf(f), 1);
  }
  const steps = opts.qa?.steps ?? [];
  for (const st of steps) {
    if (st.skipped || st.id === 'engagement') continue;
    const path = st.page ? pathOfUrl(st.page.url) : null;
    const accepted = st.id === 'consent' && st.checks.some((c) => c.id === 'consent.accept' && c.status === 'differs');
    if (st.status === 'missed' && accepted && fixes.some((f) => f.id === 'consent.accept')) continue;
    if (st.status === 'missed') {
      put({ ...missedStepFix({ step: st.id, title: st.title, text: st.text, path, accept: accepted }), page: stepPage(st), paths: path ? [path] : [], ...(st.show ? { show: st.show } : {}) }, []);
      continue;
    }
    if (st.status !== 'differs') continue;
    // What only the step sees: one page view per page change, or a file a developer recorded.
    for (const c of st.checks.filter((x) => x.status === 'differs')) {
      if (fixes.some((f) => closesCheck(f, c))) continue;
      const page = checkPage(c.id);
      const o: Occurrence = { page, check: c, path, ...(st.page ? { t: st.page.t } : {}), ...(st.show ? { show: st.show } : {}) };
      put({ ...genericFix(page, [o], ticket), ...(path ? { paths: [path] } : {}) }, [o]);
    }
  }

  fixes.sort((a, b) => PAGE_ORDER.indexOf(a.page) - PAGE_ORDER.indexOf(b.page));
  // Where each fix was seen, for a re-test.
  for (const f of fixes) {
    if (f.paths) continue;
    const closes = closesOf(f);
    const paths = differs.filter((o) => o.path && closes.some((c) => c.id === o.check.id && (!c.label || c.label === o.check.label))).map((o) => o.path!);
    f.paths = [...new Set(paths)].slice(0, 10);
  }
  // Where its page shows each fix (the newest sighting), and the Go-live QA steps it comes from.
  for (const f of fixes) {
    const from = seenBy.get(f) ?? [];
    const shown = [...from].reverse().find((o) => o.show)?.show;
    if (!f.show && shown) f.show = shown;
    const mine = stepsOf(f, from, steps);
    if (mine.length) f.steps = mine;
    // What only DY can confirm closes every ticket's "Done when".
    f.developer.done = [...f.developer.done, recheckLine(mine)];
  }

  // ---- Questions only the customer's team can answer ------------------------------------------------
  const questions: FixQuestion[] = [];
  // Clicks every one of which the account manager has checked in DY's API logs aren't a question.
  const unknownApi = all.filter((o) => o.page === 'api' && (o.check.id === 'api.server' || (o.check.id === 'api.clicks' && unchecked.length > 0)) && o.check.status === 'unknown');
  const serverAsked = r.api.server.length > 0 && unknownApi.length > 0;
  if (serverAsked) {
    const clicks = unknownApi.map((o) => /(\d+) clicks/.exec(o.check.detail)?.[1]).find((x) => x);
    const answer = r.api.server.flatMap((s) => s.answers)[0] ?? null;
    questions.push(serverQuestion({
      decisions: r.api.server.length,
      products: r.api.server.reduce((n, s) => n + s.slots.length, 0),
      endpoint: answer ? pathOfUrl(answer) : null,
      clicks: clicks ? Number(clicks) : null,
    }, [...new Set(unknownApi.map((o) => o.check.id))]));
  }

  // The server question already asks about its clicks.
  if (!serverAsked && !notThere.length && unchecked.length) questions.push(clicksQuestion(clickFacts(unchecked)));
  // A question comes from the step whose check can't tell: clicks from API engagement, the rest from API calls.
  for (const q of questions) {
    const mine = steps.filter((st) => !st.skipped && (q.checks.includes('api.clicks') || q.id.includes('click') ? st.id === 'engagement' : st.checks.some((c) => q.checks.includes(c.id))));
    const named = mine.length ? mine : steps.filter((st) => !st.skipped && st.id === 'engagement' && q.checks.some((c) => c.startsWith('api.')));
    if (named.length) q.steps = named.map((st) => ({ id: st.id, title: st.title }));
  }

  // ---- What works ---------------------------------------------------------------------------------
  const working: string[] = [];
  const allOk = (id: string, of = withScripts) => of.length > 0 && of.every((s) => s.report.checks.some((c) => c.id === id && c.status === 'ok'));
  // "On every page" only when every page load had DY's scripts.
  const installed = withScripts.length === groups.length && allOk('setup.found') && allOk('setup.loaded');
  if (installed) working.push(WORKING.loaded(withScripts.length));
  const typesOk: string[] = [];
  for (const type of Object.keys(TYPE_NAME)) {
    const loads = setups.filter((s) => notesOf(s.group.entries, 'context').filter(setByPage).some((n) => dataOf(dataOf(n.data).value).type === type));
    if (!loads.length || !allOk('setup.context-first', loads)) continue;
    const badView = r.events.groups.some((g) => g.type === type && g.rows.some((row) => row.props.some((p) => ['type', 'data'].includes(p.key) && p.status === 'differs')));
    if (!badView) typesOk.push(TYPE_NAME[type]);
  }
  if (typesOk.length) working.push(WORKING.types(typesOk));
  const consent = r.identity.consent.checks;
  if (consent.some((c) => c.id === 'consent.timing' && c.status === 'ok') && consent.some((c) => c.id === 'consent.wait' && c.status === 'ok')) working.push(WORKING.consent);
  const basketOk = carts.length > 0 && carts.every((x) => ['productId', 'quantity', 'currency'].every((k) => x.row.props.some((p) => p.key === k && p.status === 'ok')));
  if (basketOk) working.push(WORKING.basket);
  if (tested.length && unreported.length === found.length) working.push(WORKING.clicks(tested.length, [...new Set(tested.flatMap((c) => (c.reported ? [c.reported.type] : [])))], found.length));

  const installedText = installed ? `DY is installed on every page${typesOk.length ? `, and your ${typesOk.length >= 4 ? 'pages' : `${typesOk.length > 1 ? `${typesOk.slice(0, -1).join(', ')} and ${typesOk.at(-1)}` : typesOk[0]} pages`} tell DY what they are` : ''}.` : null;
  const outcomes = [...new Set(fixes.map((f) => f.outcome).filter((o): o is string => !!o))];

  const pages = groups.map((g) => {
    const t = g.page!.t;
    const ctx = notesOf(g.entries, 'context').filter(setByPage).map((n) => dataOf(dataOf(n.data).value).type).filter((x): x is string => typeof x === 'string');
    const rows = r.events.groups.filter((e) => e.load === t).flatMap((e) => e.rows.map((row) => row.label ?? row.name));
    const received = [...new Set(rows)];
    // Before the visitor consents DY collects nothing, which isn't a fault.
    const beforeConsent = r.events.groups.some((e) => e.load === t && e.checks.some((c) => c.id === 'event.views' && c.status === 'na' && c.detail.includes('userActiveConsent')));
    return { t, path: pathOfUrl(g.page!.url), type: ctx.at(-1) ?? null, received: received.length ? received.join(', ') : beforeConsent ? 'nothing yet (before consent)' : 'nothing' };
  });
  const now = times.length ? Math.max(...times) : 0;
  // The visitor's IDs at the end, or just before an opt-out removed them.
  const idSrc = r.identity.dyid || r.identity.dyidServer || !r.identity.before ? r.identity : r.identity.before;
  const ids = [idSrc.dyid ? { c: idSrc.dyid, by: idSrc.dyidBy } : null, idSrc.dyidServer ? { c: idSrc.dyidServer, by: idSrc.dyidServerBy } : null]
    .filter((x): x is NonNullable<typeof x> => !!x)
    .map(({ c, by }) => ({ name: c.name, value: c.value, domain: c.domain, expiry: c.expires ? lifeLabel(c.expires - now) : 'session', by: by?.replace(/^(written |set )?by /, '') ?? null }));

  return {
    host,
    sectionId,
    region,
    tool: `Implementation Atomiser ${opts.version}`,
    from: times.length ? Math.min(...times) : null,
    to: times.length ? Math.max(...times) : null,
    loads: groups.length,
    source: opts.source ?? null,
    installed: installedText,
    summary: summaryText(installedText, outcomes, fixes.length, questions.length),
    working,
    fixes,
    questions,
    tagManager: tagManager?.name ?? null,
    pages,
    ids,
    ...(steps.length ? { tested: steps.map(testedOf) } : {}),
    events: eventsSeen(r.events),
    languages: languagesOf(log),
    conditions: conditionsOf(r, groups, opts),
  };
}

/** A step as the outputs name it: a run that is shared counts as ended, so a step still to do was not tested. */
export function testedOf(st: QaStep): TestedStep {
  const outcome = outcomeOf(st, true);
  const open = outcome === 'not-tested' || outcome === 'cannot-tell';
  return {
    id: st.id,
    title: st.title,
    outcome,
    word: stepWord(st, true),
    text: st.text,
    ...(open ? { why: whyNotTested(st) } : {}),
    ...(st.auto ? { auto: true } : {}),
    ...(st.optional ? { optional: true } : {}),
    ...(st.from ? { from: st.from } : {}),
  };
}

/** The lng each page's context carried, most pages first. Any value is valid if it matches the product feed, so this is a fact, never a verdict. */
function languagesOf(log: LogEntry[]): Array<{ lng: string; pages: number }> {
  const counts = new Map<string, number>();
  for (const p of contextPages(log, seenLoad)) {
    const lng = p.ctx?.lng;
    if (typeof lng === 'string' && lng.trim()) counts.set(lng, (counts.get(lng) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([lng, pages]) => ({ lng, pages }));
}

/** How the visit was made, as far as the log shows: the browser, a new or a returning visitor, and the consent given. */
function conditionsOf(r: Reports, groups: PageGroup[], opts: FixOptions): string[] {
  const out: string[] = [];
  if (opts.browser) out.push(opts.browser);
  const first = groups[0]?.page ?? null;
  // A HAR may be saved without cookies, so it can't say.
  if (first && !r.identity.har) out.push(first.sentDyCookies?.includes('_dyid') ? 'returning visitor' : 'new visitor');
  if (r.identity.consent.used) {
    const accepted = groups.flatMap((g) => consentSteps(g)).some((x) => x.accepted === true);
    out.push(r.identity.before ? 'consent accepted, then withdrawn' : accepted ? 'consent accepted' : 'consent not given');
  }
  return out;
}

/** A check a fix closes: by ID and label, and for page views by which of the two page-view fixes it is. */
function closesCheck(f: Pick<FixItem, 'id' | 'checks' | 'checkLabel'>, c: Check): boolean {
  if (!closesOf(f).some((x) => x.id === c.id && (!x.label || x.label === c.label))) return false;
  if (c.id !== 'event.views') return true;
  const none = c.detail.startsWith('No uia page view');
  return f.id === 'page-views-none' ? none : f.id === 'page-views-burst' ? !none : true;
}

/** The Go-live QA steps a fix comes from: the step tried with nothing reaching DY, else every step that lists one of its sightings. */
function stepsOf(f: FixItem, from: Occurrence[], steps: QaStep[]): StepRef[] {
  const live = steps.filter((st) => !st.skipped);
  const ref = (st: QaStep): StepRef => ({ id: st.id, title: st.title });
  const direct = f.checks.map((c) => /^qa\.(.+)$/.exec(c)?.[1]).filter((x): x is string => !!x);
  if (direct.length) return live.filter((st) => direct.includes(st.id)).map(ref);
  if (f.id === 'api-clicks') return live.filter((st) => st.id === 'engagement').map(ref);
  const differing = (st: QaStep) => st.checks.filter((c) => c.status === 'differs');
  // The same sighting, word for word; else the same check (a step keeps its newest sighting only).
  const same = live.filter((st) => differing(st).some((c) => from.some((o) => o.check.id === c.id && o.check.label === c.label && o.check.detail === c.detail)));
  return (same.length ? same : live.filter((st) => differing(st).some((c) => closesCheck(f, c)))).map(ref);
}

/** "the Product and Cart steps", for a sentence. */
export function stepsText(steps: StepRef[]): string {
  const names = steps.map((x) => x.title);
  return `the ${names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`} ${names.length === 1 ? 'step' : 'steps'}`;
}

/** The last "Done when" line: what only DY can confirm. */
function recheckLine(steps: StepRef[]): string {
  return steps.length ? `DY re-checks, and ${stepsText(steps)} ${steps.length === 1 ? 'passes' : 'pass'}.` : 'DY re-checks it.';
}

/** Where a QA step's fix belongs, for its group and who fixes it. */
function stepPage(st: Pick<QaStep, 'id'>): FindingPage {
  const PAGE: Partial<Record<QaStepId, FindingPage>> = {
    setup: 'setup', home: 'context', category: 'context', cart: 'context', route: 'context', identity: 'identity', consent: 'identity', api: 'api', engagement: 'api', errors: 'errors',
  };
  return PAGE[st.id] ?? 'events';
}

/** The page a check lives on, by its ID. */
function checkPage(id: string): FindingPage {
  const head = id.split('.')[0];
  return head === 'setup' ? 'setup' : head === 'context' ? 'context' : head === 'api' ? 'api' : head === 'identity' || head === 'consent' ? 'identity' : head === 'errors' ? 'errors' : 'events';
}

/** QA's steps as checks, for a re-test: a step fix is fixed once the next run sees its step pass. */
export function qaSeen(q: Pick<QaReport, 'steps'>): CheckSeen[] {
  return q.steps
    .filter((st) => !st.skipped)
    .map((st) => ({ id: `qa.${st.id}`, label: st.title, status: st.status === 'ok' ? 'ok' : st.status === 'differs' || st.status === 'missed' ? 'differs' : 'unknown', detail: st.text, path: st.page ? pathOfUrl(st.page.url) : null }));
}

/** The checks a fix closes, by ID and, where one ID covers several things, by label. The first leads. */
export function closesOf(f: Pick<FixItem, 'id' | 'checks' | 'checkLabel'>): Array<{ id: string; label?: string }> {
  if (f.checkLabel) return [{ id: f.checks[0] ?? f.id, label: f.checkLabel }];
  // event.value is every event's value: this fix is Add to Cart's.
  if (f.id === 'add-to-cart-value') return [{ id: 'event.value', label: 'Add to Cart: value' }];
  return f.checks.map((id) => ({ id }));
}

export interface CheckSeen {
  id: string;
  label: string;
  status: Check['status'];
  detail: string;
  path: string | null;
}

/** Every check the log gives, passing ones too (event rows' properties included), for a re-test. */
export function checksSeen(log: LogEntry[], reports?: Reports): CheckSeen[] {
  const r = reports ?? reportsOf(log);
  const groups = [...r.groups].filter((g) => g.page && isKnownLoad(g));
  const setups = groups.map((g) => ({ group: g, report: setupReport(g) }));
  const out: CheckSeen[] = occurrences(log, r, setups).map((o) => ({ id: o.check.id, label: o.check.label, status: o.check.status, detail: o.check.detail, path: o.path }));
  // occurrences has only the event rows' checks that differ (as the pages show them): add the rest.
  for (const g of r.events.groups) {
    for (const row of g.rows) {
      const name = row.label ?? row.name;
      for (const p of row.props) if (p.status && p.status !== 'differs') out.push({ id: `event.${p.key.replace(/\s+/g, '-')}`, label: `${name}: ${p.key}`, status: p.status, detail: `Sent ${p.sent}: ${p.check}`, path: g.path });
      for (const c of row.checks) if (c.status !== 'differs') out.push({ id: c.id, label: `${name}: ${c.label}`, status: c.status, detail: c.detail, path: g.path });
    }
  }
  return out;
}

/** The fix that closes a check, for a finding's Copy as ticket. */
export function fixForCheck(list: FixList, check: Pick<Check, 'id' | 'label'>): FixItem | null {
  const named = list.fixes.filter((f) => f.checks.includes(check.id));
  // A merged fix (the snippet, _dyid_server) closes the check wherever it shows.
  const merged = named.find((f) => f.id !== check.id);
  if (merged) return merged;
  // One check can give several fixes, one per event: an event's row shows the label without the event's name.
  return named.find((f) => f.checkLabel === check.label) ?? named.find((f) => f.checkLabel?.endsWith(`: ${check.label}`)) ?? (named.length === 1 ? named[0] : null);
}
