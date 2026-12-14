// The Errors and speed page: errors DY's code raised or logged, DY requests that failed or were
// blocked, how long DY's scripts and the first Choose took, and engagements DY kept to send again.
// There are no limits for slow loads in version 1 (no flags yet), so timings are shown, not judged.

import { isApiUrl } from '../shared/api.ts';
import { classifyDyUrl, type RequestKind } from '../shared/dy.ts';
import { groupByPage, type DyRequestEntry, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import { fileOf } from '../shared/text.ts';
import { blockedBy, dyCspVerdict, missText } from './csp.ts';
import { clockOf, currentLoad, HAR_ONLY, isHarLoad, isKnownLoad, scriptFileOf, setupReport } from './setup.ts';
import { check, dataOf, type Check } from './types.ts';

export const FIX_CONSOLE = 'Open the campaign named in the stack trace';
export const FIX_FAILED_REQUEST = 'Check the request’s status and the Content Security Policy';
export const FIX_RETRY = 'Look at the failed DY requests on the previous page in the event log';
export const FIX_CSP = 'Add what DY lists to the policy: https://*.dynamicyield.com in connect-src, script-src, style-src and img-src, with \'unsafe-inline\' and \'unsafe-eval\' in script-src, \'unsafe-inline\' in style-src and data: in img-src';
export const FIX_CSP_API = ', and https://*.dy-api.com (https://*.dy-api.eu in the EU) in connect-src for Choose from the browser';

export interface DyError {
  t: number;
  /** Index into the report's loads, or -1 before the first. */
  load: number;
  /** Milliseconds from that load's start. */
  at: number | null;
  level: 'error' | 'warn';
  /** console: DY's code logged it. uncaught: thrown and not caught. rejection: a promise DY's code didn't handle. */
  source: 'console' | 'uncaught' | 'rejection';
  message: string;
  /** The DY file it came from, such as api_dynamic.js, when its stack or file names one. */
  file: string | null;
  /** Found only because the message names DY: no DY script was on the stack. */
  byText: boolean;
}

export type FailHow = 'blocked' | 'csp' | 'http' | 'network' | 'script';

export interface FailedRequest {
  t: number;
  load: number;
  at: number | null;
  /** What the request was for, such as "Page view (uia)". */
  what: string;
  /** Without its query, which can hold the visitor's IDs. */
  url: string;
  how: FailHow;
  /** In plain words, such as "Blocked by an extension in this browser, such as an ad blocker". */
  reason: string;
}

export interface ScriptTime {
  file: string;
  /** From the request's start to its last byte, in ms. */
  ms: number | null;
  /** When the request started, in ms from the load's start. */
  start: number | null;
  cache: 'memory' | 'disk' | null;
  bytes: number | null;
}

export interface LoadSpeed {
  load: number;
  url: string;
  t: number;
  scripts: ScriptTime[];
  /** The first Choose from the browser: when it went out and when its answer ended, in ms from the load's start. */
  choose: { sent: number; answered: number | null } | null;
  /** When DY's first page view went out, in ms from the load's start. */
  pageView: number | null;
}

export interface RetryKept {
  name: string;
  bytes: number;
  items: number | null;
}

export interface ErrorsReport {
  /** Full page loads, oldest first (indexes used by load below). */
  loads: Array<{ url: string; t: number }>;
  /** Index of the page load shown, or null before any. */
  current: number | null;
  /** Newest first, every load. */
  errors: DyError[];
  failed: FailedRequest[];
  /** On the current load: errors whose details Chrome hid, because their script came from another host. */
  hidden: number;
  /** Newest first, up to ten loads. */
  speed: LoadSpeed[];
  /** What DY kept to send again, at the latest look on the current load. */
  retry: RetryKept[];
  /** The log records what DY kept to send again (build 0.4.0 on). */
  retryWatched: boolean;
  /** For the current load: console errors, failed requests and engagements kept to send again. */
  checks: Check[];
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const WHAT: Partial<Record<RequestKind, string>> = {
  'script-dynamic': 'api_dynamic.js',
  'script-static': 'api_static.js',
  cdn: 'A file from DY’s CDN',
  'script-data': 'Script data (st)',
  pageview: 'Page view (uia)',
  event: 'Event (dpx)',
  engagement: 'Engagement (var)',
  monitored: 'Monitored engagement (imp)',
  batch: 'Impressions (batch)',
  recommend: 'Recommendations (rcom)',
  choose: 'Choose',
  'engagement-api': 'Engagement API',
  'collect-api': 'Collect API',
};

export function whatOf(kind: RequestKind | null): string {
  return (kind && WHAT[kind]) ?? 'DY request';
}

function noQuery(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url.split(/[?#]/)[0];
  }
}

/** Chrome's net error, in plain words. */
export function netReason(error: string): { how: FailHow; reason: string } {
  const e = error.replace(/^net::/, '');
  if (e === 'ERR_BLOCKED_BY_CLIENT') return { how: 'blocked', reason: 'Blocked by an extension in this browser, such as an ad blocker' };
  if (e === 'ERR_BLOCKED_BY_RESPONSE' || e === 'ERR_BLOCKED_BY_ORB') return { how: 'blocked', reason: `Blocked by the browser’s response checks (${e})` };
  if (e === 'ERR_BLOCKED_BY_CSP') return { how: 'csp', reason: 'Blocked by the page’s Content Security Policy' };
  if (e === 'ERR_NAME_NOT_RESOLVED') return { how: 'network', reason: 'The host’s name didn’t resolve (ERR_NAME_NOT_RESOLVED)' };
  if (e.startsWith('ERR_CONNECTION') || e.startsWith('ERR_TIMED_OUT') || e === 'ERR_INTERNET_DISCONNECTED') return { how: 'network', reason: `The connection failed (${e})` };
  return { how: 'network', reason: `It failed (${e})` };
}

/** Requests the page cancelled by moving on aren't failures: their page had gone. */
const CANCELLED = /ERR_ABORTED$/;

/** The DY file a stack names first, such as api_dynamic.js. */
function dyFileOf(frames: unknown, file?: unknown): string | null {
  const urls = [...(typeof file === 'string' && file ? [file] : []), ...(Array.isArray(frames) ? frames.map(String) : [])];
  for (const raw of urls) {
    const url = raw.replace(/:\d+:\d+$/, '');
    if (classifyDyUrl(url)) return fileOf(url);
  }
  return null;
}

function errorOf(n: NoteEntry, load: number, at: number | null): DyError | null {
  const d = dataOf(n.data);
  if (n.kind === 'console') {
    return {
      t: n.t,
      load,
      at,
      level: d.level === 'warn' ? 'warn' : 'error',
      source: 'console',
      message: String(d.message ?? ''),
      file: dyFileOf(d.frames),
      byText: d.by === 'text',
    };
  }
  if (n.kind === 'page-error' && !d.hidden) {
    return {
      t: n.t,
      load,
      at,
      level: 'error',
      source: d.rejection ? 'rejection' : 'uncaught',
      message: String(d.message ?? ''),
      file: dyFileOf(d.frames, d.file),
      byText: false,
    };
  }
  return null;
}

function failedOf(e: LogEntry, load: number, at: number | null): FailedRequest | null {
  if (e.k === 'dy') {
    if (e.method === 'OPTIONS') return null;
    const base = { t: e.t, load, at, what: whatOf(e.kind), url: noQuery(e.url) };
    if (e.error && !CANCELLED.test(e.error)) return { ...base, ...netReason(e.error) };
    if (typeof e.status === 'number' && e.status >= 400) return { ...base, how: 'http', reason: `HTTP ${e.status}` };
    return null;
  }
  if (e.k !== 'note') return null;
  const d = dataOf(e.data);
  if (e.kind === 'csp') {
    const blocked = String(d.blocked ?? '');
    const info = classifyDyUrl(blocked);
    const directive = String(d.directive ?? '') || 'a directive';
    const report = d.disposition === 'report';
    const what = info ? whatOf(info.kind) : blocked === 'inline' ? 'An inline script or style DY added' : blocked === 'eval' ? 'Code DY ran from a string (eval)' : 'Something DY’s script loaded';
    return {
      t: e.t,
      load,
      at,
      what,
      url: info ? noQuery(blocked) : String(d.source ?? ''),
      how: 'csp',
      reason: report
        ? `Breaks the page’s Content Security Policy (${directive}), which only reports it for now`
        : `Blocked by the page’s Content Security Policy (${directive})`,
    };
  }
  if (e.kind === 'script-error') {
    const src = String(d.src ?? '');
    const file = scriptFileOf(src);
    return { t: e.t, load, at, what: file ?? whatOf(classifyDyUrl(src)?.kind ?? null), url: noQuery(src), how: 'script', reason: 'The script tag reported an error loading it' };
  }
  return null;
}

/** The enforced policies of a page load, from its headers and <meta> tags; null for logs before 0.4.0. */
export function policiesOf(g: PageGroup): string[] | null {
  const header = g.page?.csp;
  const meta = g.entries.filter((e): e is NoteEntry => e.k === 'note' && e.kind === 'dom-ready').flatMap((e) => {
    const csp = dataOf(dataOf(e.data).page).csp;
    return Array.isArray(csp) ? csp.map(String) : [];
  });
  return header ? [...header.enforce, ...meta] : meta.length ? meta : null;
}

const ABORTED = /abort/i;

/**
 * A DY fetch or XHR that failed in the page. When Chrome logged the request, its own entry tells
 * the story; when it didn't, the request never left the page: the page's Content Security Policy
 * stopped it (Chrome tells no extension), or something else in the page did.
 */
function stoppedInPage(n: NoteEntry, g: PageGroup, load: number, at: number | null): FailedRequest | null {
  const d = dataOf(n.data);
  const url = String(d.url ?? '');
  const info = classifyDyUrl(url);
  if (!info || ABORTED.test(String(d.error ?? ''))) return null;
  const bare = noQuery(url);
  const seen = g.entries.find((e): e is DyRequestEntry => e.k === 'dy' && e.method !== 'OPTIONS' && noQuery(e.url) === bare && e.t >= n.t - 10_000 && e.t <= n.t + 1000);
  const base = { t: n.t, load, at, what: whatOf(info.kind), url: bare };
  if (seen) {
    // Chrome logged a failure itself; an answer the page couldn't read is CORS.
    if (seen.error || typeof seen.status !== 'number' || seen.status >= 400) return null;
    return { ...base, how: 'network', reason: `DY answered (HTTP ${seen.status}), but the browser kept the answer from the page (CORS)` };
  }
  const blocked = blockedBy(policiesOf(g) ?? [], 'connect-src', url, g.page?.url ?? url);
  return blocked
    ? { ...base, how: 'csp', reason: `Blocked by the page’s Content Security Policy: ${blocked.directive} doesn’t allow ${blocked.host}` }
    : { ...base, how: 'network', reason: 'Stopped before it left the page: no request reached the network' };
}

/**
 * One failure can show more than once: as the policy's violation, Chrome's failed request, the
 * page's failed fetch and the script tag's error. Keep the one that says most, in that order.
 */
function dedupe(failed: FailedRequest[], rank: Map<FailedRequest, number>): FailedRequest[] {
  const r = (f: FailedRequest) => rank.get(f) ?? 1;
  return failed.filter((f) => !failed.some((g) => g !== f && g.url === f.url && Math.abs(g.t - f.t) < 5000 && (r(g) < r(f) || (r(g) === r(f) && g.t < f.t && f.how === 'script'))));
}

function speedOf(group: PageGroup, load: number): LoadSpeed {
  const r = setupReport(group);
  const { rel } = clockOf(group);
  const choose = group.entries.find((e): e is DyRequestEntry => e.k === 'dy' && e.kind === 'choose' && e.method !== 'OPTIONS');
  const uia = group.entries.find((e): e is DyRequestEntry => e.k === 'dy' && e.kind === 'pageview' && e.method !== 'OPTIONS');
  return {
    load,
    url: group.page?.url ?? '',
    t: group.page?.t ?? 0,
    scripts: r.scripts.map((s) => ({
      file: s.file,
      ms: s.start !== null && s.end !== null ? Math.max(0, s.end - s.start) : null,
      start: s.start,
      cache: s.cache,
      bytes: s.bytes,
    })),
    choose: choose ? { sent: rel(choose.t), answered: choose.tEnd ? rel(choose.tEnd) : null } : null,
    pageView: uia ? rel(uia.t) : null,
  };
}

/**
 * The Errors checks over every page load in the log, not only the one shown: Go-live QA's Errors
 * step and the fix list cover the whole journey. Errors from DY's code and failed requests are
 * counted across the loads; what DY kept to send again and the page's security policy are the
 * shown load's, as the page has them.
 */
export function errorsAcross(r: ErrorsReport): Check[] {
  const loads = r.loads.length;
  if (!loads) return r.checks;
  const of = (id: string) => r.checks.find((c) => c.id === id) ?? null;
  const on = (xs: Array<{ load: number }>) => new Set(xs.filter((x) => x.load >= 0).map((x) => x.load)).size;
  const out: Check[] = [];
  const consoleNow = of('errors.console');
  const errors = r.errors.filter((x) => x.level === 'error' && x.load >= 0);
  if (consoleNow) {
    if (consoleNow.status === 'unknown' && !errors.length) out.push(consoleNow);
    else if (!errors.length) out.push(check('errors.console', consoleNow.label, 'ok', `None on ${plural(loads, 'page load')}.`));
    else {
      const first = errors.at(-1)!;
      const where = first.file ? ` in ${first.file}` : first.byText ? ', naming DY' : '';
      out.push(check('errors.console', consoleNow.label, 'differs', `${plural(errors.length, 'error')} on ${on(errors)} of ${plural(loads, 'page load')}. The first: “${short(first.message)}”${where}.`, FIX_CONSOLE));
    }
  }
  const failedNow = of('errors.failed');
  const failed = r.failed.filter((x) => x.load >= 0);
  if (failedNow) {
    if (failedNow.status === 'unknown' && !failed.length) out.push(failedNow);
    else if (!failed.length) out.push(check('errors.failed', failedNow.label, 'ok', `None failed or was blocked on ${plural(loads, 'page load')}.`));
    else {
      const first = failed.at(-1)!;
      const more = failed.length > 1 ? `, and ${plural(failed.length - 1, 'more')}` : '';
      out.push(check('errors.failed', failedNow.label, 'differs', `${first.what}: ${first.reason.charAt(0).toLowerCase()}${first.reason.slice(1)}${more}, on ${on(failed)} of ${plural(loads, 'page load')}.`, FIX_FAILED_REQUEST));
    }
  }
  for (const id of ['errors.retry', 'errors.csp']) {
    const c = of(id);
    if (c) out.push(c);
  }
  return out;
}

function short(text: string, max = 90): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

export function errorsReport(log: LogEntry[]): ErrorsReport {
  const groups = groupByPage(log);
  const full = groups.filter(isKnownLoad);
  const shown = currentLoad(groups);
  // A page read from a HAR: its requests are known, but not the console or the page's storage.
  const har = isHarLoad(shown);
  const current = shown ? full.indexOf(shown) : -1;
  const errors: DyError[] = [];
  let failed: FailedRequest[] = [];
  const rank = new Map<FailedRequest, number>();
  const hiddenBy = new Map<number, number>();
  for (const g of groups) {
    const load = full.indexOf(g);
    const { rel } = clockOf(g);
    const at = (t: number) => (g.page ? rel(t) : null);
    for (const e of g.entries) {
      if (e.k === 'note') {
        const err = errorOf(e, load, at(e.t));
        if (err) errors.push(err);
        if (e.kind === 'page-error' && dataOf(e.data).hidden) hiddenBy.set(load, (hiddenBy.get(load) ?? 0) + 1);
      }
      const inPage = e.k === 'note' && (e.kind === 'fetch-error' || e.kind === 'xhr-error');
      const f = inPage ? stoppedInPage(e, g, load, at(e.t)) : failedOf(e, load, at(e.t));
      if (!f) continue;
      failed.push(f);
      rank.set(f, e.k === 'note' && e.kind === 'csp' ? 0 : e.k === 'dy' ? 1 : inPage ? 2 : 3);
    }
  }
  failed = dedupe(failed, rank);
  // A promise DY's code left to fail when its request failed is the same failure, counted once.
  const FETCH_FAILED = /Failed to fetch|NetworkError when attempting to fetch|Load failed/i;
  for (let i = errors.length - 1; i >= 0; i--) {
    const x = errors[i];
    if (x.source === 'rejection' && FETCH_FAILED.test(x.message) && failed.some((f) => f.load === x.load && Math.abs(f.t - x.t) < 5000)) errors.splice(i, 1);
  }
  errors.sort((a, b) => b.t - a.t);
  failed.sort((a, b) => b.t - a.t);

  // What DY kept to send again, at the last look on the current load.
  const looks = shown ? shown.entries.filter((e): e is NoteEntry => e.k === 'note' && (e.kind === 'load' || e.kind === 'storage')) : [];
  const lastLook = looks.at(-1);
  const kept = dataOf(dataOf(lastLook?.data).storage).retry;
  const retryWatched = kept !== undefined;
  const retry: RetryKept[] = Object.entries(dataOf(kept)).map(([name, v]) => {
    const d = dataOf(v);
    return { name, bytes: Number(d.bytes) || 0, items: typeof d.items === 'number' ? d.items : null };
  });

  const speed = full
    .map((g, i) => ({ g, i }))
    .slice(-10)
    .reverse()
    .map(({ g, i }) => speedOf(g, i));

  // ---- Checks for the page load shown ----------------------------------------------------------
  const checks: Check[] = [];
  const here = (x: { load: number }) => current >= 0 && x.load === current;
  const hereErrors = errors.filter((x) => here(x) && x.level === 'error');
  const hidden = current >= 0 ? hiddenBy.get(current) ?? 0 : 0;
  const hiddenText = hidden ? ` Chrome hid the details of ${plural(hidden, 'error')} from scripts on other hosts, so they can’t be told apart from DY’s.` : '';
  const CONSOLE = 'No errors from DY’s code';
  if (current < 0) checks.push(check('errors.console', CONSOLE, 'unknown', 'No page load watched yet.'));
  else if (har) checks.push(check('errors.console', CONSOLE, 'unknown', `${HAR_ONLY} The console isn’t in it.`));
  else if (!hereErrors.length) checks.push(check('errors.console', CONSOLE, 'ok', `None on this page load.${hiddenText}`));
  else {
    const first = hereErrors.at(-1)!;
    const where = first.file ? ` in ${first.file}` : first.byText ? ', naming DY' : '';
    checks.push(
      check(
        'errors.console',
        CONSOLE,
        'differs',
        `${plural(hereErrors.length, 'error')} on this page load. The first: “${short(first.message)}”${where}.${hiddenText}`,
        FIX_CONSOLE,
      ),
    );
  }
  const hereFailed = failed.filter(here);
  const FAILED = 'Every DY request went through';
  // The page's security policy against what DY's docs list (its check comes last).
  const policies = shown ? policiesOf(shown) : null;
  const usesApi = log.some((e) => (e.k === 'dy' && isApiUrl(e.url)) || (e.k === 'note' && /^(fetch|xhr)(-error)?$/.test(e.kind) && isApiUrl(String(dataOf(e.data).url ?? ''))));
  const verdict = shown && policies?.length ? dyCspVerdict(policies, shown.page?.url ?? '', setupReport(shown).region, usesApi) : null;
  if (current < 0) checks.push(check('errors.failed', FAILED, 'unknown', 'No page load watched yet.'));
  else if (!hereFailed.length && har && verdict?.misses.length) {
    // A request the browser blocks before sending it can be left out of a HAR.
    checks.push(check('errors.failed', FAILED, 'unknown', 'None of DY’s requests in this HAR failed. But the page’s Content Security Policy blocks some of what DY needs (see below), and a HAR can leave out a request the browser blocked before sending it.'));
  } else if (!hereFailed.length) checks.push(check('errors.failed', FAILED, 'ok', har ? 'None of DY’s requests on this page load failed in this HAR.' : 'None failed or was blocked on this page load.'));
  else {
    const first = hereFailed.at(-1)!;
    const more = hereFailed.length > 1 ? `, and ${plural(hereFailed.length - 1, 'more')}` : '';
    checks.push(check('errors.failed', FAILED, 'differs', `${first.what}: ${first.reason.charAt(0).toLowerCase()}${first.reason.slice(1)}${more}.`, FIX_FAILED_REQUEST));
  }
  const RETRY = 'No engagements waiting to be sent again';
  if (har) checks.push(check('errors.retry', RETRY, 'unknown', `${HAR_ONLY} DY’s local storage isn’t in it.`));
  else if (current < 0 || !lastLook) checks.push(check('errors.retry', RETRY, 'unknown', 'DY’s storage hasn’t been read on this page load yet.'));
  else if (!retryWatched) checks.push(check('errors.retry', RETRY, 'unknown', 'This log is from a build before 0.4.0, which didn’t read it.'));
  else {
    const waiting = retry.filter((r) => r.items === null ? r.bytes > 2 : r.items > 0);
    checks.push(
      waiting.length
        ? check(
            'errors.retry',
            RETRY,
            'differs',
            `DY kept ${waiting.map((r) => (r.items !== null ? `${plural(r.items, 'item')} in ${r.name}` : r.name)).join(' and ')} in local storage, to send again after a request failed.`,
            FIX_RETRY,
          )
        : check('errors.retry', RETRY, 'ok', 'Nothing kept in _dyrc or _dybatch.'),
    );
  }

  // The page's security policy against what DY's docs list.
  const CSP = 'The page’s Content Security Policy allows what DY needs';
  if (current < 0 || !shown) checks.push(check('errors.csp', CSP, 'unknown', 'No page load watched yet.'));
  else if (policies === null) checks.push(check('errors.csp', CSP, 'unknown', 'This log is from a build before 0.4.0, which didn’t read the policy.'));
  else if (!policies.length) checks.push(check('errors.csp', CSP, 'ok', 'The page sets no Content Security Policy.'));
  else {
    const api = usesApi;
    const v = verdict!;
    const open = v.open.length ? ` Not judged: ${v.open.join('; ')}.` : '';
    if (v.misses.length) checks.push(check('errors.csp', CSP, 'differs', `${missText(v.misses)}.${open}`, `${FIX_CSP}${api ? FIX_CSP_API : ''}`));
    else if (v.open.length) checks.push(check('errors.csp', CSP, 'unknown', `${v.open.join('; ')}.`, `${FIX_CSP}${api ? FIX_CSP_API : ''}`));
    else checks.push(check('errors.csp', CSP, 'ok', `It allows DY’s hosts${api ? ', the API’s included,' : ''} and the keywords DY lists.`));
  }

  return {
    loads: full.map((g) => ({ url: g.page?.url ?? '', t: g.page?.t ?? 0 })),
    current: current >= 0 ? current : null,
    errors,
    failed,
    hidden,
    speed,
    retry,
    retryWatched,
    checks,
  };
}
