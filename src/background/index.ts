// Background worker: watches DY requests and the customer site's DY cookies, keeps each tab's
// log in session storage, and carries messages between the panel and the page.
// It never calls DY or any other API itself.

import { findingsOf, reportsOf } from '../checks/findings.ts';
import { keepForDy } from '../checks/csp.ts';
import { goodRun, liveDifferences } from '../checks/recheck.ts';
import { mergeRecording, recordingOf, sameJson } from '../checks/recording.ts';
import { API_KINDS, compactApiNote } from '../shared/api.ts';
import { CookieFilter } from '../shared/cookies.ts';
import { decodeRequestBody, parseSetCookie, queryParams, requestBodyText, type WebRequestBody } from '../shared/decode.ts';
import { classifyDyUrl, isDyHostPattern, isDyName } from '../shared/dy.ts';
import { hash53 } from '../shared/hash.ts';
import {
  alignNotes,
  appendEntries,
  logKey,
  patchEntry,
  qaKey,
  seenKey,
  type CookieInfo,
  type LogEntry,
  type QaState,
} from '../shared/log.ts';
import { targetKey, type ClickTestResult, type RecEdit, type ShowOnPageResult, type ToBackground, type WatcherNote } from '../shared/messages.ts';
import { recKey, runsKey, RUN_TABS_KEY, type Recording, type SiteRuns } from '../shared/recheck.ts';
import { hostOf, hostOnSite, patternSite, siteOf } from '../shared/site.ts';
import { deleteVisits, forgetTab, initVisits, saveVisit, scheduleVisit } from './visits.ts';

// ---------------------------------------------------------------------------------------------
// State that has to survive the worker being stopped lives in session storage.

/** The page each watched tab is on: tabId -> page URL. */
let tabPages = new Map<number, string>();
/** Sites the TAM has allowed (example.com covers its subdomains), and the patterns granted for them. */
let allowed = new Set<string>();
let allowedPatterns: string[] = [];

async function loadAllowed(): Promise<void> {
  const { origins = [] } = await chrome.permissions.getAll();
  allowedPatterns = origins.filter((p) => !isDyHostPattern(p) && patternSite(p) !== null);
  allowed = new Set(allowedPatterns.map(patternSite).filter((s): s is string => !!s));
}

/** Tabs a re-check run opened: never recorded, since they only repeat what was recorded. */
let runTabs = new Set<number>();
/** Tabs where a run waits for the TAM, with what it waits for: the toolbar says so. */
const pausedTabs = new Map<number, string>();

async function init(): Promise<void> {
  const saved = await chrome.storage.session.get(['tabPages', RUN_TABS_KEY]);
  const entries = (saved.tabPages ?? []) as Array<[number, string]>;
  tabPages = new Map(entries);
  runTabs = new Set((saved[RUN_TABS_KEY] ?? []) as number[]);
  await loadAllowed();
  await initVisits().catch(() => undefined);
}

const ready = init();

function saveTabPages(): void {
  void chrome.storage.session.set({ tabPages: [...tabPages.entries()] });
}

function isAllowedUrl(url: string | undefined): boolean {
  const host = url ? hostOf(url) : null;
  if (!host) return false;
  for (const site of allowed) if (hostOnSite(host, site)) return true;
  return false;
}

