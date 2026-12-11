// The API calls page: Experience API calls made from the browser (Choose and Engagement), the
// setup the site uses, and whether every call identifies the visitor the way that setup needs.
// Rules: the TAM identification write-up (script only, API first, script first, calls on the
// customer's server), the check catalogue's API rows with Oscar's comments, and dy.dev's Choose and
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
import { hash53 } from '../shared/hash.ts';
import { groupByPage, type CookieInfo, type DyRequestEntry, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import { formatMs } from '../shared/text.ts';
import { clockOf, isFullLoad, notesOf, scriptFileOf } from './setup.ts';
import { check, dataOf, type Check, type CheckStatus } from './types.ts';

// The catalogue's next steps.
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

  constructor(log: LogEntry[]) {
    const sorted = [...log].sort((a, b) => a.t - b.t);
    let jar = new Map<string, CookieInfo>();
    const key = (c: CookieInfo) => `${c.name}|${c.domain.replace(/^\./, '')}|${c.path}`;
    const record = (t: number, src: Fact['src'], names: readonly string[]) => {
      for (const name of names) {
        const c = pick(jar, name);
        const fact: Fact = { t, v: c ? c.value : null, exp: c ? (c.session || !c.expirationDate ? null : c.expirationDate) : undefined, src };
        const list = this.facts.get(name);
        if (list) list.push(fact);
        else this.facts.set(name, [fact]);
      }
    };
    for (const e of sorted) {
      if (e.k === 'cookies') {
        jar = new Map(e.cookies.map((c) => [key(c), c]));
        record(e.t, 'snapshot', TRACKED);
      } else if (e.k === 'cookie-change') {
        if (e.removed) jar.delete(key(e.cookie));
        else jar.set(key(e.cookie), e.cookie);
        if (TRACKED.includes(e.cookie.name)) record(e.t, 'change', [e.cookie.name]);
      } else if (e.k === 'page') {
        this.pages.push({ t: e.t, sent: e.sentDyCookies ?? [] });
      }
    }
  }

  /** The cookie as a request sent at t would have found it. */
  at(name: string, t: number): CookieAt {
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
  /** Checks that belong to this load (API first, first call alone, NO_DECISION). */
  checks: Check[];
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

export interface SetupFound {
  /** For the capsule: "script + API · Choose first". */
  label: string;
  /** What it rests on, in a sentence. */
  detail: string;
  /** The loads with Choose that went each way. */
  counts: Record<LoadSetup, number>;
}

function setupFound(loads: ApiLoad[], engagementOnly: boolean): SetupFound {
  const counts: Record<LoadSetup, number> = { none: 0, script: 0, 'api-first': 0, 'script-first': 0, 'api-only': 0 };
  for (const l of loads) if (l.full) counts[l.setup]++;
  const hybrid = counts['api-first'] + counts['script-first'];
  const withChoose = hybrid + counts['api-only'];
  const scripted = counts.script + hybrid;
  if (!withChoose) {
    if (!scripted) return { label: 'nothing seen yet', detail: 'No page load in this tab has run DY’s script or called the Experience API yet.', counts };
    return {
      label: engagementOnly ? 'script + API · Choose not in the browser' : 'script only',
      detail: engagementOnly
        ? 'Engagement calls go out from the browser, but no Choose call does: Choose may run on the customer’s server.'
        : `DY’s script ran on ${plural(scripted, 'page load')} and no page called the Experience API from the browser. Choose could still run on the customer’s server: see the signs below.`,
      counts,
    };
  }
  if (!scripted) return { label: 'API only', detail: `Choose went out on ${plural(withChoose, 'page load')}, and DY’s script didn’t run on any.`, counts };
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
  return { label, detail: `${order}${without}`, counts };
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
  counts: { choose: number; engagement: number; other: number; failed: number };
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

function engagementRow(item: EngagementItem, chooses: ApiCall[], t: number): EngagementRow {
  const slot = item.type.startsWith('SLOT_');
  const id = slot ? item.slotId : item.decisionId;
  const field = slot ? 'slotId' : 'decisionId';
  if (item.type === 'PN_CLICK') return { item, status: 'na', campaign: null, text: 'A push notification click: no Choose answer to compare with' };
  if (!id) return { item, status: 'differs', campaign: null, text: `No ${field} in this ${item.type}` };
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
      ? ID_FIELDS.map((f) => idRow(f.field, f.cookie, ids[f.key], timeline.at(f.cookie, e.t)))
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
  for (const c of calls) if (c.kind === 'engagement') c.engagementRows = c.items.map((item) => engagementRow(item, chooses, c.t));
  for (const c of chooses) c.cookieRows = (c.answer?.cookies ?? []).map((ck) => cookieRow(ck, c, timeline));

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
      full: isFullLoad(group),
      calls: mine,
      setup,
      scriptAt: script.at,
      scriptFile: script.file,
      firstChooseAt,
      checks: [],
    };
    load.checks = loadChecks(load, timeline, bucket);
    return load;
  });

  const engagementOnly = !chooses.length && calls.some((c) => c.kind === 'engagement');
  const setup = setupFound(loads, engagementOnly);
  const device = oneDevice(calls, loads);
  const checks = visitChecks(log, calls, loads, timeline, device);
  return {
    loads,
    calls,
    counts: {
      choose: chooses.length,
      engagement: calls.filter((c) => c.kind === 'engagement').length,
      other: calls.filter((c) => c.kind === 'other').length,
      failed: calls.filter(failed).length,
    },
    setup,
    checks,
    device,
    bucket,
  };
}

