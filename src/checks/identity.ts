// The Identity page: _dyid against _dyid_server, and consent timing. Cookies outlive page loads,
// so this reads the whole visit in the tab's log, not one page load.
// Rules: Oscar's identification write-up and the check catalogue (plan doc, tab 2); each fix is
// that catalogue's "Next step".

import { daysToExpiry, parseSetCookie } from '../shared/decode.ts';
import { isDyHost, isDyName } from '../shared/dy.ts';
import { groupByPage, type CookieInfo, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import { isIpOrLocal, siteOf } from '../shared/site.ts';
import { callerLabel, formatMs, hostText, lifeLabel } from '../shared/text.ts';
import { clockOf, isFullLoad, notesOf, scriptRanAt, setByPage } from './setup.ts';
import { check, dataOf, type Check } from './types.ts';

const DAY = 86_400_000;
/** About a year: DY's own responses use 31,556,926 seconds. Anything from 350 days counts. */
export const YEAR_MIN_MS = 350 * DAY;
/** A cookie change this close to a Set-Cookie or script write of the same value came from it. */
export const MATCH_WINDOW_MS = 2000;

const FIX_SET = 'Have the server copy _dyid into _dyid_server: 1-year expiry, Secure, whole domain, set again on every page load';

export interface IdCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  /** Milliseconds since the epoch, or null for a session cookie. */
  expires: number | null;
}

export type SetHow = 'server' | 'script' | 'unknown';

/** One time a cookie was set or removed, and by what. */
export interface SetEvent {
  name: string;
  t: number;
  how: SetHow;
  /** Index of the page load it happened in (full loads only), or -1 before the first one. */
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

export interface ConsentReport {
  /** DY.userActiveConsent was set on at least one page. */
  used: boolean;
  /** The latest value seen. */
  value: unknown;
  /** Who set it, such as "by an inline script (line 112)". */
  by: string | null;
  checks: Check[];
}

export interface IdentityReport {
  site: string | null;
  dyid: IdCookie | null;
  dyidServer: IdCookie | null;
  /** Who set each, in a few words, from what the log saw. */
  dyidBy: string | null;
  dyidServerBy: string | null;
  match: boolean | null;
  /** Full page loads in the log. */
  loads: number;
  /** Every time _dyid_server was set or removed. */
  serverSets: SetEvent[];
  /** _dyid_server checks, in the order of the Identity page's table. */
  checks: Check[];
  consent: ConsentReport;
  storage: StorageRow[];
  /** When the log ends: remaining lives count from here. */
  now: number;
}

interface Load {
  group: PageGroup;
  index: number;
}

/** The DY cookies on the site now: the latest snapshot, then every change after it. */
export function currentCookies(log: LogEntry[]): CookieInfo[] {
  const sorted = [...log].sort((a, b) => a.t - b.t);
  let snapAt = -1;
  for (let i = sorted.length - 1; i >= 0; i--) if (sorted[i].k === 'cookies') { snapAt = i; break; }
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
    const full = isFullLoad(group);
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
      lifeMs: deleted ? undefined : c.session || !c.expirationDate ? null : Math.round(c.expirationDate * 1000 - e.t),
    });
  }
  return events.sort((a, b) => a.t - b.t);
}

/** The life a cookie was set with, from the browser's own record of the change when it can. */
function lifeSetWith(name: string, value: string, log: LogEntry[], events: SetEvent[]): number | null | undefined {
  const changes = log.filter((e): e is Extract<LogEntry, { k: 'cookie-change' }> => e.k === 'cookie-change' && !e.removed && e.cookie.name === name && e.cookie.value === value);
  const last = changes.at(-1);
  if (last) return last.cookie.session || !last.cookie.expirationDate ? null : Math.round(last.cookie.expirationDate * 1000 - last.t);
  const set = events.filter((x) => x.name === name && !x.deleted && x.value === value).at(-1);
  return set?.lifeMs;
}