/** The page a request belongs to, if that tab is on a site the TAM allowed. */
function watchedPage(tabId: number, initiator?: string): string | null {
  if (tabId < 0) return null;
  const page = tabPages.get(tabId);
  if (page && isAllowedUrl(page)) return page;
  if (initiator && isAllowedUrl(initiator)) return initiator;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Writing the log. Entries are buffered briefly and written in one go, one write at a time.

const pending = new Map<number, LogEntry[]>();
const pendingPatches = new Map<number, Array<{ id: string; patch: Record<string, unknown> }>>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let flushing: Promise<void> = Promise.resolve();

function push(tabId: number, entry: LogEntry): void {
  const list = pending.get(tabId) ?? [];
  list.push(entry);
  pending.set(tabId, list);
  schedule();
}

function patch(tabId: number, id: string, p: Record<string, unknown>): void {
  // Still waiting to be written? Change it in place.
  if (patchEntry(pending.get(tabId) ?? [], id, p)) return;
  const list = pendingPatches.get(tabId) ?? [];
  list.push({ id, patch: p });
  pendingPatches.set(tabId, list);
  schedule();
}

function schedule(): void {
  if (flushTimer === undefined) flushTimer = setTimeout(() => {
    flushTimer = undefined;
    flushing = flushing.then(flush, flush);
  }, 250);
}

async function flush(): Promise<void> {
  const tabs = new Set([...pending.keys(), ...pendingPatches.keys()]);
  for (const tabId of tabs) {
    const add = pending.get(tabId) ?? [];
    const patches = pendingPatches.get(tabId) ?? [];
    pending.delete(tabId);
    pendingPatches.delete(tabId);
    const key = logKey(tabId);
    const current = ((await chrome.storage.session.get(key))[key] ?? []) as LogEntry[];
    let next = appendEntries(current, add);
    for (const { id, patch: p } of patches) patchEntry(next, id, p);
    try {
      await chrome.storage.session.set({ [key]: next });
    } catch {
      // Over the 10 MB session quota: keep the newer half of the journey.
      next = next.slice(Math.floor(next.length / 2));
      await chrome.storage.session.set({ [key]: next }).catch(() => undefined);
    }
    scheduleBadge(tabId, next);
    scheduleRecord(tabId, next);
    if (!runTabs.has(tabId)) scheduleVisit(tabId, next, () => qaOf(tabId));
  }
}

/** Write whatever is waiting, now. */
function flushNow(): Promise<void> {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  flushing = flushing.then(flush, flush);
  return flushing;
}

async function qaOf(tabId: number): Promise<QaState | null> {
  const key = qaKey(tabId);
  return ((await chrome.storage.session.get(key))[key] ?? null) as QaState | null;
}

/** The tab's visit ends (src/background/visits.ts): written with everything logged so far, before the tab's own log goes. */
async function endVisit(tabId: number, endedBy: 'tab-closed' | 'new-visitor' | 'cleared'): Promise<void> {
  await flushNow().catch(() => undefined);
  const key = logKey(tabId);
  const log = ((await chrome.storage.session.get(key))[key] ?? []) as LogEntry[];
  await saveVisit(tabId, endedBy, log, await qaOf(tabId));
}

// ---------------------------------------------------------------------------------------------
// Recording as the TAM browses: each tab's log, read again a moment after it grows, adds its pages
// and actions to the site's recording (chrome.storage.local, this browser only). Run tabs never do.

const recordTimers = new Map<number, ReturnType<typeof setTimeout>>();
const recordLogs = new Map<number, LogEntry[]>();
let recording: Promise<void> = Promise.resolve();

function scheduleRecord(tabId: number, log?: LogEntry[], wait = 2000): void {
  if (runTabs.has(tabId)) return;
  if (log) recordLogs.set(tabId, log);
  // At most every 2 seconds, with the newest log: a page that never goes quiet still gets recorded.
  if (recordTimers.has(tabId)) return;
  recordTimers.set(
    tabId,
    setTimeout(() => {
      recordTimers.delete(tabId);
      const given = recordLogs.get(tabId);
      recordLogs.delete(tabId);
      // One write at a time: two tabs on one site must not overwrite each other's pages.
      recording = recording.then(() => record(tabId, given)).catch(() => undefined);
    }, wait),
  );
}

async function record(tabId: number, given?: LogEntry[]): Promise<void> {
  if (runTabs.has(tabId)) return;
  const page = tabPages.get(tabId);
  const host = page ? hostOf(page) : null;
  if (!host || !isAllowedUrl(page)) return;
  const site = siteOf(host);
  const key = recKey(site);
  const rec = ((await chrome.storage.local.get(key))[key] ?? null) as Recording | null;
  if (rec?.paused) return;
  const log = given ?? (((await chrome.storage.session.get(logKey(tabId)))[logKey(tabId)] ?? []) as LogEntry[]);
  if (!log.length) return;
  const next = mergeRecording(rec, recordingOf(log, site), site, Date.now());
  if (next !== rec) await chrome.storage.local.set({ [key]: next });
}

/** The TAM's changes to a recording, in the same queue as the recording itself so neither is lost. */
async function editRecording(site: string, edit: RecEdit): Promise<void> {
  const key = recKey(site);
  if ('clear' in edit) {
    await chrome.storage.local.remove(key);
    return;
  }
  const now = Date.now();
  const stored = ((await chrome.storage.local.get(key))[key] ?? null) as Recording | null;
  const rec: Recording = stored ? (JSON.parse(JSON.stringify(stored)) as Recording) : { site, since: now, updated: now, pages: [], actions: [] };
  if ('paused' in edit) rec.paused = edit.paused || undefined;
  else if ('page' in edit) {
    const p = rec.pages.find((x) => x.key === edit.page);
    if (p) {
      if (edit.pin !== undefined) p.pin = edit.pin || undefined;
      if (edit.drop !== undefined) p.drop = edit.drop || undefined;
    }
  } else if ('learned' in edit) {
    const a = rec.actions.find((x) => x.key === edit.action);
    if (a) {
      a.target = edit.learned;
      a.learned = now;
    }
  } else {
    const a = rec.actions.find((x) => x.key === edit.action);
    if (a) {
      if (edit.pin !== undefined) a.pin = edit.pin || undefined;
      if (edit.drop !== undefined) a.drop = edit.drop || undefined;
    }
  }
  const next = JSON.parse(JSON.stringify(rec)) as Recording;
  // An edit that changes nothing (a button learned again, a pin already set) leaves the time alone.
  if (stored && sameJson(next, stored)) return;
  next.updated = now;
  await chrome.storage.local.set({ [key]: next });
}

// ---------------------------------------------------------------------------------------------
// The toolbar count: findings in a tab's log that the TAM hasn't opened in the panel yet. It says
// where to look, not how bad it is, so it uses the accent colour, never red or amber.

/** The latest finding keys per tab, so a change to the opened list needn't run the checks again. */
const findingKeys = new Map<number, string[]>();
const badgeTimers = new Map<number, ReturnType<typeof setTimeout>>();
const badgeLogs = new Map<number, LogEntry[]>();

void chrome.action.setBadgeBackgroundColor({ color: '#A5A3FF' }).catch(() => undefined);
void chrome.action.setBadgeTextColor?.({ color: '#0E100E' })?.catch(() => undefined);

function scheduleBadge(tabId: number, log?: LogEntry[], wait = 1000): void {
  if (log) badgeLogs.set(tabId, log);
  clearTimeout(badgeTimers.get(tabId));
  badgeTimers.set(
    tabId,
    setTimeout(() => {
      badgeTimers.delete(tabId);
      const given = badgeLogs.get(tabId);
      badgeLogs.delete(tabId);
      void updateBadge(tabId, given);
    }, wait),
  );
}

/** The good runs of each site, read once and dropped when they change. */
const goodRuns = new Map<string, SiteRuns | null>();

async function siteRuns(site: string): Promise<SiteRuns | null> {
  if (!goodRuns.has(site)) goodRuns.set(site, ((await chrome.storage.local.get(runsKey(site)))[runsKey(site)] ?? null) as SiteRuns | null);
  return goodRuns.get(site) ?? null;
}

async function updateBadge(tabId: number, given?: LogEntry[]): Promise<void> {
  try {
    const waiting = pausedTabs.get(tabId);
    if (waiting) {
      await chrome.action.setBadgeText({ tabId, text: '!' });
      await chrome.action.setTitle({ tabId, title: `Implementation Atomiser: the re-check is waiting for you. ${waiting}` });
      return;
    }
    let keys = findingKeys.get(tabId);
    if (given || !keys) {
      const key = logKey(tabId);
      const log = given ?? (((await chrome.storage.session.get(key))[key] ?? []) as LogEntry[]);
      const page = tabPages.get(tabId);
      const host = page ? hostOf(page) : null;
      const good = host && !runTabs.has(tabId) ? goodRun(await siteRuns(siteOf(host))) : null;
      const reports = log.length ? reportsOf(alignNotes(log)) : null;
      const now = Date.now();
      keys = reports ? [...findingsOf(reports, now), ...liveDifferences(reports, good)].map((f) => f.key) : [];
      findingKeys.set(tabId, keys);
      // The Context page's findings wait for the page load to settle: count again once it has.
      const settle = reports?.context.settleAt ?? -Infinity;
      if (settle > now && settle - now < 60_000) scheduleBadge(tabId, log, settle - now + 100);
    }
    const sk = seenKey(tabId);
    const seen = new Set(((await chrome.storage.session.get(sk))[sk] ?? []) as string[]);
    const n = keys.filter((k) => !seen.has(k)).length;
    await chrome.action.setBadgeText({ tabId, text: n ? String(Math.min(n, 99)) : '' });
    await chrome.action.setTitle({ tabId, title: n ? `Implementation Atomiser: ${n} new ${n === 1 ? 'finding' : 'findings'} on this tab` : 'Implementation Atomiser' });
  } catch {
    // The tab closed meanwhile.
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local') {
    // A new good run: every tab on that site counts its differences again.
    for (const key of Object.keys(changes)) {
      const m = /^runs:(.+)$/.exec(key);
      if (!m) continue;
      goodRuns.delete(m[1]);
      for (const [tabId, page] of tabPages) {
        const host = hostOf(page);
        if (host && siteOf(host) === m[1]) {
          findingKeys.delete(tabId);
          scheduleBadge(tabId, undefined, 300);
        }
      }
    }
    return;
  }
  if (area !== 'session') return;
  for (const key of Object.keys(changes)) {
    const m = /^seen:(\d+)$/.exec(key);
    if (m) scheduleBadge(Number(m[1]), undefined, 150);
  }
});

