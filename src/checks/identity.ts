// The Identity page: _dyid against _dyid_server, and consent timing. Cookies outlive page loads,
// so this reads the whole visit in the tab's log, not one page load.
// Rules: the TAM identification write-up and the check catalogue (plan doc, tab 2); each fix is
// that catalogue's "Next step".

import { chooseAnswer, isApiUrl, type ChooseAnswer } from '../shared/api.ts';
import { daysToExpiry, parseSetCookie } from '../shared/decode.ts';
import { isDyHost, isDyName } from '../shared/dy.ts';
import { blindCookieReads, cookiesUnread, fromPageClock, groupByPage, type CookieInfo, type DyRequestEntry, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import { isIpOrLocal, siteOf } from '../shared/site.ts';
import { callerLabel, formatMs, hostText, lifeLabel } from '../shared/text.ts';
import { clockOf, HAR_ONLY, htmlHeadOf, isHarLog, isKnownLoad, notesOf, scriptRanAt, setByPage } from './setup.ts';
import { pageViews } from './signals.ts';
import { check, dataOf, type Check } from './types.ts';

const DAY = 86_400_000;
/** About a year: DY's own responses use 31,556,926 seconds. Anything from 350 days counts. */
export const YEAR_MIN_MS = 350 * DAY;
/** A cookie change this close to a Set-Cookie or script write of the same value came from it. */
export const MATCH_WINDOW_MS = 2000;

const FIX_SET = 'Have the server copy _dyid into _dyid_server: 1-year expiry, Secure, whole domain, set again on every page load';
const FIX_SAME_SITE = 'Set it with SameSite=Lax, as DY sets _dyid, so page requests from links on other sites carry it';

/** How long before accepted turns true a DY cookie write can still have come with the consent. */
const CONSENT_GRACE_MS = 100;
/** Writes this soon after api_static.js runs are DY's start-up writes, which a consent change can't explain. */
const STARTUP_MS = 250;

export interface IdCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  /** Milliseconds since the epoch, or null for a session cookie. */
  expires: number | null;
  /** Only its name and value are known: a HAR showed it in a request's Cookie header, which has
   * nothing else (no expiry, domain, path, Secure or SameSite). */
  unknown?: boolean;
}

/** Said of a cookie a HAR showed only in a request's Cookie header. */
const ONLY_SENT = 'Only seen in a request’s Cookie header, which doesn’t carry its';

export type SetHow = 'server' | 'script' | 'unknown';

/** One time a cookie was set or removed, and by what. */
export interface SetEvent {
  name: string;
  t: number;
  how: SetHow;
  /** Index of the page load it happened in (full or HAR loads), or -1 before the first one. */
  load: number;
  /** Milliseconds from that load's start. */
  at: number | null;
  /** server: the response URL. script: who wrote it, such as "by an inline script (line 97)". */
  by: string;
  /** Written by one of DY's own scripts. */
  byDy: boolean;
  value: string;
  deleted: boolean;
  /** The life it was set with: ms, null for a session cookie, undefined when not known. */
  lifeMs: number | null | undefined;
  maxAge?: number;
}

export interface StorageRow {
  name: string;
  where: 'cookie' | 'local storage' | 'session storage';
  expires: string;
}

/** How a consent value arrived: assigned, accepted changed in place, DY's older consent call, or
 * found by the watcher's regular look (who changed it unseen). */
export type ConsentHow = 'set' | 'in place' | 'dyo' | 'seen';

/** One value DY.userActiveConsent took on a page load. */
export interface ConsentStep {
  t: number;
  /** Milliseconds from the load's start. For a change found by looking: when it was found. */
  at: number;
  value: unknown;
  accepted: boolean | null;
  how: ConsentHow;
  /** Who set it, such as "by an inline script (line 114)", when seen. */
  by: string | null;
  /** Set by the page, not by DY's own scripts. */
  byPage: boolean;
  /** For a change found by looking: the earliest it can have happened. */
  since?: number;
  /** It happened after api_static.js ran on that load. */
  afterStatic: boolean;
}

export interface ConsentReport {
  /** DY.userActiveConsent was set on at least one page. */
  used: boolean;
  /** The latest value seen. */
  value: unknown;
  /** Who set the latest value, such as "by an inline script (line 112)", when seen. */
  by: string | null;
  /** Each value it took on the latest load that had one, in order. */
  steps: ConsentStep[];
  checks: Check[];
  /** The banner row's Accept part on its own (consent.accept also judges an opt-out, N11). */
  accept: Check | null;
}

/** DY's copy of an ID in local storage. */
export interface LocalCopy {
  /** The ID kept there, or null when the log didn't record it (builds before 0.1.1). */
  value: string | null;
  /** It is the cookie's value; null when either is unknown. */
  same: boolean | null;
}

export interface IdentityReport {
  site: string | null;
  dyid: IdCookie | null;
  dyidServer: IdCookie | null;
  /** Who set each, in a few words, from what the log saw. */
  dyidBy: string | null;
  dyidServerBy: string | null;
  match: boolean | null;
  /** Full page loads in the log (or page loads in the HAR). */
  loads: number;
  /** The log was built from a HAR file. */
  har: boolean;
  /** Every time _dyid_server was set or removed. */
  serverSets: SetEvent[];
  /** _dyid_server checks, in the order of the Identity page's table. */
  checks: Check[];
  consent: ConsentReport;
  /** DY's copies of the IDs in local storage, from the last page load, where seen. */
  local: { _dyid?: LocalCopy; _dyid_server?: LocalCopy };
  storage: StorageRow[];
  /** When the log ends: remaining lives count from here. */
  now: number;
  /** Chrome's newest read of the site's cookies came back empty though the site had DY cookies,
   * so the cookies shown are the ones Chrome reported being set (see blindCookieReads). */
  cookiesUnread: boolean;
  /** The cookies just before the opt-out removed _dyid_server, which the checks then judge. */
  before?: { at: number; dyid: IdCookie | null; dyidServer: IdCookie | null; dyidBy: string | null; dyidServerBy: string | null; match: boolean | null };
}

interface Load {
  group: PageGroup;
  index: number;
}

/** A time the visitor withdrew consent: when accepted turned false, the last true before it, and
 * when it turned true again (null if it didn't). */
interface Withdrawal {
  at: number;
  from: number;
  until: number | null;
}

/** Said when Chrome's reads of the site's cookies came back empty though the site had DY cookies. */
export const COOKIES_UNREAD = 'Chrome answered the tool’s cookie reads for this site with nothing, though the page sent DY cookies. What shows here is what Chrome reported being set and removed. Reload the page to read the cookies again.';

/** A false shorter than this, between two trues, is a page catching up with a stored choice. */
const WITHDRAW_MIN_MS = 5000;

/** The DY cookies on the site now: the latest snapshot, then every change after it. A read that
 * came back empty though the site had DY cookies is left out (blindCookieReads). */
export function currentCookies(log: LogEntry[]): CookieInfo[] {
  const blind = blindCookieReads(log);
  const sorted = [...log].sort((a, b) => a.t - b.t);
  let snapAt = -1;
  for (let i = sorted.length - 1; i >= 0; i--) if (sorted[i].k === 'cookies' && !blind.has(sorted[i].t)) { snapAt = i; break; }
  const jar = new Map<string, CookieInfo>();
  const key = (c: CookieInfo) => `${c.name}|${c.domain.replace(/^\./, '')}|${c.path}`;
  if (snapAt >= 0) {
    const snap = sorted[snapAt];
    if (snap.k === 'cookies') for (const c of snap.cookies) jar.set(key(c), c);
  }
  for (const e of sorted.slice(snapAt + 1)) {
    if (e.k !== 'cookie-change') continue;
    if (e.removed) jar.delete(key(e.cookie));
    else jar.set(key(e.cookie), e.cookie);
  }
  return [...jar.values()];
}

function toIdCookie(c: CookieInfo): IdCookie {
  return {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    expires: c.session || !c.expirationDate ? null : Math.round(c.expirationDate * 1000),
    ...(c.unknown ? { unknown: true } : {}),
  };
}

/** Pick the copy the site's pages read: the whole-domain one when there are two. */
function pick(cookies: CookieInfo[], name: string): CookieInfo | null {
  const all = cookies.filter((c) => c.name === name);
  return all.find((c) => c.domain.startsWith('.')) ?? all[0] ?? null;
}

function stackHost(stackUrl: string): string {
  return hostText(stackUrl.replace(/:\d+:\d+$/, ''));
}

