// The API calls page: Experience API calls made from the browser (Choose and Engagement), the
// setup the site uses, and whether every call identifies the visitor the way that setup needs.
// Rules: the TAM identification write-up (script only, API first, script first, calls on the
// customer's server), the check catalogue's API rows with the TAM review's comments, and dy.dev's Choose and
// Engagement references. Each fix is the catalogue's "Next step". Cookies outlive page loads, so
// this reads the whole visit in the tab's log.

import {
  API_KINDS,
  apiIds,
  chooseAnswer,
  chooseRequest,
  CONTROL_BUCKETS,
  controlBucket,
  engagementItems,
  isNoDecision,
  type ApiIds,
  type Choice,
  type ChooseAnswer,
  type ChooseRequest,
  type EngagementItem,
  type ReturnedCookie,
  type Variation,
} from '../shared/api.ts';
import { parseSetCookie } from '../shared/decode.ts';
import { decisionHash, findDyIds, type DyId } from '../shared/dyids.ts';
import { hash53 } from '../shared/hash.ts';
import { blindCookieReads, groupByPage, pageIndexAt, pagesOf, type CookieChangeEntry, type CookieInfo, type DyRequestEntry, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import { formatMs } from '../shared/text.ts';
import { consentSteps } from './identity.ts';
import { clockOf, HAR_ONLY, isKnownLoad, notesOf, scriptFileOf } from './setup.ts';
import { ctxData, ctxMoments, ctxText, type Ctx } from './signals.ts';
import { check, dataOf, type Check, type CheckStatus } from './types.ts';

// The catalogue's next steps.
const FIX_CONSENT = 'Send user.active_consent_accepted as the same true or false as DY.userActiveConsent.accepted, on every call';
const FIX_CONTEXT = 'Send DY.recommendationContext’s type and data as Choose’s context.page, read when the call goes out (on a single-page site, after the route changes)';
export const FIX_IDS_SENT = 'Send dyid, dyid_server and the session dy whenever the cookies exist';
export const FIX_IDS_MATCH = 'Pass _dyid and _dyid_server as dyid and dyid_server, and _dyjsession as the session’s dy';
export const FIX_ONE_DEVICE = 'Pass the same IDs in every later call, from the cookies or the first Choose response';
export const FIX_API_FIRST = 'Set both cookies as soon as the Choose response arrives, before the DY scripts run, or send Choose after the script';
export const FIX_FIRST_ALONE = 'Send the first Choose alone, then pass its IDs in the rest';
export const FIX_COOKIES = 'Set every cookie in the response’s cookies array after every call, so maxAge stays fresh';
export const FIX_ENGAGEMENT = 'Report CLICK with the decisionId, and SLOT_CLICK with the slotId, taken from the Choose response';
export const FIX_DECISIONS = 'Rule out the global control group, then check selector names, targeting and schedule in Experience OS';
export const FIX_SERVER = 'Ask the customer which calls run on the server, then hold those calls to the API-first or script-first rules';
export const FIX_FAILED = 'Check the request’s status and the Content Security Policy';
export const FIX_CLICKS = 'Report SLOT_CLICK with the slot’s slotId, or CLICK with the decisionId, on every click: from the browser or the server';

/** The visitor's cookies each call is compared with, and the request field that carries each. */
export const ID_FIELDS = [
  { field: 'user.dyid', cookie: '_dyid', key: 'dyid' },
  { field: 'user.dyid_server', cookie: '_dyid_server', key: 'dyidServer' },
  { field: 'session.dy', cookie: '_dyjsession', key: 'session' },
] as const;

export type IdCookieName = (typeof ID_FIELDS)[number]['cookie'];
const TRACKED: readonly string[] = ID_FIELDS.map((f) => f.cookie);

const DAY_S = 86_400;

/** "…5678": the end of an ID, enough to tell two apart without showing the whole of it. */
export function idTail(v: string): string {
  return v.length <= 6 ? v : `…${v.slice(-4)}`;
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
/** "the page load", "both page loads", "all 5 page loads". */
const every = (n: number) => (n === 1 ? 'the page load' : n === 2 ? 'both page loads' : `all ${n} page loads`);
const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

// ---- The visitor's cookies over time -----------------------------------------------------------

interface Fact {
  t: number;
  /** The value then, or null when the cookie wasn't there. */
  v: string | null;
  /** Seconds since the epoch; null for a session cookie; undefined when not known. */
  exp: number | null | undefined;
  src: 'snapshot' | 'change';
  /** From a HAR: first seen in a request's Cookie header, so set at some point before t. */
  seen?: true;
}

export interface CookieAt {
  /** null: no such cookie. */
  value: string | null;
  /** Whether the log tells: false when it holds no value from that moment. */
  known: boolean;
}

/** Pick the copy the site's pages read: the whole-domain one when there are two. */
function pick(jar: Map<string, CookieInfo>, name: string): CookieInfo | null {
  const all = [...jar.values()].filter((c) => c.name === name);
  return all.find((c) => c.domain.startsWith('.')) ?? all[0] ?? null;
}

/**
 * The ID cookies the page had at any moment: from each cookie snapshot (taken as pages load) and
 * every change Chrome reported, plus which DY cookies each page request carried.
 */
export class CookieTimeline {
  private facts = new Map<string, Fact[]>();
  private pages: Array<{ t: number; sent: string[] }> = [];
  /** Built from a HAR: the page's cookies show only when a request carries them. */
  readonly har: boolean;
  /** A HAR saved without cookies: nothing about the page's cookies is known. */
  readonly blind: boolean;

  constructor(log: LogEntry[]) {
    const sorted = [...log].sort((a, b) => a.t - b.t);
    let jar = new Map<string, CookieInfo>();
    const key = (c: CookieInfo) => `${c.name}|${c.domain.replace(/^\./, '')}|${c.path}`;
    const record = (t: number, src: Fact['src'], names: readonly string[]) => {
      for (const name of names) {
        const c = pick(jar, name);
        // A cookie a HAR only saw in a Cookie header has no expiry on record.
        const fact: Fact = { t, v: c ? c.value : null, exp: c && !c.unknown ? (c.session || !c.expirationDate ? null : c.expirationDate) : undefined, src };
        if (c?.unknown && src === 'change') fact.seen = true;
        const list = this.facts.get(name);
        if (list) list.push(fact);
        else this.facts.set(name, [fact]);
      }
    };
    const unread = blindCookieReads(log);
    for (const e of sorted) {
      if (e.k === 'cookies' && unread.has(e.t)) continue;
      if (e.k === 'cookies') {
        jar = new Map(e.cookies.map((c) => [key(c), c]));
        record(e.t, 'snapshot', TRACKED);
      } else if (e.k === 'cookie-change') {
        if (e.removed) jar.delete(key(e.cookie));
        else jar.set(key(e.cookie), e.cookie);
        if (TRACKED.includes(e.cookie.name)) record(e.t, 'change', [e.cookie.name]);
      } else if (e.k === 'page' && !e.speculative) {
        this.pages.push({ t: e.t, sent: e.sentDyCookies ?? [] });
      }
    }
    this.har = log.some((e) => (e.k === 'page' && e.from === 'har') || (e.k === 'cookie-change' && e.cause === 'har'));
    this.blind = this.har && !log.some((e) => e.k === 'cookie-change' || e.k === 'site-set-cookie' || (e.k === 'page' && (e.sentDyCookies ?? []).length > 0));
  }

  /** The first page request after t that carried the cookie. */
  nextSent(name: string, t: number): number | null {
    return this.pages.find((p) => p.t > t && p.sent.includes(name))?.t ?? null;
  }

  /** The cookie as a request sent at t would have found it. */
  at(name: string, t: number): CookieAt {
    if (this.blind) return { value: null, known: false };
    const facts = this.facts.get(name) ?? [];
    let before: Fact | null = null;
    for (const f of facts) if (f.t <= t) before = f;
    if (before) return { value: before.v, known: true };
    // Nothing read yet on this visit: the page request shows whether the cookie existed.
    const page = [...this.pages].reverse().find((p) => p.t <= t);
    if (page && !page.sent.includes(name)) return { value: null, known: true };
    // It existed: its first reading, if nothing changed it in between.
    const after = facts.find((f) => f.t > t);
    if (after && after.src === 'snapshot' && after.v !== null) return { value: after.v, known: true };
    return { value: null, known: false };
  }

  /** The first reading after t: what a write in between left. */
  firstAfter(name: string, t: number): Fact | null {
    return (this.facts.get(name) ?? []).find((f) => f.t > t) ?? null;
  }

  /** Every reading after t, in order. */
  after(name: string, t: number): Fact[] {
    return (this.facts.get(name) ?? []).filter((f) => f.t > t);
  }
}

// ---- Calls -------------------------------------------------------------------------------------

export type CallKind = 'choose' | 'engagement' | 'other';

export interface IdRow {
  field: string;
  cookie: IdCookieName;
  sent: string | null;
  /** The cookie's value on the page then; null when it wasn't there. */
  onPage: string | null;
  known: boolean;
  status: CheckStatus;
  text: string;
}

export interface CookieRow {
  cookie: ReturnedCookie;
  status: CheckStatus;
  text: string;
}

export interface EngagementRow {
  item: EngagementItem;
  status: CheckStatus;
  /** The campaign it reports on, when its ID came from a Choose answer. */
  campaign: string | null;
  text: string;
}

export interface ApiCall {
  /** Chrome's request ID. */
  id: string;
  kind: CallKind;
  entry: DyRequestEntry;
  t: number;
  /** When Chrome saw the answer end, or null. */
  tEnd: number | null;
  status: number | null;
  error: string | null;
  /** The page load it belongs to (an index into the report's loads), or -1. */
  load: number;
  /** Milliseconds from that load's start. */
  at: number | null;
  /** Whether the request body could be read (it can be cut when very large). */
  readable: boolean;
  ids: ApiIds;
  idRows: IdRow[];
  request: ChooseRequest | null;
  items: EngagementItem[];
  engagementRows: EngagementRow[];
  answer: ChooseAnswer | null;
  /** The answer's text, as kept: for showing it, and for finding IDs in an answer cut short. */
  answerText: string | null;
  answerCut: boolean;
  answerBytes: number | null;
  cookieRows: CookieRow[];
}

const isApiEntry = (e: LogEntry): e is DyRequestEntry => e.k === 'dy' && e.method !== 'OPTIONS' && API_KINDS.has(e.kind);

const kindOf = (e: DyRequestEntry): CallKind => (e.kind === 'choose' ? 'choose' : e.kind === 'engagement-api' ? 'engagement' : 'other');

function pathKey(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname.replace(/\/$/, '');
  } catch {
    return url.split(/[?#]/)[0];
  }
}

const isAnswerNote = (e: LogEntry): e is NoteEntry => e.k === 'note' && (e.kind === 'fetch-response' || e.kind === 'xhr-response');

/**
 * Pair each API request Chrome logged with the answer the page watcher saw. First by the request
 * body's fingerprint (from 0.3.0), then the earliest answer to the same address after the request
 * went out: a page's clock could run seconds apart in older logs, so the window is wide.
 */
export function pairAnswers(requests: DyRequestEntry[], log: LogEntry[]): Map<DyRequestEntry, NoteEntry> {
  const notes = log.filter(isAnswerNote).filter((n) => typeof dataOf(n.data).url === 'string');
  const used = new Set<NoteEntry>();
  const out = new Map<DyRequestEntry, NoteEntry>();
  const sameCall = (r: DyRequestEntry, n: NoteEntry) => {
    const d = dataOf(n.data);
    return pathKey(String(d.url)) === pathKey(r.url) && String(d.method ?? r.method).toUpperCase() === r.method.toUpperCase();
  };
  const end = (r: DyRequestEntry) => r.tEnd ?? r.t;
  for (const r of requests) {
    if (!r.bodyHash) continue;
    const found = notes
      .filter((n) => !used.has(n) && dataOf(n.data).reqHash === r.bodyHash && sameCall(r, n))
      .sort((a, b) => Math.abs(a.t - end(r)) - Math.abs(b.t - end(r)))[0];
    if (found) {
      used.add(found);
      out.set(r, found);
    }
  }
  for (const r of [...requests].sort((a, b) => a.t - b.t)) {
    if (out.has(r)) continue;
    const found = notes
      .filter((n) => {
        if (used.has(n) || !sameCall(r, n)) return false;
        const h = dataOf(n.data).reqHash;
        if (r.bodyHash && typeof h === 'string' && h !== r.bodyHash) return false;
        return n.t >= r.t - 10_000 && n.t <= r.t + 60_000;
      })
      .sort((a, b) => a.t - b.t)[0];
    if (found) {
      used.add(found);
      out.set(r, found);
    }
  }
  return out;
}

function answerOf(note: NoteEntry | undefined): { answer: ChooseAnswer | null; text: string | null; cut: boolean; bytes: number | null } {
  if (!note) return { answer: null, text: null, cut: false, bytes: null };
  const d = dataOf(note.data);
  const text = typeof d.body === 'string' ? d.body : null;
  const cut = d.cut === true || (text?.endsWith('… (cut)') ?? false);
  let answer: ChooseAnswer | null = d.api ? (d.api as ChooseAnswer) : null;
  if (!answer && text && !cut) {
    try {
      answer = chooseAnswer(JSON.parse(text));
    } catch {
      answer = null;
    }
  }
  const bytes = typeof d.bytes === 'number' ? d.bytes : text?.length ?? null;
  return { answer, text, cut, bytes };
}

function idRow(field: string, cookie: IdCookieName, sent: string | null, at: CookieAt): IdRow {
  const base = { field, cookie, sent, onPage: at.value, known: at.known };
  if (sent) {
    if (!at.known) return { ...base, status: 'unknown', text: `The log has no ${cookie} value from then to compare` };
    if (at.value === null) return { ...base, status: 'unknown', text: `No ${cookie} cookie on the page yet` };
    return at.value === sent
      ? { ...base, status: 'ok', text: `Same as ${cookie}` }
      : { ...base, status: 'differs', text: `Differs from ${cookie} (${idTail(at.value)})` };
  }
  if (!at.known) return { ...base, status: 'unknown', text: `Not sent. The log has no ${cookie} value from then` };
  return at.value === null
    ? { ...base, status: 'ok', text: `Not sent, and no ${cookie} on the page yet: fine on a first visit` }
    : { ...base, status: 'differs', text: `Not sent, though ${cookie} was on the page` };
}

/** Minutes, rounded, for "18 min". */
const minutes = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} min`;

/**
 * Why a call sent a session other than the page's _dyjsession, when the log shows it: the value is
 * a session that had already expired (DY's script ends one after 30 minutes without activity), and
 * which other cookies on the page still held it (a site keeping its own copy reads that stale copy).
 */
function staleSessionRow(row: IdRow, log: LogEntry[], t: number): IdRow {
  if (row.cookie !== '_dyjsession' || row.status !== 'differs' || !row.sent) return row;
  const sent = row.sent;
  const ended = log.filter((e): e is CookieChangeEntry => e.k === 'cookie-change' && e.t <= t && e.removed && e.cookie.name === '_dyjsession' && e.cookie.value === sent && /expired/.test(e.cause) && e.cause !== 'expired_overwrite').at(-1);
  // Other cookies whose value at t was the session sent.
  const held = new Map<string, string | null>();
  const unread = blindCookieReads(log);
  for (const e of [...log].sort((a, b) => a.t - b.t)) {
    if (e.t > t) break;
    if (e.k === 'cookies' && !unread.has(e.t)) {
      for (const name of [...held.keys()]) if (!e.cookies.some((c) => c.name === name)) held.set(name, null);
      for (const c of e.cookies) if (!TRACKED.includes(c.name)) held.set(c.name, c.value);
    } else if (e.k === 'cookie-change' && !TRACKED.includes(e.cookie.name)) {
      held.set(e.cookie.name, e.removed ? null : e.cookie.value);
    }
  }
  const copies = [...held].filter(([, v]) => v === sent).map(([name]) => name);
  const parts: string[] = [];
  const endedAt = ended ? (ended.cookie.expirationDate ? Math.min(ended.t, ended.cookie.expirationDate * 1000) : ended.t) : 0;
  if (ended) parts.push(`${idTail(sent)} is the session that expired ${minutes(t - endedAt)} before, after 30 minutes without activity, and DY’s script had started ${idTail(row.onPage ?? '')}`);
  if (copies.length) parts.push(`the site’s own cookie ${list(copies)} still held ${idTail(sent)}`);
  if (!parts.length) return row;
  return { ...row, text: `${row.text}: ${parts.join('; ')}` };
}

/**
 * An ID row on a HAR. Its cookies show only when a request carries them, so the value the page had
 * at the last request may have changed before the call (a script changes cookies unseen). A
 * differing ID counts only when the next page request still carried the earlier value.
 */
function harIdRow(row: IdRow, timeline: CookieTimeline, t: number): IdRow {
  if (timeline.blind) {
    return { ...row, status: 'unknown', text: row.sent ? `This HAR was saved without cookies, so there is no ${row.cookie} to compare` : `Not sent. This HAR was saved without cookies, so whether the page had ${row.cookie} isn’t known` };
  }
  if (row.status === 'differs' && row.sent && row.onPage !== null) {
    const next = timeline.nextSent(row.cookie, t);
    const changed = timeline.after(row.cookie, t).some((f) => next === null || f.t <= next);
    if (next === null || changed) {
      return { ...row, status: 'unknown', text: `The last request before it carried ${row.cookie} ${idTail(row.onPage)}. A HAR shows cookies only when a request carries them, so the page may have changed it before this call` };
    }
    return { ...row, text: `${row.text}, and the next page request still carried that value` };
  }
  if (row.status === 'unknown' && row.sent && row.known && row.onPage === null) {
    return { ...row, text: `No request before this call carried ${row.cookie}, so the HAR doesn’t show it on the page yet` };
  }
  return row;
}

// ---- The setup each page load used ---------------------------------------------------------------

/** none: no DY script and no API call. script: the script only. api-only: Choose with no DY script. */
export type LoadSetup = 'none' | 'script' | 'api-first' | 'script-first' | 'api-only';

export interface ApiLoad {
  index: number;
  group: PageGroup;
  url: string;
  t: number;
  /** The watcher saw this load start: a load Chrome replaced before the page arrived isn't one. */
  full: boolean;
  calls: ApiCall[];
  setup: LoadSetup;
  /** When DY's script ran (api_static.js, else api_dynamic.js), in ms from the load's start. */
  scriptAt: number | null;
  scriptFile: string | null;
  firstChooseAt: number | null;
  /** Content a Choose on the customer's server picked, first seen on this load. */
  server: ServerChoice[];
  /** Clicks on content that holds a Choose decision's IDs. */
  clicks: DyClick[];
  /** Checks that belong to this load (API first, first call alone, NO_DECISION). */
  checks: Check[];
}

/** One page of a load, as the API calls page shows it: a single-page site's load holds several. */
export interface ApiPageView extends ApiLoad {
  moved: boolean;
  first: boolean;
}

/** A load split into the pages the visitor saw in it; the load's checks sit on its first page. */
export function apiPages(load: ApiLoad): ApiPageView[] {
  const pages = pagesOf(load.group);
  return pages.map((p, i) => {
    const mine = <T extends { t: number }>(xs: T[]): T[] => xs.filter((x) => pageIndexAt(pages, x.t) === i);
    return {
      ...load,
      url: i === 0 ? load.url : p.url,
      t: i === 0 ? load.t : p.t,
      calls: mine(load.calls),
      server: mine(load.server),
      clicks: mine(load.clicks),
      checks: i === 0 ? load.checks : [],
      moved: p.moved,
      first: i === 0,
    };
  });
}

/** When DY's script ran on a load: its load event, else when its request or tag was seen. */
function scriptRun(group: PageGroup): { at: number | null; file: string | null } {
  const { rel } = clockOf(group);
  for (const file of ['api_static.js', 'api_dynamic.js'] as const) {
    const ran = notesOf(group.entries, 'script-load').find((n) => scriptFileOf(String(dataOf(n.data).src ?? '')) === file);
    if (ran) return { at: rel(ran.t), file };
  }
  for (const file of ['api_static.js', 'api_dynamic.js'] as const) {
    const req = group.entries.find((e) => e.k === 'dy' && e.method !== 'OPTIONS' && scriptFileOf(e.url) === file);
    const tag = notesOf(group.entries, 'script-tag').find((n) => scriptFileOf(String(dataOf(n.data).src ?? '')) === file);
    const t = Math.min(req ? req.t : Infinity, tag ? tag.t : Infinity);
    if (Number.isFinite(t)) return { at: rel(t), file };
  }
  return { at: null, file: null };
}

export const SETUP_LABEL: Record<LoadSetup, string> = {
  none: 'no DY script or API call',
  script: 'script only',
  'api-first': 'script + API · Choose first',
  'script-first': 'script + API · script first',
  'api-only': 'API only',
};

/** The kind of implementation, in the words a TAM uses, for Home (0.7.25). */
export interface ImplType {
  /** null until a page load has run DY's script or called the Experience API. */
  name: 'Client-side' | 'Hybrid' | 'Pure API' | null;
  /** What tells it apart within its kind, such as "API first". */
  detail: string | null;
}

export interface SetupFound {
  /** For the capsule: "script + API · Choose first". */
  label: string;
  type: ImplType;
  /** What it rests on, in a sentence. */
  detail: string;
  /** The loads with Choose that went each way. */
  counts: Record<LoadSetup, number>;
}

/** "IDs of 2 decisions (12 products)": content a Choose on the server picked, in a few words. */
function serverText(server: ServerChoice[]): string {
  const slots = server.reduce((n, c) => n + c.slots.length, 0);
  return `IDs of ${plural(server.length, 'Choose decision')}${slots ? ` (${plural(slots, 'product')})` : ''}`;
}

function setupFound(loads: ApiLoad[], engagementOnly: boolean, server: ServerChoice[]): SetupFound {
  const counts: Record<LoadSetup, number> = { none: 0, script: 0, 'api-first': 0, 'script-first': 0, 'api-only': 0 };
  for (const l of loads) if (l.full) counts[l.setup]++;
  const hybrid = counts['api-first'] + counts['script-first'];
  const withChoose = hybrid + counts['api-only'];
  const scripted = counts.script + hybrid;
  const onServer = server.length
    ? ` The page held ${serverText(server)} that no Choose in the browser returned, so the customer’s server called Choose${withChoose ? ' too' : ''}.`
    : '';
  if (!withChoose) {
    if (!scripted && !server.length) return { label: 'nothing seen yet', type: { name: null, detail: null }, detail: 'No page load in this tab has run DY’s script or called the Experience API yet.', counts };
    if (server.length) {
      return {
        label: scripted ? 'script + API · Choose on the server' : 'API · Choose on the server',
        type: { name: scripted ? 'Hybrid' : 'Pure API', detail: 'Choose on the server' },
        detail: `${scripted ? `DY’s script ran on ${plural(scripted, 'page load')}, and no` : 'No'} page called Choose from the browser.${onServer}${engagementOnly ? ' Engagement calls go out from the browser.' : ''}`,
        counts,
      };
    }
    return {
      label: engagementOnly ? 'script + API · Choose not in the browser' : 'script only',
      type: engagementOnly ? { name: 'Hybrid', detail: 'Engagement only' } : { name: 'Client-side', detail: 'No API calls seen' },
      detail: engagementOnly
        ? 'Engagement calls go out from the browser, but no Choose call does: Choose may run on the customer’s server.'
        : `DY’s script ran on ${plural(scripted, 'page load')} and no page called the Experience API from the browser. Choose could still run on the customer’s server: see the signs below.`,
      counts,
    };
  }
  if (!scripted) return { label: 'API only', type: { name: 'Pure API', detail: server.length ? 'Browser and server' : 'Calls from the browser' }, detail: `Choose went out on ${plural(withChoose, 'page load')}, and DY’s script didn’t run on any.${onServer}`, counts };
  const label =
    counts['api-first'] && !counts['script-first'] ? 'script + API · Choose first'
    : counts['script-first'] && !counts['api-first'] ? 'script + API · script first'
    : hybrid ? 'script + API · both orders'
    : 'script + API';
  const first = counts['api-first'];
  const after = counts['script-first'];
  const order =
    first && after ? `The first Choose went out before DY’s script ran on ${plural(first, 'page load')}, and after it on ${after}.`
    : first ? `On ${every(first)} with Choose, the first Choose went out before DY’s script ran.`
    : after ? `On ${every(after)} with Choose, the first Choose went out after DY’s script ran.`
    : `Choose went out on ${plural(counts['api-only'], 'page load')} without DY’s script.`;
  const without = counts.script ? ` ${plural(counts.script, 'other page load')} ran the script with no Choose.` : '';
  const how = first && after ? 'Both orders' : first ? 'API first' : after ? 'Script first' : 'On separate pages';
  return { label: server.length ? `${label} · server too` : label, type: { name: 'Hybrid', detail: how }, detail: `${order}${without}${onServer}`, counts };
}

// ---- Content a Choose on the customer's server picked ---------------------------------------------

/** A DY decision or slot ID the page held: in its HTML or scripts, or in one of the site's own answers. */
export interface PageId extends DyId {
  /** Where: the element's place for the page, the answer's address for the site's answers. */
  where: string;
  source: 'page' | 'response';
  t: number;
  load: number;
}

/** One decision a Choose on the customer's server made, with the products the page held from it. */
export interface ServerChoice {
  decision: string;
  /** The variation IDs, read from the decision's ID. */
  variations: number[];
  slots: Array<{ hash: string; sku: string | null }>;
  /** Where the page held its IDs, up to three places. */
  where: string[];
  /** The site's own answers that carried them, by address without the query. */
  answers: string[];
  t: number;
  load: number;
  at: number | null;
}

/** A click on content that holds a decision's IDs, and the Engagement call that reported it, if one did. */
export interface DyClick {
  t: number;
  load: number;
  at: number | null;
  text: string;
  where: string;
  hashes: string[];
  decisions: string[];
  /** How many IDs the clicked content held: 1 for one product or banner. */
  count: number;
  /** The SKU of the product the click opened, when that is how it was placed: the click landed on
   * nothing holding IDs, but a slot Choose picked for that page named the product it opened. */
  opened: string | null;
  /** A Choose on the customer's server picked it. */
  server: boolean;
  /** The one slot clicked, when the content held one: its place among its decision's slots, its SKU,
   * and its whole ID when the page held it on the element (from 0.7.34), for DY's API logs. */
  slot: { id: string | null; sku: string | null; n: number | null; variations: number[] } | null;
  /** What the element is called (aria-label or title), when that says more than its text. */
  label: string | null;
  reported: { call: ApiCall; type: string } | null;
  /** Engagement calls went out after it, but named other content. */
  other: number;
}

/** Engagements of these types report a click. */
const CLICK_TYPES = new Set(['CLICK', 'SLOT_CLICK']);
/** How long after a click its Engagement call may leave. */
export const CLICK_WINDOW_MS = 10_000;
/** A click opened a page when its route change or page request started this soon after it. */
const NAV_MS = 2000;
/** ...and that page set a product context this soon after the click. */
const OPEN_MS = 5000;

function pageIdsOf(log: LogEntry[], loadOf: Map<LogEntry, number>): PageId[] {
  const out: PageId[] = [];
  const seen = new Set<string>();
  for (const n of log) {
    if (n.k !== 'note' || n.kind !== 'dy-ids') continue;
    const d = dataOf(n.data);
    const source = d.source === 'response' ? 'response' : 'page';
    for (const raw of Array.isArray(d.items) ? d.items : []) {
      const x = dataOf(raw);
      if ((x.kind !== 'decision' && x.kind !== 'slot') || typeof x.hash !== 'string' || typeof x.decision !== 'string' || seen.has(x.hash)) continue;
      // Builds before 0.3.3 also kept text that only looked like an ID, naming no variation IDs.
      const variations = Array.isArray(x.variations) ? x.variations.filter((v): v is number => typeof v === 'number' && v > 0) : [];
      if (!variations.length) continue;
      seen.add(x.hash);
      out.push({
        kind: x.kind,
        hash: x.hash,
        decision: x.decision,
        variations,
        sku: typeof x.sku === 'string' ? x.sku : null,
        where: String((source === 'response' ? d.url : x.where) ?? ''),
        source,
        t: n.t,
        load: loadOf.get(n) ?? -1,
      });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

/** The decisions and slots the browser's own Choose calls returned, as fingerprints. */
function returnedIds(chooses: ApiCall[]): { decisions: Set<string>; slots: Set<string> } {
  const decisions = new Set<string>();
  const slots = new Set<string>();
  for (const c of chooses) {
    for (const choice of c.answer?.choices ?? []) {
      if (choice.decisionId) decisions.add(decisionHash(choice.decisionId));
      for (const v of choice.variations) for (const x of v.slots) if (x.slot) slots.add(x.slot);
    }
    // An answer an older build cut short: read the IDs in what it kept.
    if (!c.answer && c.answerText) {
      for (const x of findDyIds(c.answerText, 5000)) {
        if (x.kind === 'slot') slots.add(x.hash);
        decisions.add(x.decision);
      }
    }
  }
  return { decisions, slots };
}

/** Page IDs no Choose in the browser returned, one entry per decision. */
function serverChoices(ids: PageId[], returned: { decisions: Set<string>; slots: Set<string> }, groups: PageGroup[]): ServerChoice[] {
  const byDecision = new Map<string, ServerChoice>();
  for (const id of ids) {
    if (returned.decisions.has(id.decision) || returned.slots.has(id.hash)) continue;
    let c = byDecision.get(id.decision);
    if (!c) {
      const group = id.load >= 0 ? groups[id.load] : null;
      c = { decision: id.decision, variations: [], slots: [], where: [], answers: [], t: id.t, load: id.load, at: group?.page ? clockOf(group).rel(id.t) : null };
      byDecision.set(id.decision, c);
    }
    for (const v of id.variations) if (!c.variations.includes(v)) c.variations.push(v);
    if (id.kind === 'slot') c.slots.push({ hash: id.hash, sku: id.sku });
    const list = id.source === 'response' ? c.answers : c.where;
    if (id.where && !list.includes(id.where) && list.length < 3) list.push(id.where);
  }
  return [...byDecision.values()];
}

/** The engagement that reported a click: a CLICK or SLOT_CLICK naming the clicked content, soon after it. */
/** Click text without the invisible characters some sites put in image links. */
function clickText(d: Record<string, unknown>): string {
  const text = String(d.text ?? '').replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim().slice(0, 60);
  // Builds before 0.6.7 read a tile's text with its <style> or <script> inside: drop code.
  return looksLikeCode(text) ? '' : text;
}

/** Text that starts as CSS or script, such as a tile's inline style read as its label. */
export function looksLikeCode(text: string): boolean {
  return /^(\/\*|\/\/|<!--|@media|@font-face|@keyframes|[.#]?[\w-]+\s*\{|(var|let|const|function|window\.|document\.)\b)/.test(text.trim());
}

/**
 * The product a click opened: a route change or page request started right after it, and the page
 * then set a PRODUCT context. Sites that keep Choose's IDs in their data, not on the tiles, can
 * still be placed this way, by the SKU the slot named.
 */
function openedBy(n: NoteEntry, load: number, groups: PageGroup[]): string | null {
  const group = groups[load];
  if (!group) return null;
  const from = pathOnly(n.url);
  const moved = group.entries.some((e) => e.k === 'note' && e.kind === 'url-change' && e.t >= n.t && e.t <= n.t + NAV_MS && pathOnly(String(dataOf(e.data).url ?? e.url)) !== from);
  const next = groups.slice(load + 1).find((g) => g.page);
  const loaded = !!next?.page && next.page.t >= n.t && next.page.t <= n.t + NAV_MS;
  if (!moved && !loaded) return null;
  const later = [...ctxMoments(group).filter((m) => m.t > n.t), ...(loaded ? ctxMoments(next!) : [])].filter((m) => m.t <= n.t + OPEN_MS);
  const product = later.find((m) => m.ctx.type === 'PRODUCT');
  return product ? (ctxData(product.ctx)[0] ?? null) : null;
}

/** When the route a click happened on began: its load, or the last route change before it. */
function routeStart(n: NoteEntry, group: PageGroup): number {
  let start = group.page?.t ?? group.entries[0]?.t ?? n.t;
  let path = group.page ? pathOnly(group.page.url) : null;
  for (const e of group.entries) {
    if (e.t > n.t) break;
    if (e.k !== 'note' || e.kind !== 'url-change') continue;
    const to = pathOnly(String(dataOf(e.data).url ?? e.url));
    if (path !== null && to !== path) start = e.t;
    path = to;
  }
  return start;
}

/** The one slot a click landed on: from the IDs the page held, else from a Choose answer before it. */
function slotOf(hashes: string[], dy: Record<string, unknown>, pageIds: PageId[], calls: ApiCall[], t: number): DyClick['slot'] {
  const held = pageIds.filter((x) => x.kind === 'slot' && hashes.includes(x.hash));
  const one = [...new Set(held.map((x) => x.hash))];
  const raw = dataOf(dy.slot).id;
  const id = typeof raw === 'string' && one.length === 1 && hash53(raw) === one[0] ? raw : null;
  if (one.length === 1) {
    const it = held[0];
    // Its place: the order its decision's slots came in (the site's answer, else the page), where it was held.
    const order = [...new Set(pageIds.filter((x) => x.kind === 'slot' && x.decision === it.decision && x.load === it.load).map((x) => x.hash))];
    const i = order.indexOf(it.hash);
    return { id, sku: it.sku, n: i >= 0 ? i + 1 : null, variations: it.variations };
  }
  if (hashes.length !== 1) return null;
  for (const call of [...calls].reverse()) {
    if (call.kind !== 'choose' || call.t > t) continue;
    for (const choice of call.answer?.choices ?? [])
      for (const v of choice.variations) {
        const i = v.slots.findIndex((x) => x.slot === hashes[0]);
        if (i >= 0) return { id, sku: v.slots[i].sku, n: i + 1, variations: v.id && /^\d+$/.test(v.id) ? [Number(v.id)] : [] };
      }
  }
  return null;
}

/** The element's name (aria-label, else title), when its text alone says little. */
function labelOf(d: Record<string, unknown>, text: string): string | null {
  const a = dataOf(d.attrs);
  const name = [a['aria-label'], a.title].find((x): x is string => typeof x === 'string' && x.trim().length > 0)?.replace(/\s+/g, ' ').trim();
  return name && name !== text && name.length > text.length ? name : null;
}

function clicksOf(log: LogEntry[], loadOf: Map<LogEntry, number>, groups: PageGroup[], calls: ApiCall[], server: ServerChoice[], pageIds: PageId[]): DyClick[] {
  const onServer = new Set(server.map((c) => c.decision));
  // Only IDs read as DY's count: a click credited to anything else wasn't on content Choose picked.
  const known = new Set(pageIds.flatMap((x) => [x.hash, x.decision]));
  const skuOf = new Map(pageIds.filter((x) => x.kind === 'slot' && x.sku).map((x) => [x.hash, x.sku!]));
  const out: DyClick[] = [];
  for (const n of log) {
    if (n.k !== 'note' || n.kind !== 'user-click') continue;
    const d = dataOf(n.data);
    const dy = dataOf(d.dy);
    let hashes = Array.isArray(dy.hashes) ? dy.hashes.map(String).filter((h) => known.has(h)) : [];
    let decisions = Array.isArray(dy.decisions) ? dy.decisions.map(String).filter((h) => known.has(h)) : [];
    const load = loadOf.get(n) ?? -1;
    const group = load >= 0 ? groups[load] : null;
    let opened: string | null = null;
    let where = String(dy.where ?? d.selector ?? '');
    if (!hashes.length && !decisions.length && group) {
      // Nothing on the element: place it by the product it opened, against the slots this route got.
      const sku = openedBy(n, load, groups);
      const since = routeStart(n, group);
      const slots = sku ? pageIds.filter((x) => x.kind === 'slot' && x.sku === sku && x.load === load && x.t <= n.t && x.t >= since) : [];
      if (!slots.length) continue;
      opened = sku;
      hashes = slots.map((x) => x.hash);
      decisions = [...new Set(slots.map((x) => x.decision))];
      where = list([...new Set(slots.map((x) => (x.source === 'response' ? `answer ${pathOnly(x.where)}` : x.where)))].slice(0, 2));
    }
    if (!hashes.length && !decisions.length) continue;
    const after = calls.filter((c) => c.kind === 'engagement' && c.t >= n.t - 200 && c.t <= n.t + CLICK_WINDOW_MS);
    let reported: DyClick['reported'] = null;
    let other = 0;
    for (const call of after) {
      const hit = call.items.find((item) => {
        if (!CLICK_TYPES.has(item.type)) return false;
        if (item.slotId) {
          const h = hash53(item.slotId);
          // Another slot of the same product counts: which tile showing it was clicked can't be told.
          return hashes.includes(h) || (opened !== null && skuOf.get(h) === opened);
        }
        return !!item.decisionId && decisions.includes(decisionHash(item.decisionId));
      });
      if (hit) {
        reported = { call, type: hit.type };
        break;
      }
      if (call.items.some((item) => CLICK_TYPES.has(item.type))) other++;
    }
    const text = clickText(d);
    out.push({
      t: n.t,
      load,
      at: group?.page ? clockOf(group).rel(n.t) : null,
      text,
      slot: slotOf(hashes, dy, pageIds, calls, n.t),
      label: labelOf(d, text),
      where,
      hashes,
      decisions,
      count: opened ? 1 : Number(dy.count ?? hashes.length) || hashes.length,
      opened,
      server: decisions.some((x) => onServer.has(x)),
      reported,
      other,
    });
  }
  return out;
}

// ---- The report --------------------------------------------------------------------------------

export interface Bucket {
  bucket: number;
  /** Which ID it came from. */
  from: string;
  control: boolean;
}

export interface ApiReport {
  loads: ApiLoad[];
  calls: ApiCall[];
  counts: { choose: number; engagement: number; other: number; failed: number; server: number };
  /** Content a Choose on the customer's server picked: decisions whose IDs the page held. */
  server: ServerChoice[];
  /** Clicks on content that holds a Choose decision's IDs, and whether DY heard of them. */
  clicks: DyClick[];
  setup: SetupFound;
  /** Visit-wide checks, in the page's order. */
  checks: Check[];
  /** "Every call identified the same device…", for the line at the foot of the page. */
  device: Check | null;
  bucket: Bucket | null;
}

const failed = (c: ApiCall) => !!c.error || (c.status !== null && (c.status < 200 || c.status >= 300));

/** Where an engagement's ID came from: a Choose answer before it, found by ID or in a cut answer's text. */
interface Served {
  call: ApiCall;
  choice: Choice | null;
  variation: Variation | null;
  slot: number | null;
}

function servedBy(id: string, slot: boolean, chooses: ApiCall[], t: number): Served | null {
  const h = slot ? hash53(id) : null;
  for (const call of [...chooses].reverse()) {
    if (call.t > t) continue;
    for (const choice of call.answer?.choices ?? []) {
      if (!slot && choice.decisionId === id) return { call, choice, variation: null, slot: null };
      if (slot) {
        for (const variation of choice.variations) {
          const i = variation.slots.findIndex((s) => s.slot === h);
          if (i >= 0) return { call, choice, variation, slot: i };
        }
      }
    }
    if (call.answerText?.includes(id)) return { call, choice: null, variation: null, slot: null };
  }
  return null;
}

/** The page's ID for an engagement's decision or slot, when a Choose on the server picked it. */
function fromServer(id: string, slot: boolean, server: ServerChoice[]): { choice: ServerChoice; sku: string | null } | null {
  const h = slot ? hash53(id) : decisionHash(id);
  for (const choice of server) {
    if (slot) {
      const s = choice.slots.find((x) => x.hash === h);
      if (s) return { choice, sku: s.sku };
    } else if (choice.decision === h) return { choice, sku: null };
  }
  return null;
}

function engagementRow(item: EngagementItem, chooses: ApiCall[], t: number, server: ServerChoice[]): EngagementRow {
  const slot = item.type.startsWith('SLOT_');
  const id = slot ? item.slotId : item.decisionId;
  const field = slot ? 'slotId' : 'decisionId';
  if (item.type === 'PN_CLICK') return { item, status: 'na', campaign: null, text: 'A push notification click: no Choose answer to compare with' };
  if (!id) return { item, status: 'differs', campaign: null, text: `No ${field} in this ${item.type}` };
  const picked = fromServer(id, slot, server);
  if (picked) {
    const v = picked.choice.variations.length ? `, variation ${picked.choice.variations.join(', ')}` : '';
    return { item, status: 'ok', campaign: null, text: `${field} matches one the page got from a Choose on the customer’s server${picked.sku ? ` (SKU ${picked.sku})` : ''}${v}` };
  }
  const earlier = chooses.filter((c) => c.t <= t && (c.answer || c.answerText));
  if (!earlier.length) {
    const none = chooses.some((c) => c.t <= t)
      ? 'The Choose answers before it weren’t in the log to compare with'
      : 'No Choose call from the browser before it: the decision may come from Choose on the customer’s server';
    return { item, status: 'unknown', campaign: null, text: none };
  }
  const found = servedBy(id, slot, earlier, t);
  if (!found) return { item, status: 'differs', campaign: null, text: `The ${field} matches none returned by the ${plural(earlier.length, 'Choose call')} before it` };
  const name = found.choice?.name || null;
  const where = found.slot !== null ? `, slot ${found.slot + 1}${found.variation?.slots[found.slot]?.sku ? ` (SKU ${found.variation.slots[found.slot].sku})` : ''}` : '';
  return { item, status: 'ok', campaign: name, text: `${field} matches the Choose response${name ? ` for ${name}` : ''}${where}` };
}

/** The global control group bucket, from the visitor's ID: the cookie, else DY's local copy, else an ID sent. */
function bucketOf(log: LogEntry[], timeline: CookieTimeline, calls: ApiCall[]): Bucket | null {
  const last = log.reduce((m, e) => Math.max(m, e.t), 0);
  const tries: Array<[string, string | null]> = [
    ['_dyid', timeline.at('_dyid', last + 1).value],
    ['_dyid_server', timeline.at('_dyid_server', last + 1).value],
  ];
  for (const n of [...log].reverse()) {
    if (n.k !== 'note' || (n.kind !== 'load' && n.kind !== 'storage')) continue;
    const ids = dataOf(dataOf(dataOf(n.data).storage).ids);
    if (typeof ids._dyid === 'string') {
      tries.push(['_dyid in local storage', ids._dyid]);
      break;
    }
  }
  const sent = [...calls].reverse().find((c) => c.ids.dyid)?.ids.dyid ?? null;
  tries.push(['the dyid sent to Choose', sent]);
  for (const [from, id] of tries) {
    const bucket = id ? controlBucket(id) : null;
    if (bucket !== null) return { bucket, from, control: bucket < CONTROL_BUCKETS };
  }
  return null;
}

export function bucketText(b: Bucket): string {
  return b.control
    ? `The visitor’s ID (${b.from}) falls in bucket ${b.bucket} of 0–99, inside the global control group when it is DY’s usual 5% (buckets 0–4).`
    : `The visitor’s ID (${b.from}) falls in bucket ${b.bucket} of 0–99, outside the global control group when it is DY’s usual 5% (buckets 0–4).`;
}

export function apiReport(log: LogEntry[]): ApiReport {
  const groups = groupByPage(log);
  const timeline = new CookieTimeline(log);
  const requests = log.filter(isApiEntry).sort((a, b) => a.t - b.t);
  const answers = pairAnswers(requests, log);
  const loadOf = new Map<LogEntry, number>();
  groups.forEach((g, i) => g.entries.forEach((e) => loadOf.set(e, i)));

  const calls: ApiCall[] = requests.map((e) => {
    const kind = kindOf(e);
    const value = e.body?.format === 'json' ? e.body.value : null;
    const readable = value !== null;
    const ids = apiIds(value);
    const load = loadOf.get(e) ?? -1;
    const group = load >= 0 ? groups[load] : null;
    const { answer, text, cut, bytes } = kind === 'choose' ? answerOf(answers.get(e)) : { ...answerOf(answers.get(e)), answer: null };
    const idRows = readable
      ? ID_FIELDS.map((f) => {
        const at = timeline.at(f.cookie, e.t);
        const row = idRow(f.field, f.cookie, ids[f.key], at);
        return timeline.har ? harIdRow(row, timeline, e.t) : staleSessionRow(row, log, e.t);
      })
      : ID_FIELDS.map((f) => ({ field: f.field, cookie: f.cookie, sent: null, onPage: null, known: false, status: 'unknown' as const, text: 'The request body was too long to read' }));
    return {
      id: e.id,
      kind,
      entry: e,
      t: e.t,
      tEnd: e.tEnd ?? null,
      status: e.status ?? null,
      error: e.error ?? null,
      load,
      at: group?.page ? clockOf(group).rel(e.t) : null,
      readable,
      ids,
      idRows,
      request: kind === 'choose' && readable ? chooseRequest(value) : null,
      items: kind === 'engagement' && readable ? engagementItems(value) : [],
      engagementRows: [],
      answer,
      answerText: text,
      answerCut: cut,
      answerBytes: bytes,
      cookieRows: [],
    };
  });

  const chooses = calls.filter((c) => c.kind === 'choose');
  const pageIds = pageIdsOf(log, loadOf);
  const server = serverChoices(pageIds, returnedIds(chooses), groups);
  for (const c of calls) if (c.kind === 'engagement') c.engagementRows = c.items.map((item) => engagementRow(item, chooses, c.t, server));
  const clicks = clicksOf(log, loadOf, groups, calls, server, pageIds);

  const bucket = bucketOf(log, timeline, calls);

  const loads: ApiLoad[] = groups.map((group, index) => {
    const mine = calls.filter((c) => c.load === index);
    const script = scriptRun(group);
    const firstChoose = mine.find((c) => c.kind === 'choose') ?? null;
    const firstChooseAt = firstChoose?.at ?? null;
    const setup: LoadSetup =
      firstChoose && script.at === null ? 'api-only'
      : firstChoose ? (firstChooseAt !== null && script.at !== null && firstChooseAt < script.at ? 'api-first' : 'script-first')
      : script.at !== null ? 'script'
      : 'none';
    const load: ApiLoad = {
      index,
      group,
      url: group.page?.url ?? notesOf(group.entries, 'start')[0]?.url ?? '',
      t: group.page?.t ?? group.entries[0]?.t ?? 0,
      full: isKnownLoad(group),
      calls: mine,
      setup,
      scriptAt: script.at,
      scriptFile: script.file,
      firstChooseAt,
      server: server.filter((c) => c.load === index),
      clicks: clicks.filter((c) => c.load === index),
      checks: [],
    };
    // Choose's cookies, before the load's checks read them. Script first, DY's script keeps the
    // session, so only _dyid_server is the site's to set (Oscar, 2026-12-13).
    for (const c of mine) if (c.kind === 'choose') c.cookieRows = (c.answer?.cookies ?? []).map((ck) => cookieRow(ck, c, timeline, setup));
    load.checks = loadChecks(load, timeline, bucket);
    return load;
  });

  const engagementOnly = !chooses.length && calls.some((c) => c.kind === 'engagement');
  const setup = setupFound(loads, engagementOnly, server);
  const device = oneDevice(calls, loads);
  const checks = visitChecks(log, calls, loads, timeline, device, server, clicks);
  return {
    loads,
    calls,
    counts: {
      choose: chooses.length,
      engagement: calls.filter((c) => c.kind === 'engagement').length,
      other: calls.filter((c) => c.kind === 'other').length,
      failed: calls.filter(failed).length,
      server: server.length,
    },
    server,
    clicks,
    setup,
    checks,
    device,
    bucket,
  };
}

// ---- Cookies returned by Choose ----------------------------------------------------------------

export const SESSION_BY_SCRIPT = 'Not the site’s to set: DY’s script ran first and keeps the session';

function cookieRow(ck: ReturnedCookie, call: ApiCall, timeline: CookieTimeline, setup: LoadSetup): CookieRow {
  const back = call.tEnd ?? call.t;
  const life = ck.maxAge;
  const readings = timeline.after(ck.name, back);
  if (ck.name === '_dyjsession' && setup === 'script-first' && !readings.some((f) => f.v === ck.value)) return { cookie: ck, status: 'na', text: SESSION_BY_SCRIPT };
  if (!readings.length) {
    const text = timeline.blind
      ? 'This HAR was saved without cookies'
      : timeline.har
        ? `A HAR shows cookies only when a request carries a new value, and none carried a new ${ck.name} after this answer`
        : 'No reading of the page’s cookies after this answer yet';
    return { cookie: ck, status: 'unknown', text };
  }
  const same = readings.find((f) => f.v === ck.value);
  if (!same) {
    const other = readings[0].v;
    return other === null
      ? { cookie: ck, status: 'differs', text: `Not set: the page had no ${ck.name} after the answer` }
      : { cookie: ck, status: 'differs', text: `Not set: the page kept another ${ck.name} (${idTail(other)})` };
  }
  if (life === null || same.exp === undefined) return { cookie: ck, status: 'ok', text: 'Set on the page' };
  if (same.exp === null) return { cookie: ck, status: 'differs', text: 'Set as a session cookie, without the maxAge Choose returned' };
  const want = back / 1000 + life;
  const slack = life > DAY_S ? DAY_S : 120;
  if (same.exp >= want - slack) return { cookie: ck, status: 'ok', text: 'Set on the page, with its maxAge' };
  const short = want - same.exp;
  const shortText = short >= DAY_S ? `${Math.round(short / DAY_S)} days` : `${Math.round(short / 60)} min`;
  return { cookie: ck, status: 'differs', text: `Same value on the page, but it expires ${shortText} sooner than the maxAge Choose returned: not refreshed` };
}

// ---- Checks for one page load --------------------------------------------------------------------

function loadChecks(load: ApiLoad, timeline: CookieTimeline, bucket: Bucket | null): Check[] {
  const out: Check[] = [];
  const chooses = load.calls.filter((c) => c.kind === 'choose');
  if (!chooses.length) return out;
  const at = (ms: number | null) => (ms === null ? '' : ` at ${formatMs(ms)}`);
  const rel = clockOf(load.group).rel;

  // API first: the IDs the first Choose returned were in place before DY's script ran.
  const first = chooses[0];
  const returned = (name: string) => first.answer?.cookies.find((c) => c.name === name) ?? null;
  const newServer = returned('_dyid_server');
  const isNew = (name: string, ck: ReturnedCookie | null) => !!ck && timeline.at(name, first.t).value !== ck.value;
  if (load.setup === 'api-first' && (isNew('_dyid_server', newServer) || isNew('_dyjsession', returned('_dyjsession')))) {
    const back = first.tEnd ?? first.t;
    // When each was set. A HAR shows a cookie a script set only in the next request that carried
    // it: set by then, not then, so it can't show the cookie came too late.
    const setAt = (name: string): { at: number | null; exact: boolean } => {
      const ck = returned(name);
      if (!ck) return { at: null, exact: true };
      const f = timeline.after(name, back).find((x) => x.v === ck.value && x.src === 'change');
      const write = notesOf(load.group.entries, 'cookie-write').find((n) => {
        const c = parseSetCookie(String(dataOf(n.data).raw ?? ''));
        return c?.name === name && c.value === ck.value && n.t >= first.t;
      });
      const t = Math.min(f ? f.t : Infinity, write ? write.t : Infinity);
      if (!Number.isFinite(t)) return { at: null, exact: !timeline.har };
      return { at: rel(t), exact: !(f?.seen && f.t === t) };
    };
    const serverSet = setAt('_dyid_server');
    const sessionSet = setAt('_dyjsession');
    const serverAt = serverSet.at;
    const sessionAt = sessionSet.at;
    const scriptAt = load.scriptAt;
    const end = load.group.entries.reduce((m, e) => Math.max(m, e.t), load.t);
    const dyidAfter = timeline.at('_dyid', end + 1);
    const kept = newServer && dyidAfter.known && dyidAfter.value !== null ? dyidAfter.value === newServer.value : null;
    const inTime = (x: number | null) => x !== null && scriptAt !== null && x < scriptAt;
    const setWord = (s: { at: number | null; exact: boolean }) =>
      s.at === null ? (timeline.har ? ' wasn’t in a later request' : ' was never seen set') : s.exact ? ` was set${at(s.at)}` : ` was first sent${at(s.at)}`;
    const setText = [
      newServer ? `_dyid_server${setWord(serverSet)}` : null,
      returned('_dyjsession') ? `_dyjsession${setWord(sessionSet)}` : null,
    ].filter(Boolean) as string[];
    const story = `Choose returned new IDs${at(first.tEnd !== null ? rel(first.tEnd) : null)}. ${list(setText)}; ${load.scriptFile ?? 'DY’s script'} ran${at(scriptAt)}.`;
    const late = (newServer && !inTime(serverAt) && serverSet.exact) || (returned('_dyjsession') && !inTime(sessionAt) && sessionSet.exact);
    if (kept === false) {
      out.push(check('api.first-cookies', 'API first: the script kept the IDs Choose returned', 'differs', `${story} The script then made a different _dyid (${idTail(dyidAfter.value!)}), so the visitor is split between the API’s ID and the script’s.`, FIX_API_FIRST));
    } else if (kept === true) {
      out.push(check('api.first-cookies', 'API first: the script kept the IDs Choose returned', 'ok', `${story} The script used the same ID for _dyid.${late ? ' The cookies were set after the script ran, so this may not hold for every visitor.' : ''}`));
    } else {
      out.push(check('api.first-cookies', 'API first: the script kept the IDs Choose returned', late ? 'differs' : 'unknown', late ? `${story} The script ran before the cookies were in place.` : `${story} The log doesn’t show the _dyid the script settled on.`, FIX_API_FIRST));
    }
  }

  const consent = consentCheck(load);
  if (consent) out.push(consent);
  const sameContext = contextCheck(load, chooses);
  if (sameContext) out.push(sameContext);

  // Only the first Choose goes out without IDs: every call without IDs makes a new visitor.
  const bare = chooses.filter((c) => c.readable && !c.ids.dyid && !c.ids.dyidServer && !c.ids.session);
  if (bare.length > 1) {
    const got = bare.map((c) => c.answer?.cookies.find((x) => x.name === '_dyid_server')?.value ?? null);
    const together = bare.some((c, i) => i > 0 && c.t < (bare[i - 1].tEnd ?? Infinity));
    const how = together ? 'together' : 'one after another';
    const distinct = new Set(got.filter((x): x is string => !!x));
    const label = 'Only the first Choose goes out without IDs';
    if (distinct.size > 1) out.push(check('api.first-alone', label, 'differs', `${bare.length} Choose calls on this page went out ${how} without IDs and got ${distinct.size} different _dyid_server values back, so DY counted ${distinct.size} visitors.`, FIX_FIRST_ALONE));
    else if (got.some((x) => x === null)) out.push(check('api.first-alone', label, 'unknown', `${bare.length} Choose calls on this page went out ${how} without IDs. Not every answer is in the log, so whether DY made one visitor or more isn’t known.`));
    else out.push(check('api.first-alone', label, 'ok', `${bare.length} Choose calls on this page went out ${how} without IDs, and DY returned the same IDs to each.`));
  }

  // Every campaign came back NO_DECISION: nothing is personalised. The visitor may be in the global control group.
  const answered = chooses.filter((c) => c.answer);
  const all = answered.flatMap((c) => c.answer!.choices);
  const requested = chooses.flatMap((c) => c.request?.names ?? []);
  if (answered.length && (all.length ? all.every(isNoDecision) : requested.length > 0)) {
    const what = all.length ? `All ${plural(all.length, 'campaign')} Choose returned on this page came back NO_DECISION.` : `Choose returned no campaigns for the ${plural(requested.length, 'selector')} requested.`;
    const label = 'Choose returns decisions';
    // In the control group it isn't a fault, but the next step still applies until that's confirmed.
    if (bucket?.control) out.push({ id: 'api.decisions', label, status: 'unknown', detail: `${what} ${bucketText(bucket)} That would explain it.`, fix: FIX_DECISIONS });
    else out.push(check('api.decisions', label, 'differs', `${what}${bucket ? ` ${bucketText(bucket)}` : ''}`, FIX_DECISIONS));
  }
  return out;
}

/**
 * Each browser API call's user.active_consent_accepted against DY.userActiveConsent on its page
 * (0.7.39, Oscar's rescope). The page resolves consent on every load, so a call sent before the
 * page has settled is judged against the first true or false the page sets after it. DY counts an
 * omitted value as not opted in. A site that never sets DY.userActiveConsent and never sends the
 * field has nothing to compare.
 */
function consentCheck(load: ApiLoad): Check | null {
  const LABEL = 'The API’s consent matches the page’s';
  const calls = load.calls.filter((c) => c.readable && (c.kind === 'choose' || c.kind === 'engagement'));
  if (!calls.length) return null;
  const steps = consentSteps(load.group).filter((x) => x.accepted !== null);
  if (!steps.length && calls.every((c) => c.ids.consent === null)) return null;
  const rel = clockOf(load.group).rel;
  const name = (c: ApiCall) => (c.kind === 'choose' ? 'Choose' : 'Engagement');
  const sentText = (v: boolean | null) => (v === null ? 'no active_consent_accepted' : `active_consent_accepted: ${v}`);
  type Verdict = { c: ApiCall; status: CheckStatus; text: string; late: number | null };
  const verdicts: Verdict[] = calls.map((c) => {
    const sent = c.ids.consent;
    const now = steps.filter((x) => x.t <= c.t).at(-1)?.accepted ?? null;
    const next = steps.find((x) => x.t > c.t) ?? null;
    if (now !== null && (sent ?? false) === now) return { c, status: 'ok', text: '', late: null };
    if (now === null && next && (sent ?? false) === next.accepted) return { c, status: 'ok', text: '', late: Math.round(next.t - c.t) };
    if (now === null && !next) return { c, status: 'unknown', text: `The ${name(c)} at ${formatMs(rel(c.t))} sent ${sentText(sent)}, but the page never set DY.userActiveConsent to true or false on this load.`, late: null };
    const page = now ?? next!.accepted;
    return { c, status: 'differs', text: `The ${name(c)} at ${formatMs(rel(c.t))} sent ${sentText(sent)}, but the page’s DY.userActiveConsent was accepted: ${page}${sent === null ? ', and DY counts a call without it as not opted in' : ''}.`, late: null };
  });
  const bad = verdicts.filter((v) => v.status === 'differs');
  const open = verdicts.filter((v) => v.status === 'unknown');
  const late = verdicts.filter((v) => v.late !== null);
  const lateText = late.length ? ` ${late.length === verdicts.length ? (late.length === 1 ? 'It' : 'All') : late.length} went out before the page set its consent; the page set the same value ${late.length === 1 ? `${late[0].late} ms` : `${Math.min(...late.map((v) => v.late!))} to ${Math.max(...late.map((v) => v.late!))} ms`} later.` : '';
  if (bad.length) return check('api.consent', LABEL, 'differs', `${bad.length > 1 ? `${bad.length} of ${plural(verdicts.length, 'call')}. ` : ''}${bad[0].text}`, FIX_CONSENT);
  if (open.length) return check('api.consent', LABEL, 'unknown', open[0].text);
  return check('api.consent', LABEL, 'ok', `${verdicts.length === 1 ? 'The call sent' : `All ${verdicts.length} calls sent`} the consent the page settled on (accepted: ${steps.at(-1)!.accepted}).${lateText}`);
}

/**
 * Each Choose's context.page against DY.recommendationContext on the page when the call went out
 * (0.7.37, from 11 real calls). A single-page site whose API call keeps the last page's context
 * would show here. A Choose before the page set any context has nothing to compare with.
 */
function contextCheck(load: ApiLoad, chooses: ApiCall[]): Check | null {
  const LABEL = 'Choose sends the page’s own context';
  const moments = ctxMoments(load.group).filter((m) => m.source !== 'dy');
  const sent = chooses.filter((c) => c.readable && c.request?.pageType);
  if (!sent.length) return null;
  const rel = clockOf(load.group).rel;
  const pairs = sent.map((c) => ({ c, page: moments.filter((m) => m.t <= c.t).at(-1)?.ctx ?? null }));
  const compared = pairs.filter((x): x is { c: ApiCall; page: Ctx } => x.page !== null);
  const early = pairs.length - compared.length;
  const earlyText = early ? ` ${early === 1 ? 'One call' : `${early} calls`} went out before the page set any context.` : '';
  if (!compared.length) return check('api.context', LABEL, 'na', `${sent.length === 1 ? 'The Choose call' : `All ${sent.length} Choose calls`} went out before the page set DY.recommendationContext, so there’s nothing to compare with.`);
  const same = (c: ApiCall, page: Ctx) => c.request!.pageType === page.type && JSON.stringify(c.request!.pageData) === JSON.stringify(ctxData(page));
  const off = compared.filter((x) => !same(x.c, x.page));
  const sentText = (c: ApiCall) => ctxText({ type: c.request!.pageType, data: c.request!.pageData } as Ctx);
  if (off.length) {
    const o = off[0];
    return check('api.context', LABEL, 'differs',
      `${off.length > 1 ? `${off.length} of ${compared.length} calls. ` : ''}The Choose at ${formatMs(rel(o.c.t))} sent ${sentText(o.c)}, but the page’s context was ${ctxText(o.page)}.${earlyText}`, FIX_CONTEXT);
  }
  return check('api.context', LABEL, 'ok', `${compared.length === 1 ? 'The Choose call sent' : `All ${compared.length} Choose calls sent`} the context the page had set (${[...new Set(compared.map((x) => ctxText(x.page)))].join('; ')}).${earlyText}`);
}

// ---- Checks across the visit ---------------------------------------------------------------------

function oneDevice(calls: ApiCall[], loads: ApiLoad[]): Check | null {
  const sending = calls.filter((c) => c.ids.dyid || c.ids.dyidServer);
  if (!sending.length) return null;
  const label = 'Every call sends the same device identification';
  const dyids = [...new Set(sending.map((c) => c.ids.dyid).filter((x): x is string => !!x))];
  const servers = [...new Set(sending.map((c) => c.ids.dyidServer).filter((x): x is string => !!x))];
  const crossed = sending.filter((c) => c.ids.dyid && c.ids.dyidServer && c.ids.dyid !== c.ids.dyidServer);
  const sessionSplits = loads.filter((l) => new Set(l.calls.map((c) => c.ids.session).filter(Boolean)).size > 1);
  const problems: string[] = [];
  if (dyids.length > 1) problems.push(`Calls sent ${dyids.length} different dyid values (${dyids.map((v) => idTail(v)).join(', ')}), the last from ${plural(sending.filter((c) => c.ids.dyid === dyids.at(-1)).length, 'call')} on.`);
  if (servers.length > 1) problems.push(`Calls sent ${servers.length} different dyid_server values (${servers.map((v) => idTail(v)).join(', ')}).`);
  if (crossed.length) problems.push(`${plural(crossed.length, 'call')} sent a dyid_server that differs from its dyid.`);
  if (sessionSplits.length) problems.push(`Calls on ${plural(sessionSplits.length, 'page load')} sent more than one session.`);
  const without = calls.length - sending.length;
  if (problems.length) return check('api.one-device', label, 'differs', problems.join(' '), FIX_ONE_DEVICE);
  const sessions = new Set(calls.map((c) => c.ids.session).filter(Boolean)).size;
  return check(
    'api.one-device',
    label,
    'ok',
    `${sending.length === 1 ? 'The call' : `All ${sending.length} calls`} that sent IDs named one device: one dyid and dyid_server${sessions ? `, and ${sessions === 1 ? 'one session' : 'one session per page load'}` : ''}.${without ? ` ${plural(without, 'call')} sent none.` : ''}`,
  );
}

/** A line for the visit check when a call sent a session that had expired. */
function staleNote(differ: ApiCall[]): string {
  const stale = differ.flatMap((c) => c.idRows.filter((r) => r.cookie === '_dyjsession' && r.status === 'differs' && /expired/.test(r.text)));
  if (!stale.length) return '';
  const copy = stale.map((r) => /cookie (\S+(?: and \S+)*) still held/.exec(r.text)?.[1]).find(Boolean);
  return ` ${stale.length === 1 ? 'It' : `${stale.length} of them`} sent a session that had expired after 30 minutes without activity${copy ? `, kept in the site’s own cookie ${copy}` : ''}. Read _dyjsession fresh for each call, after DY’s script has run.`;
}

function visitChecks(log: LogEntry[], calls: ApiCall[], loads: ApiLoad[], timeline: CookieTimeline, device: Check | null, server: ServerChoice[], clicks: DyClick[]): Check[] {
  const out: Check[] = [];
  const chooses = calls.filter((c) => c.kind === 'choose');
  const identified = calls.filter((c) => c.kind !== 'other' && c.readable);

  // IDs are sent whenever the cookies exist.
  if (identified.length) {
    const missing = identified.filter((c) => c.idRows.some((r) => !r.sent && r.status === 'differs'));
    const label = 'Calls send the IDs whenever the cookies exist';
    if (missing.length) {
      const fields = [...new Set(missing.flatMap((c) => c.idRows.filter((r) => !r.sent && r.status === 'differs').map((r) => r.field)))];
      out.push(check('api.ids-sent', label, 'differs', `${missing.length} of ${plural(identified.length, 'call')} went out without ${list(fields)}, though the cookie was on the page. DY makes a new visitor for each call without IDs.`, FIX_IDS_SENT));
    } else {
      const unknown = identified.filter((c) => c.idRows.some((r) => !r.sent && r.status === 'unknown')).length;
      out.push(check('api.ids-sent', label, unknown === identified.length ? 'unknown' : 'ok', unknown ? `${identified.length - unknown} of ${plural(identified.length, 'call')} checked: each sent every ID the page had. For ${unknown} the log has no cookie values from then.` : `Each of the ${plural(identified.length, 'call')} sent every ID the page had.`));
    }

    // IDs sent match the cookies.
    const differ = identified.filter((c) => c.idRows.some((r) => r.sent && r.status === 'differs'));
    const label2 = 'IDs sent match the DY cookies on the page';
    if (differ.length) {
      const fields = [...new Set(differ.flatMap((c) => c.idRows.filter((r) => r.sent && r.status === 'differs').map((r) => `${r.field} (against ${r.cookie})`)))];
      out.push(check('api.ids-match', label2, 'differs', `${differ.length} of ${plural(identified.length, 'call')} sent ${list(fields)} with another value than the page’s cookie, so the API and the script ${differ.every((c) => c.idRows.every((r) => !(r.sent && r.status === 'differs') || r.cookie === '_dyjsession')) ? 'count two sessions for one visitor' : 'see two visitors'}.${staleNote(differ)}`, FIX_IDS_MATCH));
    } else {
      const sent = identified.filter((c) => c.idRows.some((r) => r.sent));
      const compared = sent.filter((c) => c.idRows.some((r) => r.sent && r.status === 'ok'));
      if (sent.length) out.push(check('api.ids-match', label2, compared.length ? 'ok' : 'unknown', compared.length ? `Every ID sent matched the page’s cookie${compared.length < sent.length ? ` (${compared.length} of ${sent.length} calls could be compared)` : ''}.` : 'No call could be compared with the page’s cookies.'));
    }
  }

  if (device) out.push(device);

  // Cookies returned by Choose are set on the page.
  const rows = chooses.flatMap((c) => c.cookieRows).filter((r) => r.status !== 'na');
  if (rows.length) {
    const label = 'Cookies returned by Choose are set on the page';
    const bad = rows.filter((r) => r.status === 'differs');
    const unknown = rows.filter((r) => r.status === 'unknown');
    if (bad.length) out.push(check('api.cookies-set', label, 'differs', `${bad.length} of the ${plural(rows.length, 'cookie')} Choose returned ${bad.length === 1 ? 'was' : 'were'} not set or refreshed: ${list([...new Set(bad.map((r) => r.cookie.name))])}.`, FIX_COOKIES));
    else if (unknown.length === rows.length) out.push(check('api.cookies-set', label, 'unknown', timeline.blind ? 'This HAR was saved without cookies.' : timeline.har ? 'No request after the answers carried a new value of these cookies, and a HAR shows them only then.' : 'No reading of the page’s cookies after the answers yet.'));
    else out.push(check('api.cookies-set', label, 'ok', `Every cookie Choose returned was on the page afterwards, with its maxAge${unknown.length ? ` (${unknown.length} not read yet)` : ''}.`));
  }

  // Engagements name a decision or slot Choose returned.
  const eRows = calls.flatMap((c) => c.engagementRows).filter((r) => r.status !== 'na');
  if (eRows.length) {
    const label = 'Engagements report a decision or slot Choose returned';
    const bad = eRows.filter((r) => r.status === 'differs');
    const unknown = eRows.filter((r) => r.status === 'unknown');
    if (bad.length) out.push(check('api.engagement-ids', label, 'differs', `${bad.length} of ${plural(eRows.length, 'engagement')} named a decision or slot no Choose answer on this visit returned, so DY can’t count them for their campaign.`, FIX_ENGAGEMENT));
    else if (unknown.length === eRows.length) out.push(check('api.engagement-ids', label, 'unknown', unknown[0].text + '.'));
    else out.push(check('api.engagement-ids', label, 'ok', `${eRows.length - unknown.length === 1 ? 'The engagement' : `All ${eRows.length - unknown.length} engagements`} named a decision or slot a Choose answer returned${unknown.length ? `; ${unknown.length} couldn’t be compared` : ''}.`));
  }

  // Every call got a successful answer.
  const bad = calls.filter(failed);
  if (bad.length) {
    const what = bad.map((c) => `${c.kind === 'choose' ? 'Choose' : c.kind === 'engagement' ? 'Engagement' : 'API'} ${c.error ?? c.status}`);
    out.push(check('api.failed', 'Every API call gets a successful answer', 'differs', `${bad.length} of ${plural(calls.length, 'call')} failed: ${list([...new Set(what)])}.`, FIX_FAILED));
  } else if (calls.length) {
    out.push(check('api.failed', 'Every API call gets a successful answer', 'ok', `All ${plural(calls.length, 'call')} answered with success.`));
  }

  // Clicks on content Choose picked reach DY as CLICK or SLOT_CLICK.
  const userClicks = log.filter((e) => e.k === 'note' && e.kind === 'user-click').length;
  if (clicks.length) out.push(clicksCheck(clicks, Math.max(0, userClicks - clicks.length)));
  else if (timeline.har) {
    const har = harClicks(calls, server);
    if (har) out.push(har);
  } else if (server.length) {
    const unplaced = unplacedClicks(log, calls, server);
    if (unplaced) out.push(unplaced);
  }

  // Signs that Choose runs on the customer's server. A server's calls never reach the browser, so
  // seeing none of its marks can't rule it out: only the customer can.
  const signs = serverSigns(log, calls, timeline, server);
  const label = 'Signs that Choose runs on the customer’s server';
  if (signs.length) out.push({ id: 'api.server', label, status: 'unknown', detail: signs.join(' '), fix: FIX_SERVER });
  else if (loads.some((l) => l.full)) {
    const engaged = calls.some((c) => c.engagementRows.length);
    out.push({
      id: 'api.server',
      label,
      status: 'unknown',
      detail: `None seen in the browser: the pages held no DY decision or slot IDs beyond those Choose in the browser returned, and no response from the site set _dyjsession, or _dyid_server on a first visit${engaged ? '. Every engagement named an ID a Choose in the browser returned' : ''}. A server’s calls never reach the browser, and can leave none of these marks, so only the customer can rule them out.`,
      fix: FIX_SERVER,
    });
  }
  return out;
}

const quoted = (c: DyClick) => (c.opened ? `the click that opened ${c.opened}` : c.text ? `“${c.text}”` : 'a click');

/** How clicks placed by the product they opened count, and what the rest of the clicks were. */
function placedText(clicks: DyClick[], others: number): string {
  const byProduct = clicks.filter((c) => c.opened);
  const skus = [...new Set(byProduct.map((c) => c.opened!))];
  const whose = byProduct.some((c) => c.server) ? 'the server’s Choose' : 'Choose';
  const how = !byProduct.length
    ? ''
    : clicks.length === 1
      ? ` It counts by the product it opened: a slot ${whose} picked for that page named ${skus[0]}, though the tile held no IDs.`
      : byProduct.length === 1
        ? ` The click that opened ${skus[0]} counts by that product: a slot ${whose} picked for that page named it, though the tile held no IDs.`
        : ` The clicks that opened ${list(skus)} count by those products: slots ${whose} picked for those pages named them, though the tiles held no IDs.`;
  const rest = !others
    ? ''
    : others === 1
      ? ' Your other click didn’t open a product Choose picked or land on an element holding its IDs.'
      : ` None of your other ${others} clicks opened a product Choose picked or landed on an element holding its IDs.`;
  return how + rest;
}

function clicksCheck(clicks: DyClick[], others: number): Check {
  const label = 'Clicks on content Choose picked are reported';
  const missed = clicks.filter((c) => !c.reported);
  const placed = placedText(clicks, others);
  if (!missed.length) {
    const types = [...new Set(clicks.map((c) => c.reported!.type))];
    return check('api.clicks', label, 'ok', `${clicks.length === 1 ? 'Your click' : `All ${clicks.length} clicks`} on content Choose picked ${clicks.length === 1 ? 'was' : 'were'} followed by ${list(types)} naming it, from the browser.${placed}`);
  }
  const which =
    clicks.length === 1 ? 'your click'
    : missed.length === clicks.length ? `any of the ${clicks.length} clicks`
    : `${missed.length} of the ${clicks.length} clicks`;
  const named = missed.slice(0, 3).map((c) => (c.opened ? quoted(c) : `${quoted(c)} in ${c.where}`));
  const others2 = missed.filter((c) => c.other).length;
  const otherText = others2 ? ` Engagement calls did go out after ${others2 === 1 && missed.length === 1 ? 'it' : `${others2} of them`}, naming other content.` : '';
  // The same product can show outside DY's content too, so a click placed by it may not have been on DY's tile.
  const maybe = missed.some((c) => c.opened) ? ' The same product can also show outside DY’s content, so check which tile was clicked.' : '';
  const why = missed.some((c) => c.server)
    ? ' A Choose on the customer’s server picked that content, so the server may report its clicks: DY counts a click only once CLICK or SLOT_CLICK reaches it, so ask whether it does.'
    : ' DY counts a click only once CLICK or SLOT_CLICK reaches it.';
  return {
    id: 'api.clicks',
    label,
    status: 'unknown',
    detail: `No CLICK or SLOT_CLICK naming it left the browser after ${which} on content Choose picked (${list(named)}${missed.length > 3 ? ' and more' : ''}).${otherText}${placed}${maybe}${why}`,
    fix: FIX_CLICKS,
  };
}

/** On a HAR: no clicks are known, only the CLICK and SLOT_CLICK engagements that left the browser. */
function harClicks(calls: ApiCall[], server: ServerChoice[]): Check | null {
  const picked = calls.some((c) => c.kind === 'choose' && (c.answer?.choices.length ?? 0) > 0) || server.length > 0;
  if (!picked) return null;
  const reported = calls.filter((c) => c.kind === 'engagement' && c.items.some((item) => CLICK_TYPES.has(item.type))).length;
  return {
    id: 'api.clicks',
    label: 'Clicks on content Choose picked are reported',
    status: 'unknown',
    detail: `${HAR_ONLY} So which clicks landed on content Choose picked isn’t known. ${reported ? `${plural(reported, 'Engagement call')} with CLICK or SLOT_CLICK left the browser: open them to see what they name.` : 'No CLICK or SLOT_CLICK left the browser in this HAR.'}`,
    fix: FIX_CLICKS,
  };
}

/** Where the pages held the IDs of what a server's Choose picked: elements, and the site's own answers. */
function heldIn(server: ServerChoice[]): string {
  const places = [...new Set(server.flatMap((c) => c.where))];
  const answers = [...new Set(server.flatMap((c) => c.answers))];
  return list([
    places.length ? `in ${list(places.slice(0, 3))}${places.length > 3 ? ' and more' : ''}` : null,
    answers.length ? `in the site’s own ${answers.length === 1 ? 'answer' : 'answers'} from ${list(answers.slice(0, 2).map(pathOnly))}${answers.length > 2 ? ' and more' : ''}` : null,
  ].filter((x): x is string => !!x));
}

/**
 * Clicks on pages where a server's Choose picked content, when none landed on an element holding
 * its IDs: the site keeps them elsewhere (its data, its answers), so which click was on that
 * content can't be told. Whether any click reached DY from the browser still can.
 */
function unplacedClicks(log: LogEntry[], calls: ApiCall[], server: ServerChoice[]): Check | null {
  const userClicks = log.filter((e) => e.k === 'note' && e.kind === 'user-click');
  if (!userClicks.length || !server.length) return null;
  const reported = calls.filter((c) => c.kind === 'engagement' && c.items.some((item) => CLICK_TYPES.has(item.type)));
  const sent = reported.length
    ? `${plural(reported.length, 'Engagement call')} with CLICK or SLOT_CLICK left the browser on this visit: open them to see what they name.`
    : 'No CLICK or SLOT_CLICK left the browser on this visit, so if those clicks reach DY, the customer’s server reports them: ask whether it does.';
  return {
    id: 'api.clicks',
    label: 'Clicks on content Choose picked are reported',
    status: 'unknown',
    detail: `${userClicks.length === 1 ? 'Your click didn’t land' : `None of your ${userClicks.length} clicks landed`} on an element holding the IDs of what the server’s Choose picked: the pages kept them ${heldIn(server)}, not on the content shown, so ${userClicks.length === 1 ? 'whether it was' : 'which clicks were'} on that content can’t be told. ${sent}`,
    fix: FIX_CLICKS,
  };
}

/** The marks a server-side Choose leaves behind: the catalogue's, and the IDs of what it picked. */
function serverSigns(log: LogEntry[], calls: ApiCall[], timeline: CookieTimeline, server: ServerChoice[]): string[] {
  const out: string[] = [];
  if (server.length) out.push(`The page held ${serverText(server)} that no Choose in the browser returned, ${heldIn(server)}: a Choose on the customer’s server picked them.`);
  const pages = log.filter((e): e is Extract<LogEntry, { k: 'page' }> => e.k === 'page' && !e.speculative);
  const sets = log.filter((e): e is Extract<LogEntry, { k: 'site-set-cookie' }> => e.k === 'site-set-cookie');
  const firstVisit = sets.find((s) => {
    if (s.type !== 'main_frame') return false;
    if (!s.cookies.some((c) => c.name === '_dyid_server' || c.name === '_dyjsession')) return false;
    const page = [...pages].reverse().find((p) => p.t <= s.t);
    return !!page && !(page.sentDyCookies ?? []).length && !timeline.at('_dyid', page.t).value;
  });
  if (firstVisit) out.push(`On a first visit (no DY cookies sent), the page response set ${list(firstVisit.cookies.filter((c) => c.name.startsWith('_dy')).map((c) => c.name))}: only a Choose on the server could have given it those.`);
  const session = sets.find((s) => s.cookies.some((c) => c.name === '_dyjsession'));
  if (session && session !== firstVisit) out.push(`A response from the site’s server set _dyjsession through Set-Cookie (${session.type === 'main_frame' ? 'the page itself' : session.type}).`);
  const stray = calls.flatMap((c) => c.engagementRows).filter((r) => r.status === 'differs' || (r.status === 'unknown' && /server/.test(r.text)));
  // Engagements that name what the page got from the server are part of the sign above.
  if (stray.length) out.push(`${plural(stray.length, 'engagement')} named a decision or slot no Choose in the browser returned.`);
  return out;
}

/** An address without its scheme, host or query: "/api/recs". */
function pathOnly(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split(/[?#]/)[0];
  }
}

/** "Hero banner · Variation B", "8 products", "nothing": what one campaign returned, in a few words. */
/**
 * The campaign's type the way a TAM names it (Oscar's rule): recs when it returned products, else
 * custom code. A NO_DECISION returned nothing, so it has no type to name.
 */
export function campaignKind(c: Pick<Choice, 'type' | 'variations'>): 'recs' | 'custom code' | null {
  if (c.type === 'NO_DECISION') return null;
  return c.variations.some((v) => v.slots.length || v.slotCount || v.payload === 'RECS') || /RECS/.test(c.type) ? 'recs' : 'custom code';
}

export function returnedText(c: Choice): string {
  if (isNoDecision(c)) return 'nothing';
  const v = c.variations[0];
  if (!v) return 'no variation';
  if (v.slotCount) return `${v.slotCount} product${v.slotCount === 1 ? '' : 's'}${v.payload === 'SORT' ? ' sorted' : ''}`;
  const name = v.name ?? (v.id ? `variation ${v.id}` : 'a variation');
  return c.variations.length > 1 ? `${name} and ${c.variations.length - 1} more` : name;
}