// ---------------------------------------------------------------------------------------------
// The toolbar button opens the panel and tells it which tab to inspect.

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
  void syncContentScripts();
});
chrome.runtime.onStartup.addListener(() => void syncContentScripts());

chrome.action.onClicked.addListener((tab) => {
  // Open first, while Chrome still counts this as the TAM's click.
  void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => undefined);
  if (tab.id !== undefined && tab.url) {
    void chrome.storage.session.set({ [targetKey(tab.windowId)]: { tabId: tab.id, url: tab.url, at: Date.now() } });
  }
});

// ---------------------------------------------------------------------------------------------
// The watcher and bridge run only on sites the TAM allowed, from before any page script.

let syncing: Promise<void> = Promise.resolve();

/** One sync at a time, so two quick permission changes can't register the scripts twice. */
function syncContentScripts(): Promise<void> {
  syncing = syncing.then(doSync).catch((e: unknown) => console.warn('Implementation Atomiser: script sync failed', e));
  return syncing;
}

async function doSync(): Promise<void> {
  await loadAllowed();
  const matches = allowedPatterns;
  const existing = await chrome.scripting.getRegisteredContentScripts();
  const ids = existing.map((s) => s.id);
  if (!matches.length) {
    if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
    return;
  }
  const scripts: chrome.scripting.RegisteredContentScript[] = [
    { id: 'ia-watcher', matches, js: ['watcher.js'], runAt: 'document_start', world: 'MAIN', allFrames: false, persistAcrossSessions: true },
    { id: 'ia-bridge', matches, js: ['bridge.js'], runAt: 'document_start', allFrames: false, persistAcrossSessions: true },
  ];
  if (ids.includes('ia-watcher') && ids.includes('ia-bridge')) {
    await chrome.scripting.updateContentScripts(scripts);
  } else {
    if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
    await chrome.scripting.registerContentScripts(scripts);
  }
}