function whoSet(events: SetEvent[], name: string): string | null {
  const last = events.filter((x) => x.name === name && !x.deleted).at(-1);
  if (!last) return null;
  if (last.how === 'server') return "set by the site's server";
  if (last.how === 'script') return last.byDy ? "set by DY's script" : `written ${last.by}`;
  return 'set by something the log didn\'t see';
}

function consentValue(n: NoteEntry): unknown {
  return dataOf(n.data).value;
}

function accepted(v: unknown): boolean | null {
  const a = dataOf(v).accepted;
  return typeof a === 'boolean' ? a : null;
}

const at = (n: number | null) => (n === null ? '' : ` at ${formatMs(n)}`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

export function identityReport(log: LogEntry[]): IdentityReport {
  const groups = groupByPage(log);
  const loads: Load[] = [];
  for (const group of groups) if (isFullLoad(group)) loads.push({ group, index: loads.length });
  const now = log.reduce((m, e) => Math.max(m, e.t), 0);
  const lastPage = [...log].reverse().find((e) => e.k === 'page' || e.k === 'note');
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

  // A change from accepted to not accepted: the visitor withdrew consent.
  const consentNotes = log.filter((e): e is NoteEntry => e.k === 'note' && (e.kind === 'consent' || e.kind === 'consent-changed')).sort((a, b) => a.t - b.t);
  let withdrawnAt: number | null = null;
  let wasAccepted = false;
  for (const n of consentNotes) {
    const a = accepted(consentValue(n));
    if (a === true) wasAccepted = true;
    else if (a === false && wasAccepted && withdrawnAt === null) withdrawnAt = n.t;
  }
  const removedAfterOptOut = withdrawnAt === null ? undefined : serverSets.find((x) => x.deleted && x.t >= withdrawnAt!);

  // ---- _dyid_server checks --------------------------------------------------------------------
  const checks: Check[] = [];
  const PRESENT = 'On the device';
  if (!dyidServer) {
    checks.push(
      removedAfterOptOut
        ? check('identity.present', PRESENT, 'na', 'Removed after the visitor opted out')
        : dyid
          ? check('identity.present', PRESENT, 'differs', "_dyid_server isn't set on this site", FIX_SET)
          : check('identity.present', PRESENT, 'unknown', 'Neither _dyid nor _dyid_server is set yet'),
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
    if (scripted.length) {
      const s = scripted.at(-1)!;
      checks.push(check('identity.server', BY, 'differs', `Written ${s.by}${at(s.at)}, not by a Set-Cookie header`, "Set it in the server's Set-Cookie header"));
    } else if (served.length) {
      const s = served.at(-1)!;
      const load = loads[s.load];
      const fromPage = load?.group.page && s.by.split('#')[0] === load.group.page.url.split('#')[0];
      checks.push(check('identity.server', BY, 'ok', `Set-Cookie${fromPage ? '' : ` from ${pathOf(s.by)}`}${at(s.at)}`));
    } else if (sets.length) {
      checks.push(check('identity.server', BY, 'unknown', 'It changed, but no Set-Cookie header or script write was seen'));
    } else {
      checks.push(check('identity.server', BY, 'unknown', "Not set while watching. Clear the site's cookies and reload to see who sets it"));
    }

    const EXP = 'Expiry about 1 year';
    const life = lifeSetWith('_dyid_server', dyidServer.value, log, serverSets);
    const left = dyidServer.expires === null ? null : dyidServer.expires - now;
    if (dyidServer.expires === null || life === null) {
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
    if (!local && site && (hostOnly || bare !== site)) {
      checks.push(check('identity.scope', SCOPE, 'differs',
        `${where}, so other subdomains${hostOnly ? '' : ` of ${site}`} can't read it${copies.length > 1 ? `. Two copies: ${list(copies)}` : ''}`,
        'Set Domain to the root domain, such as .example.com, and Path to /'));
    } else if (dyidServer.path !== '/') {
      checks.push(check('identity.scope', SCOPE, 'differs', `${where}, so other pages can't read it`, 'Set Domain to the root domain, such as .example.com, and Path to /'));
    } else {
      checks.push(check('identity.scope', SCOPE, site ? 'ok' : 'unknown', where));
    }

    checks.push(dyidServer.secure
      ? check('identity.secure', 'Secure', 'ok', 'Yes')
      : check('identity.secure', 'Secure', 'differs', 'No', 'Add Secure to the Set-Cookie header'));

    // Every load where there was an ID to copy: the page request sent one, or one was set.
    const EVERY = 'Set on every load';
    const eligible = loads.filter((l) => {
      const sent = l.group.page?.sentDyCookies ?? [];
      return sent.includes('_dyid') || sent.includes('_dyid_server') || sets.some((x) => x.load === l.index);
    });
    const setOn = eligible.filter((l) => sets.some((x) => x.load === l.index));
    checks.push(
      !eligible.length
        ? check('identity.every-load', EVERY, 'unknown', 'No full page load seen yet')
        : setOn.length === eligible.length
          ? check('identity.every-load', EVERY, 'ok', `${setOn.length} of ${plural(eligible.length, 'load')}`)
          : check('identity.every-load', EVERY, 'differs', `${setOn.length} of ${plural(eligible.length, 'load')}`,
            'Send it in a Set-Cookie header on every page load, from the page response or another call to the site'),
    );
  }

  // ---- Removed on opt-out ---------------------------------------------------------------------
  const OPT = 'Removed on opt-out';
  if (withdrawnAt === null || (!dyidServer && !removedAfterOptOut)) {
    checks.push(check('identity.opt-out', OPT, 'unknown', 'Not tested yet'));
  } else if (removedAfterOptOut) {
    const r = removedAfterOptOut;
    checks.push(check('identity.opt-out', OPT, 'ok', `Removed${r.how === 'server' ? ' by Set-Cookie' : r.how === 'script' ? ` ${r.by}` : ''}${at(r.at)}`));
  } else {
    const loadsAfter = loads.filter((l) => (l.group.page?.t ?? 0) > withdrawnAt!).length;
    checks.push(loadsAfter
      ? check('identity.opt-out', OPT, 'differs', `Still there ${plural(loadsAfter, 'page load')} after opting out`,
        "Expire _dyid_server when consent is withdrawn. The QA journey's consent step tests this")
      : check('identity.opt-out', OPT, 'unknown', 'Opted out: load another page to see if it goes'));
  }

  // ---- Consent --------------------------------------------------------------------------------
  const used = consentNotes.length > 0;

  const consentChecks: Check[] = [];
  const latest = consentNotes.at(-1);
  const firstBy = consentNotes.find(setByPage);
  const by = firstBy && Array.isArray(dataOf(firstBy.data).by) && (dataOf(firstBy.data).by as unknown[]).length
    ? callerLabel(String((dataOf(firstBy.data).by as unknown[])[0]), firstBy.url)
    : null;
  if (used) {
    const value = consentValue(latest!);
    const VALUE = 'Has a true or false value';
    consentChecks.push(accepted(value) === null
      ? check('consent.value', VALUE, 'differs', `It is ${short(value)}, with no true or false accepted`, 'Set it above the DY scripts, from the choice the consent tool has stored')
      : check('consent.value', VALUE, 'ok', `accepted is ${accepted(value)}`));

    // Set before api_static.js runs, on each load where api_static.js ran.
    const TIMING = 'Set before api_static.js runs';
    const timed = loads.map((l) => {
      const ran = scriptRanAt(l.group, 'api_static.js');
      if (ran === null) return null;
      const { rel } = clockOf(l.group);
      const set = notesOf(l.group.entries, 'consent').find((n) => setByPage(n) && accepted(consentValue(n)) !== null);
      return { ran, set: set ? rel(set.t) : null };
    }).filter((x): x is { ran: number; set: number | null } => !!x);
    const late = timed.filter((x) => x.set === null || x.set > x.ran);
    const last = timed.at(-1);
    consentChecks.push(
      !timed.length
        ? check('consent.timing', TIMING, 'unknown', "api_static.js hasn't run on a watched page yet.")
        : late.length
          ? check('consent.timing', TIMING, 'differs',
            `Not set before api_static.js ran on ${late.length} of ${plural(timed.length, 'load')}${late.at(-1)!.set !== null ? `: set at ${formatMs(late.at(-1)!.set!)}, after it ran at ${formatMs(late.at(-1)!.ran)}` : ''}.`,
            'Set it above the DY scripts, from the choice the consent tool has stored')
          : check('consent.timing', TIMING, 'ok', `Set at ${formatMs(last!.set!)}, before api_static.js ran at ${formatMs(last!.ran)}${timed.length > 1 ? `, on all ${timed.length} loads` : ''}.`),
    );

    // DY cookies written while the visitor had not accepted. _dycnst may hold the choice itself.
    const WAIT = 'DY cookies wait for consent';
    const stateAt = (t: number): boolean | null => {
      let a: boolean | null = null;
      for (const n of consentNotes) if (n.t <= t) a = accepted(consentValue(n));
      return a;
    };
    const early = events.filter((x) => !x.deleted && x.how !== 'unknown' && x.name !== '_dycnst' && stateAt(x.t) === false);
    const byServer = [...new Set(early.filter((x) => x.how === 'server').map((x) => x.name))];
    const byScript = [...new Set(early.filter((x) => x.how === 'script').map((x) => x.name))];
    const judged = events.some((x) => !x.deleted && x.how !== 'unknown' && stateAt(x.t) !== null);
    consentChecks.push(
      byServer.length
        ? check('consent.wait', WAIT, 'differs', `The server set ${list(byServer)} while accepted was false.`, 'Write _dyid_server only after consent')
        : byScript.length
          ? check('consent.wait', WAIT, 'differs', `${early.some((x) => x.byDy) ? "DY's script" : 'A script'} wrote ${list(byScript)} while accepted was false.`,
            "Check Active Cookie Consent is on for this section in DY's admin: DY ignores this value until it is")
          : judged
            ? check('consent.wait', WAIT, 'ok', 'DY cookies were written after consent.')
            : check('consent.wait', WAIT, 'unknown', 'No DY cookie write to judge yet.'),
    );
  }

  // ---- Other DY storage -----------------------------------------------------------------------
  const storage: StorageRow[] = [];
  for (const c of cookies) {
    if (c.name === '_dyid' || c.name === '_dyid_server') continue;
    storage.push({ name: c.name, where: 'cookie', expires: c.session || !c.expirationDate ? 'session' : lifeLabel(c.expirationDate * 1000 - now) });
  }
  const lastLoad = log.filter((e): e is NoteEntry => e.k === 'note' && e.kind === 'load').sort((a, b) => a.t - b.t).at(-1);
  const kept = dataOf(dataOf(lastLoad?.data).storage);
  for (const [key, where, expires] of [['local', 'local storage', 'none'], ['session', 'session storage', 'tab close']] as const) {
    const names = kept[key];
    if (Array.isArray(names)) for (const name of names) storage.push({ name: String(name), where, expires });
  }
  storage.sort((a, b) => a.where.localeCompare(b.where) || a.name.localeCompare(b.name));

  return {
    site,
    dyid,
    dyidServer,
    dyidBy: whoSet(events, '_dyid'),
    dyidServerBy: whoSet(events, '_dyid_server'),
    match,
    loads: loads.length,
    serverSets,
    checks,
    consent: { used, value: latest ? consentValue(latest) : undefined, by, checks: consentChecks },
    storage,
    now,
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