/** Every DY cookie set or removed by the server, by a script, or by something the log didn't see. */
export function cookieEvents(groups: PageGroup[]): SetEvent[] {
  const events: SetEvent[] = [];
  const changes: Array<{ e: Extract<LogEntry, { k: 'cookie-change' }>; load: number; at: number | null }> = [];
  let loadIndex = -1;
  for (const group of groups) {
    const full = isKnownLoad(group);
    if (full) loadIndex++;
    const load = full ? loadIndex : -1;
    const { rel } = clockOf(group);
    const at = (t: number) => (group.page ? rel(t) : null);
    for (const e of group.entries) {
      if (e.k === 'site-set-cookie') {
        for (const c of e.cookies) {
          const days = daysToExpiry(c, e.t);
          events.push({
            name: c.name, t: e.t, how: 'server', load, at: at(e.t), by: e.url, byDy: false, value: c.value,
            deleted: days !== null && days <= 0, lifeMs: days === null ? null : Math.round(days * DAY), maxAge: c.maxAge,
          });
        }
      } else if (e.k === 'note' && e.kind === 'cookie-write') {
        const d = dataOf(e.data);
        const c = parseSetCookie(String(d.raw ?? ''));
        if (!c || !isDyName(c.name)) continue;
        const first = Array.isArray(d.by) && d.by.length ? String(d.by[0]) : '';
        const days = daysToExpiry(c, e.t);
        events.push({
          name: c.name, t: e.t, how: 'script', load, at: at(e.t), by: first ? callerLabel(first, e.url) : 'by a script',
          byDy: !!first && isDyHost(stackHost(first)), value: c.value,
          deleted: days !== null && days <= 0, lifeMs: days === null ? null : Math.round(days * DAY), maxAge: c.maxAge,
        });
      } else if (e.k === 'cookie-change') {
        changes.push({ e, load, at: at(e.t) });
      }
    }
  }
  // A change the log saw no cause for: set by something the watcher can't see.
  for (const { e, load, at } of changes) {
    const c = e.cookie;
    const deleted = e.removed;
    if (deleted && e.cause === 'expired') continue;
    const seen = events.some((x) => x.name === c.name && x.how !== 'unknown' && x.deleted === deleted &&
      (deleted || x.value === c.value) && Math.abs(x.t - e.t) <= MATCH_WINDOW_MS);
    if (seen) continue;
    events.push({
      name: c.name, t: e.t, how: 'unknown', load, at, by: '', byDy: false, value: c.value, deleted,
      lifeMs: deleted || c.unknown ? undefined : c.session || !c.expirationDate ? null : Math.round(c.expirationDate * 1000 - e.t),
    });
  }
  return events.sort((a, b) => a.t - b.t);
}

/** The life a cookie was set with, from the browser's own record of the change when it can. */
function lifeSetWith(name: string, value: string, log: LogEntry[], events: SetEvent[]): number | null | undefined {
  // A cookie a HAR only saw in a Cookie header has no life on record.
  const changes = log.filter((e): e is Extract<LogEntry, { k: 'cookie-change' }> => e.k === 'cookie-change' && !e.removed && !e.cookie.unknown && e.cookie.name === name && e.cookie.value === value);
  const last = changes.at(-1);
  if (last) return last.cookie.session || !last.cookie.expirationDate ? null : Math.round(last.cookie.expirationDate * 1000 - last.t);
  const set = events.filter((x) => x.name === name && !x.deleted && x.value === value).at(-1);
  return set?.lifeMs;
}

function whoSet(events: SetEvent[], name: string, har: boolean): string | null {
  const last = events.filter((x) => x.name === name && !x.deleted).at(-1);
  if (!last) return null;
  if (last.how === 'server') return "set by the site's server";
  if (last.how === 'script') return last.byDy ? "set by DY's script" : `written ${last.by}`;
  return har ? 'first seen in a request’s Cookie header' : 'set by something the log didn\'t see';
}

function accepted(v: unknown): boolean | null {
  const a = dataOf(v).accepted;
  return typeof a === 'boolean' ? a : null;
}

function sameConsent(a: unknown, b: unknown): boolean {
  const x = accepted(a);
  const y = accepted(b);
  if (x !== null || y !== null) return x === y;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/** Where a consent banner's buttons live: the consent tools' own names, or cookie and consent words. */
export const CONSENT_UI = /onetrust|ot-pc|ot-sdk|cookiebot|cybot|didomi|usercentrics|uc-|cookie|consent|cmp|privacy|truste|quantcast|sp_message/i;
/** A button that gives consent to everything, in the languages DY's customers use. */
const ACCEPT_WORDS = /\baccept|\bagree|\ballow|akzeptier|zustimm|einverstanden|erlauben|annehmen|accepter|accepte|acept|accett|accepteren|akkoord|toestaan|akceptuj|zgadzam|souhlas|přijm|\bgot it\b|^\s*ok\s*$/i;
/** Words that make it a partial choice, a refusal or a settings button, not consent to everything. */
const NOT_ALL_WORDS = /reject|decline|refuse|deny|essential|necessary|\bonly\b|ablehn|notwendig|nur\b|refuser|rechaz|rifiut|weiger|selection|auswahl|speichern|\bsave\b|settings|einstellung|preferences|manage|customi[sz]e|anpassen|details|more info/i;
const CMP_NAMES: Array<[RegExp, string]> = [
  [/usercentrics|\buc-/i, 'Usercentrics'], [/onetrust|ot-sdk|ot-pc/i, 'OneTrust'], [/cookiebot|cybot/i, 'Cookiebot'],
  [/didomi/i, 'Didomi'], [/sp_message/i, 'Sourcepoint'], [/truste/i, 'TrustArc'], [/quantcast/i, 'Quantcast'],
];

/** A click's element, or a choice's (user-choice notes keep it under target). */
export const clickTargetOf = (n: NoteEntry): Record<string, unknown> => {
  const d = dataOf(n.data);
  return d.target ? dataOf(d.target) : d;
};
/** Everything a click's element says about itself: text, label, id, name, value and selector. */
export const clickText = (n: NoteEntry): string => {
  const d = clickTargetOf(n);
  const attrs = dataOf(d.attrs);
  return [d.text, attrs['aria-label'], attrs.id, attrs.name, attrs.value, d.selector].filter((x) => typeof x === 'string').join(' ');
};
/** A click's element in a few words, as the visitor saw it. */
export const clickLabel = (n: NoteEntry): string => {
  const d = clickTargetOf(n);
  const attrs = dataOf(d.attrs);
  const label = [d.text, attrs['aria-label'], attrs.id].find((x) => typeof x === 'string' && x.trim());
  return typeof label === 'string' ? label.trim().replace(/\s+/g, ' ').slice(0, 40) : 'the button';
};

/** A click on a consent banner's button that accepts everything. */
export function isAcceptClick(n: NoteEntry): boolean {
  if (n.kind !== 'user-click') return false;
  const d = clickTargetOf(n);
  const attrs = dataOf(d.attrs);
  const label = [d.text, attrs['aria-label'], attrs.id].filter((x) => typeof x === 'string').join(' ');
  return CONSENT_UI.test(clickText(n)) && ACCEPT_WORDS.test(label) && !NOT_ALL_WORDS.test(label);
}

/** The consent tool a click was in, when its name shows in the element's selector or id. */
function cmpOf(n: NoteEntry): string | null {
  const text = clickText(n);
  return CMP_NAMES.find(([re]) => re.test(text))?.[1] ?? null;
}

/**
 * DY's own word on consent at a load: its script's first request (st) carries noConsent=true when
 * the script started without the visitor's consent. Null when the load sent no such request.
 */
export function dyNoConsent(group: PageGroup): boolean | null {
  const st = group.entries.find((e): e is DyRequestEntry => e.k === 'dy' && e.kind === 'script-data');
  if (!st) return null;
  return String((st.params as Record<string, unknown>)?.noConsent ?? '') === 'true';
}

/** A load the visitor saw: not one Chrome rendered ahead of a click that never came. */
export function seenLoad(group: PageGroup): boolean {
  const start = group.entries.find((e): e is NoteEntry => e.k === 'note' && e.kind === 'start');
  if (!group.page?.speculative && dataOf(start?.data).prerendering !== true) return true;
  return group.entries.some((e) => e.k === 'note' && e.kind === 'shown');
}

const isConsentNote = (e: LogEntry): e is NoteEntry => e.k === 'note' && (e.kind === 'consent' || e.kind === 'consent-changed');

function howOf(how: unknown): ConsentHow {
  if (how === 'seen') return 'seen';
  if (how === 'in place') return 'in place';
  if (typeof how === 'string' && how.startsWith('DYO')) return 'dyo';
  return 'set';
}

/** The values consent took on one page load, each new value once. */
export function consentSteps(group: PageGroup): ConsentStep[] {
  const { rel } = clockOf(group);
  const ran = scriptRanAt(group, 'api_static.js');
  const steps: ConsentStep[] = [];
  for (const n of [...group.entries].filter(isConsentNote).sort((a, b) => a.t - b.t)) {
    const d = dataOf(n.data);
    const prev = steps.at(-1);
    // The same value again, such as DY reflecting a change it was told about, adds nothing.
    if (prev && sameConsent(prev.value, d.value)) continue;
    const how = howOf(d.how);
    const callers = Array.isArray(d.by) ? d.by : [];
    const since = how === 'seen' && typeof d.since === 'number' ? Math.max(fromPageClock(n, d.since), prev?.t ?? 0) : undefined;
    steps.push({
      t: n.t,
      at: rel(n.t),
      value: d.value,
      accepted: accepted(d.value),
      how,
      by: callers.length ? callerLabel(String(callers[0]), n.url) : null,
      byPage: setByPage(n),
      since,
      afterStatic: ran !== null && rel(since ?? n.t) > ran,
    });
  }
  return steps;
}

/** The latest load's consent values in a sentence, when it changed on that load. */
export function consentStory(steps: ConsentStep[]): string | null {
  if (steps.length < 2) return null;
  const parts = steps.map((s, i) => {
    const value = s.accepted === null ? short(s.value) : String(s.accepted);
    const when = s.how === 'seen' ? `, seen at ${formatMs(s.at)}` : ` at ${formatMs(s.at)}`;
    const through = s.how === 'dyo' ? ' through DYO.ActiveConsent.updateConsentAcceptedStatus' : '';
    const by = s.by ? ` ${s.by}` : '';
    const after = i > 0 && s.afterStatic ? ', after api_static.js ran' : '';
    return `${i ? 'then ' : ''}${value}${when}${through}${by}${after}`;
  });
  return `On the last load: ${parts.join('; ')}.`;
}

/** The ID inside a stored value: the value itself, or a long number within it. */
function idIn(raw: string): string {
  return /-?\d{8,}/.exec(raw)?.[0] ?? raw;
}

const at = (n: number | null) => (n === null ? '' : ` at ${formatMs(n)}`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** Why loads without a Set-Cookie matter when the browser already had the cookie: it isn't renewed. */
function renewText(missed: Array<{ group: PageGroup }>, setOn: number): string {
  const had = missed.filter((l) => (l.group.page?.sentDyCookies ?? []).includes('_dyid_server')).length;
  if (!had) return '';
  const all = had === missed.length;
  const which = setOn
    ? `On ${all ? (had === 1 ? 'the other' : `the other ${had}`) : `${had} of the other ${missed.length}`}, the page request`
    : all
      ? missed.length === 1 ? 'The page request' : missed.length === 2 ? 'Both page requests' : `All ${missed.length} page requests`
      : `${had} of the page requests`;
  return `. ${which} sent _dyid_server and no response set it again, so its year never restarts`;
}

/** How a cookie's SameSite reads: chrome.cookies says no_restriction and unspecified. */
function sameSiteText(mode: string): string | null {
  const m = mode.toLowerCase();
  return m === 'strict' ? 'Strict' : m === 'lax' ? 'Lax' : m === 'no_restriction' || m === 'none' ? 'None' : m === 'unspecified' ? 'not set, so Chrome treats it as Lax' : null;
}

/**
 * Page loads whose request left _dyid_server out though the browser had it: a SameSite=Strict
 * cookie stays out of a page request that a link on another site started.
 */
function arrivalsWithout(log: LogEntry[], loads: Load[], site: string | null): Array<{ path: string; from: string | null }> {
  const out: Array<{ path: string; from: string | null }> = [];
  for (const l of loads) {
    const page = l.group.page;
    if (!page || (page.sentDyCookies ?? []).includes('_dyid_server')) continue;
    if (!currentCookies(log.filter((e) => e.t < page.t)).some((c) => c.name === '_dyid_server')) continue;
    const ref = String(dataOf(notesOf(l.group.entries, 'start')[0]?.data).referrer ?? '');
    const host = ref ? hostText(ref) : '';
    if (host && site && siteOf(host) === site) continue;
    out.push({ path: pathOf(page.url), from: host || null });
  }
  return out;
}

/** A DY session's life: DY's script gives _dyjsession 30 minutes (max-age 1800), and Choose's maxAge says the same. */
const SESSION_MIN_MS = 25 * 60_000;
const SESSION_MAX_MS = 35 * 60_000;
const FIX_SESSION_LIFE = 'Where the site writes _dyjsession, give it Max-Age=1800 (30 minutes), as DY’s script does';

/** The _dyjsession values Choose returned in the browser, with the maxAge (seconds) each came with. */
function chooseSessions(log: LogEntry[]): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const e of log) {
    if (e.k !== 'note' || (e.kind !== 'fetch-response' && e.kind !== 'xhr-response')) continue;
    const d = dataOf(e.data);
    if (typeof d.url !== 'string' || !isApiUrl(d.url)) continue;
    let answer = d.api ? (d.api as ChooseAnswer) : null;
    if (!answer && typeof d.body === 'string' && d.cut !== true) {
      try {
        answer = chooseAnswer(JSON.parse(d.body));
      } catch {
        answer = null;
      }
    }
    for (const c of answer?.cookies ?? []) if (c.name === '_dyjsession' && c.value) out.set(c.value, c.maxAge);
  }
  return out;
}