chrome.permissions.onAdded.addListener(() => void syncContentScripts());
chrome.permissions.onRemoved.addListener(() => void syncContentScripts());
void ready.then(syncContentScripts);

// ---------------------------------------------------------------------------------------------
// Requests. Chrome only reports a request when the extension may see both the host called and
// the page that called it, so sites the TAM never allowed stay invisible.

const ALL: chrome.webRequest.RequestFilter = { urls: ['<all_urls>'] };

/**
 * A DY request worth logging. CORS preflights (OPTIONS) are the browser asking permission for
 * the real call that follows, so they'd only show each API call twice.
 */
function dyRequest(url: string, method: string): boolean {
  return method !== 'OPTIONS' && !!classifyDyUrl(url);
}

/** The page request last logged in each tab, so a redirect updates it instead of adding a page. */
const lastPageRequest = new Map<number, string>();

/**
 * What each tab showed before a main-frame request, by request ID: Chrome also asks for pages ahead
 * of a click (speculation rules, its own preloading), and then the tab stays where it was. Only the
 * request's Sec-Purpose header, sent after the request is logged, tells the two apart.
 */
const shownBefore = new Map<string, { tabId: number; page: string | undefined; request: string | undefined }>();

/** Main-frame requests Chrome made ahead of a click, so their responses aren't taken for the page's. */
const aheadRequests = new Set<string>();