// ---- Cookies returned by Choose ----------------------------------------------------------------

function cookieRow(ck: ReturnedCookie, call: ApiCall, timeline: CookieTimeline): CookieRow {
  const back = call.tEnd ?? call.t;
  const life = ck.maxAge;
  const readings = timeline.after(ck.name, back);
  if (!readings.length) return { cookie: ck, status: 'unknown', text: 'No reading of the page’s cookies after this answer yet' };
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
    const setAt = (name: string): number | null => {
      const ck = returned(name);
      if (!ck) return null;
      const f = timeline.after(name, back).find((x) => x.v === ck.value && x.src === 'change');
      const write = notesOf(load.group.entries, 'cookie-write').find((n) => {
        const c = parseSetCookie(String(dataOf(n.data).raw ?? ''));
        return c?.name === name && c.value === ck.value && n.t >= first.t;
      });
      const t = Math.min(f ? f.t : Infinity, write ? write.t : Infinity);
      return Number.isFinite(t) ? rel(t) : null;
    };
    const serverAt = setAt('_dyid_server');
    const sessionAt = setAt('_dyjsession');
    const scriptAt = load.scriptAt;
    const end = load.group.entries.reduce((m, e) => Math.max(m, e.t), load.t);
    const dyidAfter = timeline.at('_dyid', end + 1);
    const kept = newServer && dyidAfter.known && dyidAfter.value !== null ? dyidAfter.value === newServer.value : null;
    const inTime = (x: number | null) => x !== null && scriptAt !== null && x < scriptAt;
    const setText = [
      newServer ? `_dyid_server${serverAt === null ? ' was never seen set' : ` was set${at(serverAt)}`}` : null,
      returned('_dyjsession') ? `_dyjsession${sessionAt === null ? ' was never seen set' : ` was set${at(sessionAt)}`}` : null,
    ].filter(Boolean) as string[];
    const story = `Choose returned new IDs${at(first.tEnd !== null ? rel(first.tEnd) : null)}. ${list(setText)}; ${load.scriptFile ?? 'DY’s script'} ran${at(scriptAt)}.`;
    const late = (newServer && !inTime(serverAt)) || (returned('_dyjsession') && !inTime(sessionAt));
    if (kept === false) {
      out.push(check('api.first-cookies', 'API first: the script kept the IDs Choose returned', 'differs', `${story} The script then made a different _dyid (${idTail(dyidAfter.value!)}), so the visitor is split between the API’s ID and the script’s.`, FIX_API_FIRST));
    } else if (kept === true) {
      out.push(check('api.first-cookies', 'API first: the script kept the IDs Choose returned', 'ok', `${story} The script used the same ID for _dyid.${late ? ' The cookies were set after the script ran, so this may not hold for every visitor.' : ''}`));
    } else {
      out.push(check('api.first-cookies', 'API first: the script kept the IDs Choose returned', late ? 'differs' : 'unknown', late ? `${story} The script ran before the cookies were in place.` : `${story} The log doesn’t show the _dyid the script settled on.`, FIX_API_FIRST));
    }
  }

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