/**
 * _dyjsession lasts about 30 minutes, whoever writes it (N14, 0.7.56). A site may write it (one that
 * calls the API before DY's script copies it from Choose's answer), but a session that outlives
 * 30 minutes idle, or one that ends with the browser, isn't DY's session. For a value Choose
 * returned in the browser, a life too short or none at all is api.cookies-set's finding (set
 * without the maxAge Choose returned); this judges only a life longer than that maxAge.
 */
function sessionLifeCheck(log: LogEntry[], groups: PageGroup[], events: SetEvent[]): Check | null {
  const LABEL = '_dyjsession lasts about 30 minutes';
  const fromChoose = chooseSessions(log);
  const writes = events.filter((x) => x.name === '_dyjsession' && !x.deleted && x.lifeMs !== undefined);
  if (!writes.length) return null;
  const off = writes.filter((x) => {
    if (!fromChoose.has(x.value)) return x.lifeMs === null || x.lifeMs! < SESSION_MIN_MS || x.lifeMs! > SESSION_MAX_MS;
    const age = fromChoose.get(x.value);
    return x.lifeMs !== null && x.lifeMs! > Math.max(SESSION_MAX_MS, (age ?? 0) * 1000 + 5 * 60_000);
  });
  const who = (x: SetEvent) => (x.how === 'server' ? 'by the site’s server (Set-Cookie)' : x.how === 'script' ? (x.byDy ? 'by DY’s script' : x.by) : 'by something the log didn’t see');
  if (off.length) {
    const w = off[0];
    const g = [...groups].reverse().find((x) => x.page && x.page.t <= w.t) ?? null;
    const where = g ? ` at ${formatMs(clockOf(g).rel(w.t))} on ${pathOf(g.page!.url)}` : '';
    const life = w.lifeMs === null ? 'no expiry, so it lasts until the browser closes' : `a life of ${lifeLabel(w.lifeMs!)}`;
    const age = fromChoose.get(w.value);
    const want = age ? ` and as Choose’s maxAge (${lifeLabel(age * 1000)}) said` : '';
    return check('identity.session-life', LABEL, 'differs',
      `_dyjsession was written ${who(w)}${where} with ${life}. A DY session lasts about 30 minutes, as DY’s script gives it${want}${off.length > 1 ? ` (${off.length} writes like this)` : ''}.`, FIX_SESSION_LIFE);
  }
  const count = (f: (x: SetEvent) => boolean, what: string) => {
    const n = writes.filter(f).length;
    return n ? `${n} ${what}` : null;
  };
  const parts = [count((x) => x.how === 'script' && x.byDy, 'by DY’s script'), count((x) => x.how === 'script' && !x.byDy, 'by the site’s code'),
    count((x) => x.how === 'server', 'by the site’s server'), count((x) => x.how === 'unknown', 'by something the log didn’t see')].filter(Boolean);
  return check('identity.session-life', LABEL, 'ok', `Every write gave it about 30 minutes (${parts.join(', ')}).`);
}

/**
 * The Identity report. When the visitor opted out and _dyid_server went with it, the cookie checks
 * judge it as it was just before it was removed (a go-live journey ends with the opt-out, and the
 * checks still have to say how the site set it); `before` says when, for the pages to say so.
 */
const FIX_STABLE = 'Find what deletes or rewrites _dyid. Only DY’s script writes it, and only an opt-out should remove it';
const FIX_WRITER = 'Remove the code that writes _dyid: DY’s script writes it';
const FIX_FLIP = 'Set DY.userActiveConsent once per page, from the consent tool’s stored choice: never false first and then true';

/**
 * _dyid through the visit (0.7.41, Oscar's suggestion): it keeps one value, and it goes only when the
 * visitor opts out. An opt-out is DY.userActiveConsent turning false around the deletion; one the
 * page turns back to true on the same load with no click in between is the page flipping consent
 * by itself, not the visitor. After a real opt-out, a new _dyid on opting back in is expected.
 */
function stableCheck(log: LogEntry[], groups: PageGroup[], steps: ConsentStep[], events: SetEvent[] = []): Check | null {
  const LABEL = '_dyid stays the same all visit';
  const changes = log
    .filter((e): e is Extract<LogEntry, { k: 'cookie-change' }> => e.k === 'cookie-change' && e.cookie.name === '_dyid')
    .filter((e) => !(e.removed && (e.cause === 'overwrite' || e.cause === 'expired')))
    .sort((a, b) => a.t - b.t);
  if (!changes.length) return null;
  const where = (t: number) => {
    const g = [...groups].reverse().find((x) => x.page && x.page.t <= t) ?? null;
    return g ? `at ${formatMs(clockOf(g).rel(t))} on ${pathOf(g.page!.url)}` : '';
  };
  const tail = (v: string) => `…${v.slice(-6)}`;
  const clicked = (from: number, to: number) => log.some((e) => e.k === 'note' && (e.kind === 'user-click' || e.kind === 'user-choice') && e.t >= from && e.t <= to);
  let known: string | null = null;
  let writes = 0;
  let optOuts = 0;
  for (let i = 0; i < changes.length; i++) {
    const e = changes[i];
    if (!e.removed) {
      writes++;
      if (known !== null && e.cookie.value !== known) {
        return check('identity.stable', LABEL, 'differs', `_dyid changed from ${tail(known)} to ${tail(e.cookie.value)} ${where(e.t)}, and the visitor hadn’t opted out: one visitor, two IDs.`, FIX_STABLE);
      }
      known = e.cookie.value;
      continue;
    }
    // Deleted: DY removes it when consent turns false, so the page's value just around it says why.
    const off = steps.find((x) => x.accepted === false && Math.abs(x.t - e.t) <= 1000) ?? null;
    if (!off) return check('identity.stable', LABEL, 'differs', `_dyid was deleted ${where(e.t)}, and the visitor hadn’t opted out.`, FIX_STABLE);
    const back = steps.find((x) => x.t > off.t && x.accepted === true) ?? null;
    const sameLoad = back && groups.some((g) => g.page && g.page.t <= off.t && !groups.some((h) => h.page && h.page.t > g.page!.t && h.page.t <= back.t) && g.entries.length);
    if (back && sameLoad && !clicked(off.t - 1000, back.t)) {
      const rewrite = changes.slice(i + 1).find((x) => !x.removed) ?? null;
      const after = rewrite ? ` DY wrote it back ${Math.round(rewrite.t - e.t)} ms later${rewrite.cookie.value === e.cookie.value ? ' with the same value' : `, as a new ID (${tail(rewrite.cookie.value)}): the visitor became a new one`}.` : '';
      return check('identity.stable', LABEL, 'differs', `The page set DY.userActiveConsent to accepted: false ${where(off.t)}${off.by ? ` (${off.by})` : ''}, and back to true ${Math.round(back.t - off.t)} ms later, with no click, so DY deleted _dyid.${after}`, FIX_FLIP);
    }
    optOuts++;
    known = null;
  }
  // Only DY's script writes _dyid (N13, 0.7.57): a write by the site's code or server differs even
  // when it keeps the value, as it sets the cookie's life and can leave a stale ID behind.
  const bySite = events.filter((x) => x.name === '_dyid' && !x.deleted && ((x.how === 'script' && !x.byDy) || x.how === 'server'));
  if (bySite.length) {
    const w = bySite[0];
    const who = w.how === 'server' ? 'by the site’s server (Set-Cookie)' : w.by;
    const life = w.lifeMs === null ? ', as a session cookie' : w.lifeMs !== undefined ? `, with a life of ${lifeLabel(w.lifeMs)}` : '';
    return check('identity.stable', LABEL, 'differs',
      `_dyid was written ${who} ${where(w.t)}${life}. Only DY’s script writes _dyid; the site copies it into _dyid_server, never the other way${bySite.length > 1 ? ` (${bySite.length} writes like this)` : ''}.`, FIX_WRITER);
  }
  return check('identity.stable', LABEL, 'ok', `${known ? `One value all visit (${tail(known)}), written ${writes === 1 ? 'once' : `${writes} times`}` : 'Never rewritten with another value'}${optOuts ? `; deleted only when the visitor opted out${optOuts > 1 ? ` (${optOuts} times)` : ''}` : ', never deleted'}.`);
}