/** 'prefetch' or 'prerender' when Chrome asked for a page ahead of a click, from Sec-Purpose. */
function aheadOfClick(headers: chrome.webRequest.HttpHeader[] | undefined): 'prefetch' | 'prerender' | null {
  const purpose = [...headerValues(headers, 'sec-purpose'), ...headerValues(headers, 'purpose')].join(';').toLowerCase();
  if (!purpose.includes('prefetch')) return null;
  return purpose.includes('prerender') ? 'prerender' : 'prefetch';
}

/** Per tab: which cookie changes get a row (identity cookies on every change, others once a page). */
const cookieFilters = new Map<number, CookieFilter>();

function cookieFilter(tabId: number): CookieFilter {
  let f = cookieFilters.get(tabId);
  if (!f) cookieFilters.set(tabId, (f = new CookieFilter()));
  return f;
}

function headerValues(headers: chrome.webRequest.HttpHeader[] | undefined, name: string): string[] {
  return (headers ?? []).filter((h) => h.name.toLowerCase() === name).map((h) => h.value ?? '');
}

function cookieNames(headers: chrome.webRequest.HttpHeader[] | undefined): string[] {
  return headerValues(headers, 'cookie')
    .flatMap((v) => v.split(';'))
    .map((c) => c.split('=')[0].trim())
    .filter(Boolean);
}

chrome.webRequest.onBeforeRequest.addListener(
  (details): undefined => {
    // Decode now: the body's bytes are only lent to this listener.
    const info = details.method === 'OPTIONS' ? null : classifyDyUrl(details.url);
    const body = info ? decodeRequestBody(details.requestBody as WebRequestBody | undefined) : null;
    // An API call's whole body, fingerprinted, pairs it with the answer the page watcher saw.
    const sent = info && API_KINDS.has(info.kind) ? requestBodyText(details.requestBody as WebRequestBody | undefined) : null;
    const bodyHash = sent === null ? undefined : hash53(sent);
    void (async () => {
      await ready;
      if (details.type === 'main_frame' && details.tabId >= 0) {
        const redirected = lastPageRequest.get(details.tabId) === details.requestId;
        if (!redirected) {
          shownBefore.set(details.requestId, { tabId: details.tabId, page: tabPages.get(details.tabId), request: lastPageRequest.get(details.tabId) });
          if (shownBefore.size > 50) shownBefore.delete(shownBefore.keys().next().value!);
        }
        if (isAllowedUrl(details.url)) {
          tabPages.set(details.tabId, details.url);
          if (redirected) {
            // Same request, new URL: the server redirected the page. One page, first URL kept.
            patch(details.tabId, details.requestId, { url: details.url });
          } else {
            lastPageRequest.set(details.tabId, details.requestId);
            cookieFilter(details.tabId).newPage();
            push(details.tabId, { k: 'page', t: details.timeStamp, id: details.requestId, url: details.url, sentDyCookies: [] });
          }
        } else {
          tabPages.delete(details.tabId);
          lastPageRequest.delete(details.tabId);
        }
        saveTabPages();
        return;
      }
      if (!info || !watchedPage(details.tabId, details.initiator)) return;
      push(details.tabId, {
        k: 'dy',
        t: details.timeStamp,
        id: details.requestId,
        url: details.url,
        method: details.method,
        kind: info.kind,
        host: info.host,
        path: info.path,
        region: info.region,
        type: details.type,
        params: queryParams(details.url),
        body,
        ...(bodyHash ? { bodyHash } : {}),
      });
    })();
  },
  ALL,
  ['requestBody'],
);