function visitChecks(log: LogEntry[], calls: ApiCall[], loads: ApiLoad[], timeline: CookieTimeline, device: Check | null): Check[] {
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
      out.push(check('api.ids-match', label2, 'differs', `${differ.length} of ${plural(identified.length, 'call')} sent ${list(fields)} with another value than the page’s cookie, so the API and the script see two visitors.`, FIX_IDS_MATCH));
    } else {
      const sent = identified.filter((c) => c.idRows.some((r) => r.sent));
      const compared = sent.filter((c) => c.idRows.some((r) => r.sent && r.status === 'ok'));
      if (sent.length) out.push(check('api.ids-match', label2, compared.length ? 'ok' : 'unknown', compared.length ? `Every ID sent matched the page’s cookie${compared.length < sent.length ? ` (${compared.length} of ${sent.length} calls could be compared)` : ''}.` : 'No call could be compared with the page’s cookies.'));
    }
  }

  if (device) out.push(device);

  // Cookies returned by Choose are set on the page.
  const rows = chooses.flatMap((c) => c.cookieRows);
  if (rows.length) {
    const label = 'Cookies returned by Choose are set on the page';
    const bad = rows.filter((r) => r.status === 'differs');
    const unknown = rows.filter((r) => r.status === 'unknown');
    if (bad.length) out.push(check('api.cookies-set', label, 'differs', `${bad.length} of the ${plural(rows.length, 'cookie')} Choose returned ${bad.length === 1 ? 'was' : 'were'} not set or refreshed: ${list([...new Set(bad.map((r) => r.cookie.name))])}.`, FIX_COOKIES));
    else if (unknown.length === rows.length) out.push(check('api.cookies-set', label, 'unknown', 'No reading of the page’s cookies after the answers yet.'));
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

  // Signs that Choose runs on the customer's server.
  const signs = serverSigns(log, calls, timeline);
  const label = 'Signs that Choose runs on the customer’s server';
  if (signs.length) out.push({ id: 'api.server', label, status: 'unknown', detail: signs.join(' '), fix: FIX_SERVER });
  else if (loads.some((l) => l.full)) {
    const engaged = calls.some((c) => c.engagementRows.length);
    out.push(check('api.server', label, 'ok', `None seen: no response from the site set _dyjsession, or _dyid_server on a first visit${engaged ? ', and every engagement named an ID a Choose in the browser returned' : ''}. Calls a server makes never reach the browser, so this rests on the marks they leave.`));
  }
  return out;
}

/** The marks a server-side Choose leaves behind, as the catalogue lists them. */
function serverSigns(log: LogEntry[], calls: ApiCall[], timeline: CookieTimeline): string[] {
  const out: string[] = [];
  const pages = log.filter((e): e is Extract<LogEntry, { k: 'page' }> => e.k === 'page');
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
  if (stray.length) out.push(`${plural(stray.length, 'engagement')} named a decision or slot no Choose in the browser returned.`);
  return out;
}

/** "Hero banner · Variation B", "8 products", "nothing": what one campaign returned, in a few words. */
export function returnedText(c: Choice): string {
  if (isNoDecision(c)) return 'nothing';
  const v = c.variations[0];
  if (!v) return 'no variation';
  if (v.slotCount) return `${v.slotCount} product${v.slotCount === 1 ? '' : 's'}${v.payload === 'SORT' ? ' sorted' : ''}`;
  const name = v.name ?? (v.id ? `variation ${v.id}` : 'a variation');
  return c.variations.length > 1 ? `${name} and ${c.variations.length - 1} more` : name;
}