export function identityReport(log: LogEntry[]): IdentityReport {
  const r = judgeIdentity(log);
  const at = r.removedAt;
  if (at === undefined) return r;
  const before = judgeIdentity(log.filter((e) => e.t < at));
  if (!before.dyidServer) return r;
  // One row per check: the cookie as it was before the opt-out, then what the opt-out did. The
  // cookie written again after it (with _dyid gone) mustn't add a second set of the same rows.
  const carried = before.checks.filter((c) => c.id !== 'identity.present' && c.id !== 'identity.opt-out' && c.id !== 'identity.stable');
  const ids = new Set(carried.map((c) => c.id));
  const present = r.checks.filter((c) => c.id === 'identity.present');
  const optOut = r.checks.filter((c) => c.id === 'identity.opt-out');
  const rest = r.checks.filter((c) => c.id !== 'identity.present' && c.id !== 'identity.opt-out' && !ids.has(c.id));
  // identity.stable follows the whole visit, so it comes from the full log (it isn't in carried).
  return {
    ...r,
    checks: [...present, ...carried, ...rest, ...optOut],
    before: { at, dyid: before.dyid, dyidServer: before.dyidServer, dyidBy: before.dyidBy, dyidServerBy: before.dyidServerBy, match: before.match },
  };
}

function judgeIdentity(log: LogEntry[]): IdentityReport & { removedAt?: number } {
  const groups = groupByPage(log);
  const loads: Load[] = [];
  for (const group of groups) if (isKnownLoad(group)) loads.push({ group, index: loads.length });
  // Read from a HAR: requests only, so no script writes, consent or storage, and cookies seen only
  // in a Cookie header have nothing but their value.
  const har = isHarLog(log);
  const now = log.reduce((m, e) => Math.max(m, e.t), 0);
  const lastPage = [...log].reverse().find((e) => (e.k === 'page' && !e.speculative) || e.k === 'note');
  const pageUrl = lastPage && 'url' in lastPage ? lastPage.url : '';
  const pageHost = hostText(pageUrl);
  const site = pageHost && pageHost !== pageUrl ? siteOf(pageHost) : null;

  const cookies = currentCookies(log);
  const events = cookieEvents(groups);
  const dyidRaw = pick(cookies, '_dyid');
  const serverRaw = pick(cookies, '_dyid_server');
  const dyid = dyidRaw ? toIdCookie(dyidRaw) : null;
  const dyidServer = serverRaw ? toIdCookie(serverRaw) : null;
  const serverSets = events.filter((x) => x.name === '_dyid_server');
  const match = dyid && dyidServer ? dyid.value === dyidServer.value : null;

  // Consent on each load, in order. A site may set false until its consent tool has read the
  // visitor's stored choice, then change it, so each load's last value is the one that counts.
  const consentLoads = groups.map((group) => consentSteps(group)).filter((steps) => steps.length);
  const allSteps = consentLoads.flat().sort((a, b) => a.t - b.t);
  // The visitor withdrew consent: accepted went from true to false and stayed false for a while
  // (a site may set false on each load until its consent tool has read the stored choice, then
  // turn it true within a moment), or until the log ends. A later true ends it: a journey may
  // withdraw consent, check, then give it again.
  const withdrawals: Withdrawal[] = [];
  {
    let lastTrue: number | null = null;
    for (let i = 0; i < allSteps.length; i++) {
      const x = allSteps[i];
      if (x.accepted === true) lastTrue = x.t;
      if (x.accepted !== false || lastTrue === null) continue;
      const back = allSteps.slice(i + 1).find((y) => y.accepted === true) ?? null;
      if (back && back.t - x.t < WITHDRAW_MIN_MS) continue;
      if (withdrawals.some((w) => w.at === x.t)) continue;
      withdrawals.push({ at: x.t, from: lastTrue, until: back?.t ?? null });
      lastTrue = null;
      if (back) i = allSteps.indexOf(back) - 1;
      else break;
    }
  }
  const inside = (w: Withdrawal, t: number) => t > w.from && (w.until === null || t < w.until);
  const pageT = (l: Load) => l.group.page?.t ?? 0;
  /** What happened to _dyid_server in a withdrawal: removed, written again by the site (from the
   * load where accepted turned false on), and the loads after it turned false. */
  const outcome = (w: Withdrawal) => {
    const removed = serverSets.find((x) => x.deleted && inside(w, x.t)) ?? null;
    const optLoad = [...loads].reverse().find((l) => pageT(l) <= w.at);
    // Writes before accepted turned false count only on a load that began after the last true: the
    // visitor opted out on an earlier page, and this load wrote it before the page said so.
    const since = optLoad && pageT(optLoad) > w.from ? pageT(optLoad) : w.at;
    const rewrites = serverSets.filter((x) => !x.deleted && !x.byDy && x.t >= since && inside(w, x.t));
    const loadsAfter = loads.filter((l) => pageT(l) > w.at && inside(w, pageT(l))).length;
    return { removed, rewrites, loadsAfter };
  };
  // The latest withdrawal that shows something, else the latest.
  const decisive = [...withdrawals].reverse().find((w) => { const o = outcome(w); return o.removed || o.loadsAfter > 0; });
  const withdrawal = decisive ?? withdrawals.at(-1) ?? null;
  const removedAfterOptOut = withdrawal && withdrawal.until === null ? outcome(withdrawal).removed ?? undefined : undefined;

  // ---- _dyid_server checks --------------------------------------------------------------------
  const checks: Check[] = [];
  const PRESENT = 'On the device';
  const lastRan = [...loads].reverse().find((l) => seenLoad(l.group) && dyNoConsent(l.group) !== null);
  const lastOptedOut = !!lastRan && dyNoConsent(lastRan.group) === true;
  if (!dyidServer) {
    checks.push(
      removedAfterOptOut
        ? check('identity.present', PRESENT, 'na', 'Removed after the visitor opted out')
        : dyid
          ? check('identity.present', PRESENT, 'differs', "_dyid_server isn't set on this site", FIX_SET)
          : har
            ? check('identity.present', PRESENT, 'unknown', 'No DY cookie was sent or set in this HAR. Chrome saves a HAR without cookies unless “Allow to generate HAR with sensitive data” is on in DevTools’ settings (Preferences, Network).')
            : check('identity.present', PRESENT, 'unknown', `Neither _dyid nor _dyid_server is set yet${lastOptedOut ? '. DY’s script started the last page load with noConsent=true, so it stores no ID until it’s told the visitor consented' : ''}`),
    );
  } else {
    checks.push(
      match === null
        ? check('identity.match', 'Same value as _dyid', 'unknown', 'There is no _dyid to compare with.')
        : match
          ? check('identity.match', 'Same value as _dyid', 'ok', 'Match')
          : check('identity.match', 'Same value as _dyid', 'differs', 'Different values, so one visitor has two IDs', 'Copy the value unchanged'),
    );

    const sets = serverSets.filter((x) => !x.deleted);
    const scripted = sets.filter((x) => x.how === 'script');
    const served = sets.filter((x) => x.how === 'server');
    const BY = 'Set by the server';
    if (served.length) {
      // A site that calls Choose in the browser also writes back the _dyid_server it returns, as
      // DY's API guidance asks: that's on top of the server's own Set-Cookie, not instead of it.
      const s = served.at(-1)!;
      const load = loads[s.load];
      const fromPage = load?.group.page && s.by.split('#')[0] === load.group.page.url.split('#')[0];
      const also = scripted.at(-1);
      checks.push({ ...check('identity.server', BY, 'ok', `Set-Cookie${fromPage ? '' : ` from ${pathOf(s.by)}`}${at(s.at)}${also ? `. Also written ${also.by}${at(also.at)}` : ''}`), value: 'Set-Cookie' });
    } else if (scripted.length) {
      const s = scripted.at(-1)!;
      checks.push({ ...check('identity.server', BY, 'differs', `Written ${s.by}${at(s.at)}, not by a Set-Cookie header`, "Set it in the server's Set-Cookie header"), value: 'A script' });
    } else if (sets.length && har) {
      checks.push(check('identity.server', BY, 'unknown', 'Seen in a request’s Cookie header, but no Set-Cookie for it is in this HAR. A script set it (a HAR doesn’t show those), or it was set before the HAR began.'));
    } else if (sets.length) {
      checks.push(check('identity.server', BY, 'unknown', 'It changed, but no Set-Cookie header or script write was seen'));
    } else {
      checks.push(check('identity.server', BY, 'unknown', "Not set while watching. Clear the site's cookies and reload to see who sets it"));
    }

    const EXP = 'Expiry about 1 year';
    const life = lifeSetWith('_dyid_server', dyidServer.value, log, serverSets);
    const left = dyidServer.expires === null ? null : dyidServer.expires - now;
    if (dyidServer.unknown && life === undefined) {
      checks.push(check('identity.expiry', EXP, 'unknown', `${ONLY_SENT} expiry.`));
    } else if (dyidServer.expires === null || life === null) {
      checks.push(check('identity.expiry', EXP, 'differs', 'A session cookie, so it goes when the browser closes', 'Use a max-age of about 1 year'));
    } else if (life !== undefined) {
      checks.push(life >= YEAR_MIN_MS
        ? check('identity.expiry', EXP, 'ok', lifeLabel(life))
        : check('identity.expiry', EXP, 'differs', `${lifeLabel(life)}, well under a year`, 'Use a max-age of about 1 year'));
    } else if (left !== null && left >= YEAR_MIN_MS) {
      checks.push(check('identity.expiry', EXP, 'ok', `${lifeLabel(left)} left`));
    } else {
      checks.push(check('identity.expiry', EXP, 'unknown', `${lifeLabel(left ?? 0)} left. It was set before watching began, so the life it was set with isn't known`));
    }

    const SCOPE = 'Domain and path';
    const domain = dyidServer.domain;
    const hostOnly = !domain.startsWith('.');
    const bare = domain.replace(/^\./, '');
    const local = !!site && isIpOrLocal(site);
    const copies = cookies.filter((c) => c.name === '_dyid_server').map((c) => c.domain);
    const where = `${hostOnly ? `${domain} only` : domain}, path ${dyidServer.path}`;
    if (dyidServer.unknown) {
      checks.push(check('identity.scope', SCOPE, 'unknown', `${ONLY_SENT} domain or path.`));
    } else if (!local && site && (hostOnly || bare !== site)) {
      checks.push(check('identity.scope', SCOPE, 'differs',
        `${where}, so other subdomains${hostOnly ? '' : ` of ${site}`} can't read it${copies.length > 1 ? `. Two copies: ${list(copies)}` : ''}`,
        'Set Domain to the root domain, such as .example.com, and Path to /'));
    } else if (dyidServer.path !== '/') {
      checks.push(check('identity.scope', SCOPE, 'differs', `${where}, so other pages can't read it`, 'Set Domain to the root domain, such as .example.com, and Path to /'));
    } else {
      checks.push(check('identity.scope', SCOPE, site ? 'ok' : 'unknown', where));
    }

    checks.push(dyidServer.unknown
      ? check('identity.secure', 'Secure', 'unknown', `${ONLY_SENT} Secure flag.`)
      : dyidServer.secure
        ? check('identity.secure', 'Secure', 'ok', 'Yes')
        : check('identity.secure', 'Secure', 'differs', 'No', 'Add Secure to the Set-Cookie header'));

    // A page request that a link on another site started leaves out SameSite=Strict cookies, so
    // a server reading _dyid_server for Choose can't on those landings, nor renew it.
    const SAME = 'Sent when visitors arrive from other sites';
    const mode = dyidServer.unknown ? null : sameSiteText(serverRaw!.sameSite ?? '');
    const dyMode = dyidRaw ? sameSiteText(dyidRaw.sameSite ?? '') : null;
    if (mode === 'Strict') {
      const without = arrivalsWithout(log, loads, site);
      const seen = without[0];
      const example = seen ? `: the request for ${seen.path} came from ${seen.from ?? 'another site'} without it` : '';
      checks.push(check('identity.same-site', SAME, 'differs',
        `SameSite=Strict, so page requests started from another site (a link in an ad, an email or a search result) leave it out${example}${without.length > 1 ? ` (${without.length} page loads like this)` : ''}. On those landings the server can’t read it for Choose${dyMode && dyMode !== 'Strict' ? `. _dyid is ${dyMode.startsWith('not set') ? 'without SameSite' : `SameSite=${dyMode}`}` : ''}.`,
        FIX_SAME_SITE));
    } else if (mode) {
      checks.push(check('identity.same-site', SAME, 'ok', mode.startsWith('not set') ? `SameSite ${mode}` : `SameSite=${mode}`));
    } else {
      checks.push(check('identity.same-site', SAME, 'unknown', dyidServer.unknown ? `${ONLY_SENT} SameSite.` : 'The log didn’t record its SameSite.'));
    }

    // Every load where there was an ID to copy: the page request sent one, or one was set.
    const EVERY = 'Set on every load';
    const eligible = loads.filter((l) => {
      const sent = l.group.page?.sentDyCookies ?? [];
      return sent.includes('_dyid') || sent.includes('_dyid_server') || sets.some((x) => x.load === l.index);
    });
    // A HAR shows Set-Cookie headers but not a script writing the cookie, so only the server's
    // sets count there, and a load without one may still have been renewed by a script.
    const setOn = eligible.filter((l) => sets.some((x) => x.load === l.index && (!har || x.how === 'server')));
    // When every renewal came from one call that isn't the page itself (such as a site's own
    // recommendations call), say so: that call, not the page response, is what renews it.
    const renewals = sets.filter((x) => setOn.some((l) => l.index === x.load));
    const notPage = (x: SetEvent) => x.how === 'server' && loads[x.load]?.group.page && x.by.split('#')[0] !== loads[x.load].group.page!.url.split('#')[0];
    const callOf = (url: string) => {
      try {
        const u = new URL(url);
        return u.search.length > 1 ? u.search.slice(1) : u.pathname;
      } catch {
        return url;
      }
    };
    const onlyCall = renewals.length && renewals.every(notPage) && new Set(renewals.map((x) => callOf(x.by))).size === 1 ? callOf(renewals[0].by) : null;
    const missedN = eligible.length - setOn.length;
    const onlyText = onlyCall
      ? `. Only the site’s ${onlyCall} call set it, never a page response, so on the other ${missedN} ${missedN === 1 ? 'load' : 'loads'} its year never restarts`
      : null;
    const marks = eligible.map((l) => ({ t: l.group.page?.t ?? 0, url: l.group.page?.url ?? '', ok: setOn.includes(l) }));
    const counted = (c: Check): Check => (eligible.length ? { ...c, value: `${setOn.length} of ${eligible.length}`, loads: marks } : c);
    checks.push(counted(
      !eligible.length
        ? check('identity.every-load', EVERY, 'unknown', har ? 'No page load in this HAR sent or set an ID.' : 'No full page load seen yet')
        : har && setOn.length < eligible.length
          ? check('identity.every-load', EVERY, 'unknown',
            `A Set-Cookie for it on ${setOn.length} of ${plural(eligible.length, 'load')}${renewText(eligible.filter((l) => !setOn.includes(l)), setOn.length)}. A HAR doesn’t show a script writing it, which may have renewed it on the others.`)
        : setOn.length === eligible.length
          ? check('identity.every-load', EVERY, 'ok', `${setOn.length} of ${plural(eligible.length, 'load')}`)
          : check('identity.every-load', EVERY, 'differs', `${setOn.length} of ${plural(eligible.length, 'load')}${onlyText ?? renewText(eligible.filter((l) => !setOn.includes(l)), setOn.length)}`,
            'Send it in a Set-Cookie header on every page load, from the page response or another call to the site'),
    ));
  }

  // ---- Removed on opt-out ---------------------------------------------------------------------
  const OPT = 'Removed on opt-out';
  if (har) {
    checks.push(check('identity.opt-out', OPT, 'unknown', `${HAR_ONLY} So it can’t show the visitor opting out.`));
  } else if (!withdrawal || (!dyidServer && !removedAfterOptOut && !outcome(withdrawal).removed)) {
    checks.push(check('identity.opt-out', OPT, 'unknown', 'Not tested yet'));
  } else {
    const { removed, rewrites, loadsAfter } = outcome(withdrawal);
    const back = withdrawal.until !== null ? `. Consent was given again ${Math.max(1, Math.round((withdrawal.until - withdrawal.at) / 1000)).toLocaleString('en-GB')} s later` : '';
    const rewrite = rewrites.find((x) => !removed || x.t < removed.t) ?? null;
    const byText = (x: SetEvent) => (x.how === 'server' ? 'by Set-Cookie' : x.how === 'script' ? x.by : 'by something the log didn’t see');
    const after = removed ? rewrites.find((x) => x.t > removed.t) ?? null : null;
    if (removed && !after && !rewrite) {
      checks.push(check('identity.opt-out', OPT, 'ok', `Removed${removed.how === 'server' ? ' by Set-Cookie' : removed.how === 'script' ? ` ${removed.by}` : ''}${at(removed.at)}${back}`));
    } else if (rewrite) {
      const then = removed
        ? `; then removed${removed.how === 'script' ? ` ${removed.by}` : removed.how === 'server' ? ' by Set-Cookie' : ''}${at(removed.at)}`
        : loadsAfter ? `, and still there ${plural(loadsAfter, 'page load')} after opting out` : '';
      checks.push(check('identity.opt-out', OPT, 'differs',
        `Written again ${byText(rewrite)}${at(rewrite.at)} on the first load after opting out${rewrite.t < withdrawal.at ? ', before the page set accepted to false' : ', while accepted was false'}${then}${back}`,
        removed ? 'Write _dyid_server only once the visitor’s consent is known: not before the consent value is set on the page' : 'Expire _dyid_server when consent is withdrawn, and write it only while consent is given'));
    } else if (after) {
      checks.push(check('identity.opt-out', OPT, 'differs', `Removed${at(removed!.at)}, then written again ${byText(after)}${at(after.at)} while consent was still withdrawn${back}`,
        "Expire _dyid_server when consent is withdrawn, and don't write it again until consent is given"));
    } else if (loadsAfter) {
      checks.push(check('identity.opt-out', OPT, 'differs', `Still there ${plural(loadsAfter, 'page load')} after opting out${back}`,
        "Expire _dyid_server when consent is withdrawn. The QA journey's consent step tests this"));
    } else {
      checks.push(check('identity.opt-out', OPT, 'unknown', 'Opted out: load another page to see if it goes'));
    }
  }

  // ---- Consent --------------------------------------------------------------------------------
  const used = allSteps.length > 0;
  // _dyid through the visit: judged here first, so consent.timing doesn't repeat its finding (R13).
  const stable = har ? null : stableCheck(log, groups, allSteps, events);
  const consentChecks: Check[] = [];
  const latest = allSteps.at(-1);
  if (har) {
    // The page's HTML may show an inline script setting it, but not its value or when it ran.
    const heads = loads.map((l) => htmlHeadOf(l.group)).filter((h): h is NonNullable<typeof h> => !!h);
    const inHtml = heads.some((h) => h.consent !== null);
    consentChecks.push(check('consent.value', 'Has a true or false value', 'unknown',
      `${HAR_ONLY} So DY.userActiveConsent can’t be read.${inHtml ? ' The page’s HTML sets it in an inline script.' : ''}`));
  } else if (used) {
    const value = latest!.value;
    const VALUE = 'Has a true or false value';
    consentChecks.push(accepted(value) === null
      ? check('consent.value', VALUE, 'differs', `It is ${short(value)}, with no true or false accepted`, 'Set it above the DY scripts, from the choice the consent tool has stored')
      : check('consent.value', VALUE, 'ok', `accepted is ${accepted(value)}`));

    // Set before api_static.js runs, on each load where api_static.js ran.
    const TIMING = 'Set before api_static.js runs';
    const timed = loads.map((l) => {
      const ran = scriptRanAt(l.group, 'api_static.js');
      if (ran === null) return null;
      const steps = consentSteps(l.group);
      const first = steps.find((x) => x.byPage && x.accepted !== null);
      const set = first ? first.at : null;
      // The value DY started with didn't last: it changed once DY's script had run.
      const changed = first ? steps.find((x) => x.afterStatic && x.accepted !== null && x.accepted !== first.accepted) ?? null : null;
      return { ran, set, changed };
    }).filter((x): x is { ran: number; set: number | null; changed: ConsentStep | null } => !!x);
    const late = timed.filter((x) => x.set === null || x.set > x.ran);
    const last = timed.at(-1);
    const changedOn = timed.filter((x) => x.changed);
    const lastChange = changedOn.at(-1)?.changed;
    // A page turning consent false and back by itself is identity.stable's finding, with its own
    // ticket: consent.timing doesn't say it again (R13, 0.7.54).
    const flipOwned = stable?.status === 'differs' && lastChange?.accepted === false && /back to true/.test(stable.detail);
    const then = lastChange && !flipOwned
      ? ` ${changedOn.length === timed.length ? (timed.length > 1 ? 'On every load it' : 'It') : `On ${changedOn.length} of ${timed.length} loads it`} then changed to ${lastChange.accepted} after api_static.js ran${changedOn.length > 1 ? ` (${lastChange.how === 'seen' ? 'seen ' : ''}at ${formatMs(lastChange.at)} on the last)` : `, ${lastChange.how === 'seen' ? 'seen ' : ''}at ${formatMs(lastChange.at)}`}.`
      : '';
    consentChecks.push(
      !timed.length
        ? check('consent.timing', TIMING, 'unknown', "api_static.js hasn't run on a watched page yet.")
        // No true or false at all: consent.value already says so, so the timing can't be judged (R13).
        : late.length && accepted(value) === null && timed.every((x) => x.set === null)
          ? check('consent.timing', TIMING, 'unknown', 'No true or false value to time yet: see “Has a true or false value”.')
        : late.length
          ? check('consent.timing', TIMING, 'differs',
            `${late.every((x) => x.set === null) && allSteps.some((x) => x.accepted === null) ? 'No true or false accepted' : 'Not set'} before api_static.js ran on ${late.length} of ${plural(timed.length, 'load')}${late.at(-1)!.set !== null ? `: set at ${formatMs(late.at(-1)!.set!)}, after it ran at ${formatMs(late.at(-1)!.ran)}` : ''}.${then}`,
            'Set it above the DY scripts, from the choice the consent tool has stored')
          : check('consent.timing', TIMING, 'ok', `Set at ${formatMs(last!.set!)}, before api_static.js ran at ${formatMs(last!.ran)}${timed.length > 1 ? `, on all ${timed.length} loads` : ''}.${then}`),
    );

    // DY cookies written while the visitor had not accepted. _dycnst may hold the choice itself.
    const WAIT = 'DY cookies wait for consent';
    // The value at time t, or null when unknown: before any value, or while a change the watcher
    // found by looking may already have happened.
    const stateAt = (t: number): boolean | null => {
      let a: boolean | null = null;
      for (const x of allSteps) {
        if (x.t <= t) {
          a = x.accepted;
          continue;
        }
        if (x.since !== undefined && x.since < t) return null;
        break;
      }
      return a;
    };
    const written = events.filter((x) => !x.deleted && x.how !== 'unknown' && x.name !== '_dycnst' && stateAt(x.t) === false);
    // A consent tool can tell DY's script of the visitor's choice a moment before it updates the
    // page's value (seen on a live site: DY wrote its cookies 2 ms before accepted turned true, a
    // second after its script ran). Such a write came with the consent. Writes as DY's script
    // starts don't wait for anything, so they still count against it.
    const trueAfter = (t: number) => allSteps.find((x) => x.t >= t && x.t - t <= CONSENT_GRACE_MS && x.accepted === true) ?? null;
    const startup = (x: SetEvent): boolean => {
      const l = loads.find((y) => y.index === x.load);
      const ran = l ? scriptRanAt(l.group, 'api_static.js') : null;
      return ran === null || x.at === null || x.at - ran < STARTUP_MS;
    };
    // A server can't see the page's value: one that set a cookie a moment before the page's consent
    // tool turned it true (such as a response to a request the page sent as it loaded, while the
    // tool still read the visitor's stored choice) answered a visitor who had consented.
    const came = (x: SetEvent) => (x.how === 'server' || !startup(x)) && !!trueAfter(x.t);
    const early = written.filter((x) => !came(x));
    const withConsent = written.filter(came);
    const byServer = [...new Set(early.filter((x) => x.how === 'server').map((x) => x.name))];
    const byScript = [...new Set(early.filter((x) => x.how === 'script').map((x) => x.name))];
    const judged = events.some((x) => !x.deleted && x.how !== 'unknown' && stateAt(x.t) !== null);
    const gapOf = (list: SetEvent[]) => (list.length ? Math.max(0, Math.round(trueAfter(list[0].t)!.t - list[0].t)) : 0);
    const scriptsWithConsent = withConsent.filter((x) => x.how === 'script');
    consentChecks.push(
      byServer.length
        ? check('consent.wait', WAIT, 'differs', `The server set ${list(byServer)} while accepted was false.`, 'Write _dyid_server only after consent')
        : byScript.length
          ? check('consent.wait', WAIT, 'differs', `${early.some((x) => x.byDy) ? "DY's script" : 'A script'} wrote ${list(byScript)} while accepted was false.`,
            "Check Active Cookie Consent is on for this section in DY's admin: DY ignores this value until it is")
          : scriptsWithConsent.length
            ? check('consent.wait', WAIT, 'ok',
              `${scriptsWithConsent.some((x) => x.byDy) ? "DY's script" : 'A script'} wrote ${list([...new Set(scriptsWithConsent.map((x) => x.name))])} ${gapOf(scriptsWithConsent)} ms before accepted turned true, so with the visitor's consent (a consent tool can tell DY's script before it updates the page's value). None were written while it was false before that.`)
            : withConsent.length
              ? check('consent.wait', WAIT, 'ok',
                `The server set ${list([...new Set(withConsent.map((x) => x.name))])} ${gapOf(withConsent)} ms before accepted turned true, while the page's consent tool was still reading the visitor's choice, so with their consent. None were written while it was false before that.`)
            : judged
              ? check('consent.wait', WAIT, 'ok', 'DY cookies were written after consent.')
              : check('consent.wait', WAIT, 'unknown', 'No DY cookie write to judge yet.'),
    );
  }

  // Accepting the site's consent banner must reach DY: accepted turns true on that page (DY's docs:
  // update it whenever consent changes), and later loads start with it. A site can show its banner,
  // store the choice and never tell DY, which then keeps the visitor opted out.
  const accept = har ? null : acceptCheck(log, loads, allSteps, now, !!dyid);
  // Opting out in the banner must reach DY on that page too (N11): the same row, one banner finding.
  const banner = bannerCheck(accept, har ? null : withdrawCheck(log, loads, allSteps, now));
  if (banner) {
    // It leads: it says why the other consent rows differ.
    if (banner.status === 'differs') consentChecks.unshift(banner);
    else consentChecks.push(banner);
  }

  // ---- Other DY storage -----------------------------------------------------------------------
  const storage: StorageRow[] = [];
  for (const c of cookies) {
    if (c.name === '_dyid' || c.name === '_dyid_server') continue;
    storage.push({ name: c.name, where: 'cookie', expires: c.unknown ? 'not in the HAR' : c.session || !c.expirationDate ? 'session' : lifeLabel(c.expirationDate * 1000 - now) });
  }
  // The latest look at the page's storage: at each load, and again two seconds later.
  const lastLook = log.filter((e): e is NoteEntry => e.k === 'note' && (e.kind === 'load' || e.kind === 'storage') && !!dataOf(e.data).storage).sort((a, b) => a.t - b.t).at(-1);
  const kept = dataOf(dataOf(lastLook?.data).storage);
  // DY keeps _dyid in local storage too: show it with the cookie, not with the rest.
  const local: IdentityReport['local'] = {};
  const localNames = Array.isArray(kept.local) ? kept.local.map(String) : [];
  const localIds = dataOf(kept.ids);
  for (const [name, cookie] of [['_dyid', dyid], ['_dyid_server', dyidServer]] as const) {
    const raw = typeof localIds[name] === 'string' ? (localIds[name] as string) : null;
    if (raw === null && !localNames.includes(name)) continue;
    const value = raw === null ? null : idIn(raw);
    local[name] = { value, same: value === null || !cookie?.value ? null : value === cookie.value || raw!.includes(cookie.value) };
  }
  for (const [key, where, expires] of [['local', 'local storage', 'none'], ['session', 'session storage', 'tab close']] as const) {
    const names = kept[key];
    if (!Array.isArray(names)) continue;
    for (const name of names) {
      if (key === 'local' && (name === '_dyid' || name === '_dyid_server')) continue;
      storage.push({ name: String(name), where, expires });
    }
  }
  storage.sort((a, b) => a.where.localeCompare(b.where) || a.name.localeCompare(b.name));

  if (stable) checks.push(stable);
  // _dyjsession's life, whoever writes it (N14, 0.7.56).
  const sessionLife = har ? null : sessionLifeCheck(log, groups, events);
  if (sessionLife) checks.push(sessionLife);

  return {
    site,
    dyid,
    dyidServer,
    dyidBy: whoSet(events, '_dyid', har),
    dyidServerBy: whoSet(events, '_dyid_server', har),
    match,
    loads: loads.length,
    har,
    serverSets,
    checks,
    consent: {
      used,
      value: latest?.value,
      by: latest?.by ?? null,
      steps: consentLoads.at(-1) ?? [],
      checks: consentChecks,
      accept,
    },
    local,
    storage,
    now,
    cookiesUnread: !har && cookiesUnread(log),
    ...(removedAfterOptOut ? { removedAt: removedAfterOptOut.t } : {}),
  };
}