chrome.webRequest.onSendHeaders.addListener(
  (details) => {
    void (async () => {
      await ready;
      if (details.type === 'main_frame') {
        const ahead = aheadOfClick(details.requestHeaders);
        if (details.tabId >= 0 && isAllowedUrl(details.url)) {
          patch(details.tabId, details.requestId, { sentDyCookies: cookieNames(details.requestHeaders).filter(isDyName), ...(ahead ? { speculative: ahead } : {}) });
        }
        const before = shownBefore.get(details.requestId);
        shownBefore.delete(details.requestId);
        if (ahead) {
          aheadRequests.add(details.requestId);
          if (aheadRequests.size > 50) aheadRequests.delete(aheadRequests.values().next().value!);
        }
        if (ahead && before && before.tabId === details.tabId) {
          // The tab still shows the page it was on: keep watching that one.
          if (before.page) tabPages.set(details.tabId, before.page);
          else tabPages.delete(details.tabId);
          if (before.request) lastPageRequest.set(details.tabId, before.request);
          else lastPageRequest.delete(details.tabId);
          saveTabPages();
        }
        return;
      }
      if (!dyRequest(details.url, details.method) || !watchedPage(details.tabId, details.initiator)) return;
      const sent = cookieNames(details.requestHeaders);
      if (sent.length) patch(details.tabId, details.requestId, { sentCookies: sent });
    })();
  },
  ALL,
  ['requestHeaders', 'extraHeaders'],
);

chrome.webRequest.onHeadersReceived.addListener(
  (details): undefined => {
    void (async () => {
      await ready;
      const page = watchedPage(details.tabId, details.initiator);
      if (!page && !(details.type === 'main_frame' && isAllowedUrl(details.url))) return;
      if (details.type === 'main_frame' && details.tabId >= 0 && isAllowedUrl(details.url)) {
        // The page's security policy, for the Errors page: Chrome tells no extension what it blocks.
        const policies = (name: string) => headerValues(details.responseHeaders, name).flatMap(keepForDy);
        patch(details.tabId, details.requestId, { csp: { enforce: policies('content-security-policy'), report: policies('content-security-policy-report-only') } });
      }
      const cookies = headerValues(details.responseHeaders, 'set-cookie')
        .flatMap((v) => v.split('\n'))
        .map(parseSetCookie)
        .filter((c): c is NonNullable<typeof c> => !!c);
      const info = classifyDyUrl(details.url);
      if (info) {
        if (details.method === 'OPTIONS') return;
        if (cookies.length) patch(details.tabId, details.requestId, { setCookies: cookies });
        // The size of DY's scripts, as sent (compressed), for the Setup page.
        const bytes = Number(headerValues(details.responseHeaders, 'content-length')[0]);
        if ((info.kind === 'script-dynamic' || info.kind === 'script-static') && bytes > 0) patch(details.tabId, details.requestId, { bytes });
        return;
      }
      // The customer's own responses: only DY cookies, and only from the same site as the page.
      const dyCookies = cookies.filter((c) => isDyName(c.name));
      if (!dyCookies.length) return;
      const pageHost = new URL(page ?? details.url).hostname;
      if (siteOf(new URL(details.url).hostname) !== siteOf(pageHost)) return;
      push(details.tabId, {
        k: 'site-set-cookie',
        t: details.timeStamp,
        url: details.url,
        // A page Chrome fetched ahead of a click is not the page the tab shows.
        type: details.type === 'main_frame' && aheadRequests.has(details.requestId) ? 'prefetch' : details.type,
        status: details.statusCode,
        cookies: dyCookies,
      });
    })();
  },
  ALL,
  ['responseHeaders', 'extraHeaders'],
);

chrome.webRequest.onCompleted.addListener(
  (details) => {
    void (async () => {
      await ready;
      if (!dyRequest(details.url, details.method) || !watchedPage(details.tabId, details.initiator)) return;
      patch(details.tabId, details.requestId, { status: details.statusCode, fromCache: details.fromCache, tEnd: details.timeStamp });
    })();
  },
  ALL,
);

chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    void (async () => {
      await ready;
      if (!dyRequest(details.url, details.method) || !watchedPage(details.tabId, details.initiator)) return;
      patch(details.tabId, details.requestId, { error: details.error, tEnd: details.timeStamp });
    })();
  },
  ALL,
);

// ---------------------------------------------------------------------------------------------
// Cookies: a snapshot of the DY cookies once a page has loaded, and every change after that.

function toInfo(c: chrome.cookies.Cookie): CookieInfo {
  return {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
    session: c.session,
    expirationDate: c.expirationDate,
  };
}

// Each tab's cookie store. An incognito tab's cookies live in a store of their own: read without
// its storeId, Chrome answers from the normal profile's store, which can hold none of them.
const tabStores = new Map<number, string>();

async function storeOfTab(tabId: number): Promise<string | undefined> {
  const known = tabStores.get(tabId);
  if (known !== undefined) return known;
  const stores = await chrome.cookies.getAllCookieStores().catch(() => [] as chrome.cookies.CookieStore[]);
  for (const s of stores) for (const id of s.tabIds) tabStores.set(id, s.id);
  return tabStores.get(tabId);
}

chrome.tabs.onRemoved.addListener((tabId) => tabStores.delete(tabId));

async function snapshotCookies(tabId: number, url: string): Promise<void> {
  if (!isAllowedUrl(url)) return;
  const storeId = await storeOfTab(tabId);
  const all = await chrome.cookies.getAll(storeId ? { url, storeId } : { url }).catch(() => [] as chrome.cookies.Cookie[]);
  push(tabId, { k: 'cookies', t: Date.now(), url, cookies: all.filter((c) => isDyName(c.name)).map(toInfo) });
}

chrome.cookies.onChanged.addListener((change) => {
  if (!isDyName(change.cookie.name)) return;
  // Chrome reports an overwrite as a removal followed by the new value: the new value is enough.
  if (change.removed && change.cause === 'overwrite') return;
  void (async () => {
    await ready;
    const domain = change.cookie.domain.replace(/^\./, '');
    for (const [tabId, page] of tabPages) {
      if (!isAllowedUrl(page)) continue;
      const host = new URL(page).hostname;
      if (siteOf(host) !== siteOf(domain)) continue;
      // A change in another cookie store (an incognito window's, or the normal one's) isn't this tab's.
      const store = await storeOfTab(tabId);
      if (store !== undefined && change.cookie.storeId && store !== change.cookie.storeId) continue;
      const c = change.cookie;
      if (!cookieFilter(tabId).keep(c.name, c.domain, c.path, c.value, change.removed)) continue;
      push(tabId, { k: 'cookie-change', t: Date.now(), cookie: toInfo(c), removed: change.removed, cause: change.cause });
    }
  })();
});

// ---------------------------------------------------------------------------------------------
// Messages from the bridge and the panel.