function short(v: unknown): string {
  try {
    const text = JSON.stringify(v) ?? String(v);
    return text.length > 60 ? `${text.slice(0, 57)}…` : text;
  } catch {
    return String(v);
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** The visitor's _dyid at a moment, for filtering DY's logs, and what explains it missing. */
export interface VisitorDyid {
  /** The _dyid cookie's value from the tab's own cookie store: at that moment, else the first set after it. */
  dyid: string | null;
  /** The section has Active Cookie Consent on (DYO.sectionFeatures.ACTIVE_CONSENT); null when not read. */
  activeConsent: boolean | null;
  /** DY.userActiveConsent's accepted at that moment; null when the page hadn't set it. */
  accepted: boolean | null;
  /** The tool has no read of the site's cookies it can trust: none at all, or Chrome's newest came back empty. */
  unread: boolean;
}

/**
 * The visitor's _dyid at a moment, from the cookies (Oscar, 2026-12-14: the dyid to filter DY's logs
 * by is the _dyid cookie, not what API calls sent). The cookies are the tab's own store, so an
 * incognito tab reads its own; a read from another store is left out (blindCookieReads). No _dyid is
 * expected only when Active Cookie Consent is on and the visitor hasn't consented.
 */
export function visitorDyidAt(log: LogEntry[], t: number): VisitorDyid {
  const before = log.filter((e) => e.t <= t);
  let dyid = pick(currentCookies(before), '_dyid')?.value ?? null;
  if (!dyid) {
    // Set after the moment (consent given later, say): the first value it took.
    const blind = blindCookieReads(log);
    const later = [...log]
      .filter((e) => e.t > t)
      .sort((a, b) => a.t - b.t)
      .find((e) => (e.k === 'cookie-change' && !e.removed && e.cookie.name === '_dyid') || (e.k === 'cookies' && !blind.has(e.t) && e.cookies.some((c) => c.name === '_dyid')));
    dyid = later?.k === 'cookie-change' ? later.cookie.value : later?.k === 'cookies' ? pick(later.cookies, '_dyid')?.value ?? null : null;
  }
  const flags = log
    .filter((e): e is NoteEntry => e.k === 'note' && (e.kind === 'objects' || e.kind === 'load'))
    .map((n) => dataOf(n.data).activeConsent)
    .filter((x): x is boolean => typeof x === 'boolean');
  const consent = before.filter(isConsentNote).sort((a, b) => a.t - b.t).at(-1);
  const read = log.some((e) => e.k === 'cookies' || e.k === 'cookie-change');
  return {
    dyid: dyid || null,
    // A section setting: any page that read it on says it's on.
    activeConsent: flags.length ? flags.includes(true) : null,
    accepted: consent ? accepted(dataOf(consent.data).value) : null,
    unread: !read || cookiesUnread(log),
  };
}

/** Why the visitor has no _dyid to filter by. Expected only with Active Cookie Consent on and no consent. */
export function noDyidText(v: VisitorDyid): { status: 'unknown' | 'na' | 'differs'; text: string } {
  if (v.unread) return { status: 'unknown', text: 'The tool couldn’t read this site’s cookies, so it has no _dyid to filter by. Reload the page, then look again.' };
  if (v.accepted !== true && v.activeConsent === true)
    return { status: 'na', text: 'No _dyid: expected, as Active Cookie Consent is on and the visitor hasn’t consented. Look by the time instead.' };
  if (v.accepted === false && v.activeConsent === null)
    return { status: 'unknown', text: 'No _dyid. The visitor hasn’t consented, which explains it only if Active Cookie Consent is on (DYO.sectionFeatures.ACTIVE_CONSENT wasn’t read).' };
  const why = v.activeConsent === false ? 'Active Cookie Consent is off' : v.accepted === true ? 'the visitor consented' : 'nothing says the visitor withheld consent';
  return { status: 'differs', text: `No _dyid cookie, though ${why}: DY’s script sets _dyid on the first page view, so DY can’t tie this visitor’s calls together. Check DY’s script ran and nothing removes the cookie.` };
}

/** How long after an accept click DY may still be told on the same page, before it counts as missed. */
export const ACCEPT_WAIT_MS = 10_000;

/**
 * The visitor accepted everything in the site's consent banner while DY.userActiveConsent wasn't
 * true: was DY told? On that page (accepted turned true), and on the loads after it (accepted true,
 * or DY's own request without noConsent). Null when the log has no such click.
 */
function acceptCheck(log: LogEntry[], loads: Load[], allSteps: ConsentStep[], now: number, hasDyid: boolean): Check | null {
  const LABEL = BANNER_LABEL;
  const stateAt = (t: number) => allSteps.filter((x) => x.t <= t).at(-1)?.accepted ?? null;
  const seen = loads.filter((l) => seenLoad(l.group));
  // DY treats a load as not consented when its script said so, or the page never said true.
  const optedOut = (g: PageGroup) => dyNoConsent(g) === true;
  const clicks = log.filter((e): e is NoteEntry => e.k === 'note' && isAcceptClick(e)).sort((a, b) => a.t - b.t)
    .filter((n) => stateAt(n.t) !== true);
  // Only where consent is in play: the page set a value, or DY started a load without consent.
  if (!clicks.length || (!allSteps.length && !seen.some((l) => optedOut(l.group)))) return null;
  const click = clicks.at(-1)!;
  const clickLoad = [...seen].reverse().find((l) => (l.group.page?.t ?? Infinity) <= click.t) ?? null;
  const next = seen.find((l) => (l.group.page?.t ?? 0) > click.t) ?? null;
  const pageEnd = next?.group.page?.t ?? Infinity;
  const toldOnPage = allSteps.find((x) => x.accepted === true && x.t >= click.t - CONSENT_GRACE_MS && x.t < pageEnd) ?? null;
  const rel = clickLoad ? clockOf(clickLoad.group).rel : null;
  const path = (g: PageGroup | undefined) => {
    try {
      return new URL(g?.page?.url ?? '').pathname;
    } catch {
      return 'the page';
    }
  };
  const cmp = cmpOf(click);
  const what = `You clicked “${clickLabel(click)}” in the ${cmp ? `${cmp} ` : ''}consent banner${rel ? ` at ${formatMs(rel(click.t))} on ${path(clickLoad!.group)}` : ''}`;
  if (toldOnPage) {
    const how = toldOnPage.how === 'dyo' ? 'through DYO.ActiveConsent.updateConsentAcceptedStatus' : 'DY.userActiveConsent turned accepted: true';
    return check('consent.accept', LABEL, 'ok', `${what}; ${how} ${Math.max(0, Math.round(toldOnPage.t - click.t)).toLocaleString('en-GB')} ms later.`);
  }
  // What the page said instead, after the click.
  const after = allSteps.filter((x) => x.t >= click.t).at(-1) ?? allSteps.filter((x) => x.t < click.t).at(-1) ?? null;
  const stayed = !after ? 'DY.userActiveConsent was never set' : after.accepted === false ? 'DY.userActiveConsent stayed accepted: false' : `DY.userActiveConsent stayed ${short(after.value)}, with no accepted: true`;
  const notCalled = 'and DYO.ActiveConsent wasn’t told either';
  const FIX = `In the ${cmp ? `${cmp} ` : 'consent tool’s '}accept callback, set DY.userActiveConsent = { accepted: true }; on every later page, set it from the stored choice above the DY scripts`;
  const later = seen.filter((l) => (l.group.page?.t ?? 0) > click.t && (scriptRanAt(l.group, 'api_static.js') !== null || dyNoConsent(l.group) !== null));
  if (!later.length) {
    if (now - click.t < ACCEPT_WAIT_MS) return check('consent.accept', LABEL, 'unknown', `${what}. Waiting up to 10 s for DY to be told.`);
    return check('consent.accept', LABEL, 'differs', `${what}, but DY wasn’t told on that page: ${stayed}, ${notCalled}. Load another page to see whether it starts with the stored choice.`, FIX);
  }
  const told = (l: Load) => dyNoConsent(l.group) === false || consentSteps(l.group).some((x) => x.accepted === true);
  const first = later.find(told);
  if (first) {
    const n = later.indexOf(first);
    return check('consent.accept', LABEL, 'differs',
      `${what}, but DY wasn’t told on that page: ${stayed}, ${notCalled}. DY was told ${n === 0 ? 'only on the next page load' : `only ${n + 1} page loads later`}, so it counted nothing in between.`,
      'In the consent tool’s accept callback, set DY.userActiveConsent = { accepted: true } at once, as DY’s docs ask whenever consent changes');
  }
  const out = later.filter((l) => optedOut(l.group)).length;
  const views = later.reduce((n, l) => n + pageViews(l.group).length, 0);
  const evidence = out
    ? ` On ${out === later.length ? (later.length === 1 ? 'the page load' : `all ${later.length} page loads`) : `${out} of ${later.length} page loads`} after, DY’s own request still said noConsent=true, so DY kept the visitor opted out${!hasDyid && !views ? ': no _dyid, no page views' : !views ? ': no page views' : ''}.`
    : ` On the ${later.length === 1 ? 'page load' : `${later.length} page loads`} after, accepted never turned true.`;
  return check('consent.accept', LABEL, 'differs', `${what}, but DY was never told: ${stayed}, ${notCalled}.${evidence}`, FIX);
}

/** The banner row's label: Accept and opt-out are one finding about the banner (N11). */
export const BANNER_LABEL = 'Banner choices reach DY on the same page';

/** A banner button that saves the visitor's choices or turns optional cookies down. */
const SAVE_WORDS = /reject|decline|refuse|deny|essential|necessary|\bonly\b|confirm|\bsave\b|set preferences|my choices|selection|ablehn|notwendig|speichern|auswahl|bestätig|refuser|enregistrer|rechaz|guardar|rifiut|salva|weiger|opslaan/i;
/** A button that turns optional cookies down by itself. */
const REFUSE_WORDS = /reject|decline|refuse|deny|essential|necessary|\bonly\b|ablehn|notwendig|refuser|rechaz|rifiut|weiger/i;

/**
 * The visitor withdrew consent in the site's banner while DY.userActiveConsent was true: was DY told
 * accepted: false on that same page? DY's docs ask for an update whenever consent changes; until it
 * comes, DY keeps its cookies and keeps counting the visitor. A withdrawal is a refusal button, or a
 * saved choice whose switches all ended off, or a saved choice after which DY did get false. Null
 * when the log has no such click.
 */
function withdrawCheck(log: LogEntry[], loads: Load[], allSteps: ConsentStep[], now: number): Check | null {
  const stateAt = (t: number) => allSteps.filter((x) => x.t <= t).at(-1)?.accepted ?? null;
  const notes = log.filter((e): e is NoteEntry => e.k === 'note' && (e.kind === 'user-click' || e.kind === 'user-choice')).sort((a, b) => a.t - b.t);
  const saves = notes.filter((n) => n.kind === 'user-click' && CONSENT_UI.test(clickText(n)) && !isAcceptClick(n)
    && SAVE_WORDS.test(clickLabel(n)) && stateAt(n.t) === true);
  if (!saves.length) return null;
  const click = saves.at(-1)!;
  // The banner's switches the visitor changed before saving, by their final state: those turned after
  // the first banner click of the minute before (the click that opened its settings), on that page.
  // A switch's own name needn't say "cookie" (OneTrust's are ot-group-id-C0002).
  const opened = notes.find((x) => x.kind === 'user-click' && x.url === click.url && x.t <= click.t && click.t - x.t <= 60_000 && CONSENT_UI.test(clickText(x)))?.t ?? click.t;
  const switches = new Map<string, boolean>();
  for (const n of notes.filter((x) => x.kind === 'user-choice' && x.t >= opened && x.t <= click.t && x.url === click.url)) {
    const d = clickTargetOf(n);
    const attrs = dataOf(d.attrs);
    if (typeof d.checked !== 'boolean') continue;
    switches.set(String(attrs.name ?? attrs.id ?? d.selector ?? ''), d.checked);
  }
  const offs = [...switches.values()].filter((x) => !x).length;
  const refused = REFUSE_WORDS.test(clickLabel(click)) || (switches.size > 0 && offs === switches.size);
  const mixed = offs > 0 && offs < switches.size;
  // DY's answer: the first false after the click, before the visitor accepted again.
  const reaccept = notes.find((n) => n.t > click.t && isAcceptClick(n))?.t ?? Infinity;
  const told = allSteps.find((x) => x.accepted === false && x.t >= click.t - CONSENT_GRACE_MS && x.t < reaccept) ?? null;
  if (!refused && !told && !mixed) return null;
  const seen = loads.filter((l) => seenLoad(l.group));
  const clickLoad = [...seen].reverse().find((l) => (l.group.page?.t ?? Infinity) <= click.t) ?? null;
  const next = seen.find((l) => (l.group.page?.t ?? 0) > click.t) ?? null;
  const pageEnd = next?.group.page?.t ?? Infinity;
  const rel = clickLoad ? clockOf(clickLoad.group).rel : null;
  let path = 'the page';
  try {
    path = new URL(clickLoad?.group.page?.url ?? '').pathname;
  } catch { /* keeps "the page" */ }
  const cmp = cmpOf(click);
  const off = switches.size && offs ? `, with ${offs === switches.size ? (offs === 1 ? 'its group' : `all ${offs} groups you changed`) : `${offs} of ${switches.size} groups`} switched off` : '';
  const what = `You pressed “${clickLabel(click)}” in the ${cmp ? `${cmp} ` : ''}consent banner${rel ? ` at ${formatMs(rel(click.t))} on ${path}` : ''}${off}`;
  const FIX = `In the ${cmp ? `${cmp} ` : 'consent tool’s '}save callback${cmp === 'OneTrust' ? ' (the OneTrustGroupsUpdated event)' : ''}, set DY.userActiveConsent = { accepted: false } when DY’s group is switched off, the same way the Accept path passes true`;
  if (told && told.t < pageEnd) {
    const how = told.how === 'dyo' ? 'DY was told through DYO.ActiveConsent.updateConsentAcceptedStatus' : 'DY.userActiveConsent turned accepted: false';
    return check('consent.accept', BANNER_LABEL, 'ok', `${what}; ${how} ${Math.max(0, Math.round(told.t - click.t)).toLocaleString('en-GB')} ms later.`);
  }
  if (told) {
    // Told only once another page loaded: say how long DY kept going, and what it counted meanwhile.
    const counted = log.filter((e) => e.k === 'dy' && (e.kind === 'pageview' || e.kind === 'event') && e.t > click.t && e.t < told.t).length;
    const loadsAfter = seen.filter((l) => (l.group.page?.t ?? 0) > click.t && (l.group.page?.t ?? 0) <= told.t).length;
    return check('consent.accept', BANNER_LABEL, 'differs',
      `${what}, but DY wasn’t told on that page: DY.userActiveConsent stayed accepted: true. DY heard false only ${loadsAfter > 1 ? `${loadsAfter} page loads later` : 'on the next page load'}, ${(Math.round((told.t - click.t) / 100) / 10).toLocaleString('en-GB')} s later${counted ? `, and counted ${counted === 1 ? '1 request' : `${counted} requests`} in between` : ''}.`, FIX);
  }
  if (mixed && !refused) {
    return check('consent.accept', BANNER_LABEL, 'unknown', `${what}. DY.userActiveConsent stayed accepted: true; the tool can’t tell whether DY’s group was one of those switched off.`);
  }
  const later = seen.filter((l) => (l.group.page?.t ?? 0) > click.t && consentSteps(l.group).length);
  if (!later.length) {
    if (now - click.t < ACCEPT_WAIT_MS) return check('consent.accept', BANNER_LABEL, 'unknown', `${what}. Waiting up to 10 s for DY to be told.`);
    return check('consent.accept', BANNER_LABEL, 'differs', `${what}, but DY wasn’t told on that page: DY.userActiveConsent stayed accepted: true, so DY keeps its cookies and keeps counting the visitor. Load another page to see whether it starts with the stored choice.`, FIX);
  }
  return check('consent.accept', BANNER_LABEL, 'differs',
    `${what}, but DY was never told: DY.userActiveConsent stayed accepted: true on that page and on the ${later.length === 1 ? 'page load' : `${later.length} page loads`} after.`, FIX);
}

/** Accept and opt-out in one banner row: whichever differs leads, and each fix that's needed is kept. */
function bannerCheck(accept: Check | null, withdraw: Check | null): Check | null {
  const rank: Record<string, number> = { differs: 0, unknown: 1, ok: 2, na: 3 };
  const parts = [accept, withdraw].filter((c): c is Check => !!c).sort((a, b) => rank[a.status] - rank[b.status]);
  if (!parts.length) return null;
  const fixes = parts.filter((c) => c.status === 'differs' && c.fix).map((c) => c.fix!);
  return check('consent.accept', BANNER_LABEL, parts[0].status, parts.map((c) => c.detail).join(' '), fixes.length ? fixes.join('; and ') : undefined);
}