chrome.runtime.onMessage.addListener((msg: ToBackground, sender, sendResponse) => {
  if (msg.type === 'notes') {
    // On arrival, before anything else: how far ahead the page's clock looks against ours.
    const arrived = Date.now();
    const tabId = sender.tab?.id;
    if (tabId === undefined) return;
    const cs = typeof msg.sentAt === 'number' && Number.isFinite(msg.sentAt) ? Math.round((msg.sentAt - arrived) * 10) / 10 : null;
    const doc = typeof msg.doc === 'string' ? msg.doc.slice(0, 40) : null;
    void (async () => {
      await ready;
      if (sender.tab?.url && isAllowedUrl(sender.tab.url) && !tabPages.has(tabId)) {
        tabPages.set(tabId, sender.tab.url);
        saveTabPages();
      }
      for (const n of msg.notes as WatcherNote[]) {
        // A page's clock can run seconds apart from the browser's (seen 6.7 s on a live site), which
        // would put its notes on the wrong page load. Shift them onto the browser's clock, the one
        // network requests are timed by; the panel refines the shift per page document (alignNotes).
        const clock = cs !== null && doc ? { t: n.t - cs, cs, doc } : { t: n.t };
        // An Experience API answer arrives whole: keep what the checks read, and the start of its text.
        const data = n.kind === 'fetch-response' || n.kind === 'xhr-response' ? compactApiNote(n.data) : n.data;
        push(tabId, { k: 'note', ...clock, url: n.url, kind: n.kind, data });
        if (n.kind === 'load') {
          void snapshotCookies(tabId, n.url);
          setTimeout(() => void snapshotCookies(tabId, n.url), 4000);
        }
      }
    })();
    return;
  }
  if (msg.type === 'sync') {
    // The panel waits for this before reloading a newly allowed page, so the watcher is in place.
    void syncContentScripts().then(() => sendResponse(true));
    return true;
  }
  if (msg.type === 'clear') {
    // The journey so far is kept as an earlier visit first (a run's tab never makes one).
    const keep = runTabs.has(msg.tabId) ? Promise.resolve() : endVisit(msg.tabId, msg.reason === 'new-visitor' ? 'new-visitor' : 'cleared');
    void keep
      .catch(() => undefined)
      .then(() => {
        pending.delete(msg.tabId);
        pendingPatches.delete(msg.tabId);
        findingKeys.set(msg.tabId, []);
        return chrome.storage.session.remove([logKey(msg.tabId), seenKey(msg.tabId)]);
      })
      .then(() => updateBadge(msg.tabId))
      .then(() => sendResponse(true));
    return true;
  }
  if (msg.type === 'run-tab') {
    if (msg.on) runTabs.add(msg.tabId);
    else runTabs.delete(msg.tabId);
    void chrome.storage.session.set({ [RUN_TABS_KEY]: [...runTabs] }).then(() => sendResponse(true));
    return true;
  }
  if (msg.type === 'run-pause') {
    if (msg.text) pausedTabs.set(msg.tabId, msg.text);
    else pausedTabs.delete(msg.tabId);
    findingKeys.delete(msg.tabId);
    void updateBadge(msg.tabId).then(() => sendResponse(true));
    return true;
  }
  if (msg.type === 'rec-edit') {
    recording = recording.then(() => editRecording(msg.site, msg.edit)).catch(() => undefined);
    void recording.then(() => sendResponse(true));
    return true;
  }
  if (msg.type === 'visit-delete') {
    void deleteVisits(msg.site, msg.id).then((n) => sendResponse(n));
    return true;
  }
  if (msg.type === 'record-now') {
    // Whatever is still waiting to be written first, then the recording.
    void flushing
      .then(() => {
        clearTimeout(recordTimers.get(msg.tabId));
        recordTimers.delete(msg.tabId);
        return (recording = recording.then(() => record(msg.tabId)).catch(() => undefined));
      })
      .then(() => sendResponse(true));
    return true;
  }
  if (msg.type === 'show-on-page') {
    // Only ever when the TAM presses Show on page: the bridge draws a box of its own over the page.
    const { type: _type, tabId, ...what } = msg;
    void chrome.tabs
      .sendMessage(tabId, { type: 'show-on-page', ...what })
      .catch((e: unknown): ShowOnPageResult => ({ found: false, error: String(e) }))
      .then((r) => sendResponse(r));
    return true;
  }
  if (msg.type === 'click-test') {
    // Logged at the moment of the click, so it sits above the DY event the click causes.
    const at = Date.now();
    void chrome.tabs
      .sendMessage(msg.tabId, { type: 'click-test', selector: msg.selector })
      .then((result: ClickTestResult) => result)
      .catch((e: unknown): ClickTestResult => ({ found: false, error: String(e) }))
      .then((result) => {
        push(msg.tabId, { k: 'note', t: at, url: tabPages.get(msg.tabId) ?? '', kind: 'click-test', data: { selector: msg.selector, ...result } });
        sendResponse(result);
      });
    return true;
  }
  return;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTimeout(recordTimers.get(tabId));
  recordTimers.delete(tabId);
  recordLogs.delete(tabId);
  pausedTabs.delete(tabId);
  const wasRun = runTabs.delete(tabId);
  if (wasRun) {
    void chrome.storage.session.set({ [RUN_TABS_KEY]: [...runTabs] });
    forgetTab(tabId);
    pending.delete(tabId);
    pendingPatches.delete(tabId);
  }
  tabPages.delete(tabId);
  lastPageRequest.delete(tabId);
  cookieFilters.delete(tabId);
  findingKeys.delete(tabId);
  badgeLogs.delete(tabId);
  clearTimeout(badgeTimers.get(tabId));
  badgeTimers.delete(tabId);
  saveTabPages();
  // The tab's journey (and a QA run in it) is kept as an earlier visit on its site, then its own copy goes.
  void (async () => {
    await ready;
    if (!wasRun) await endVisit(tabId, 'tab-closed').catch(() => undefined);
    pending.delete(tabId);
    pendingPatches.delete(tabId);
    await chrome.storage.session.remove([logKey(tabId), seenKey(tabId), qaKey(tabId)]);
  })();
});
