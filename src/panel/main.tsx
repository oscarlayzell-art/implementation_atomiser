// The side panel. Before watching: allow the site and reload, so the watcher starts before DY's
// script. While watching: a rail with Home, QA and the check pages (read from the tab's log), then
// Re-check (replay the TAM's browsing and compare with the good run) and the Log (every DY request,
// cookie and page note, and the scripted click test). Open, at the foot of the rail (or a file
// dropped anywhere on the panel), reads a HAR or a saved log instead of the tab, until Close.
// Each tab has a panel of its own (TabPanel), shown once it has read its tab and kept for a while
// after you leave it, so switching tabs goes straight from one to the next (src/panel/tabs.ts).

import { Component, render, type ComponentChildren } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { dashboardReport } from '../checks/dashboard.ts';
import { checksSeen, qaSeen, fixList, type FixList } from '../checks/fixes.ts';
import { FINDING_PAGES, findingsOf, reportsOf, unseenByPage, type FindingPage } from '../checks/findings.ts';
import type { NoteContext } from '../checks/notes.ts';
import { optionsOf, outcomeLine, qaCounts, qaReport, type QaStepId } from '../checks/qa.ts';
import { compareRuns, coverageOf, liveStepOf, previousRun, qaRunsKey, reviewOf, runFixes, runSecrets, savedStepOf, triageKey, type QaRun, type Triage } from '../checks/qa-runs.ts';
import { validationTicket, type ValidationTicket } from '../checks/validation-ticket.ts';
import { adminUrl } from '../shared/dy.ts';
import { MAX_FILE_BYTES, openFile } from '../shared/har.ts';
import { alignNotes, logKey, qaKey, seenKey, type LogEntry, type PageGroup, type QaState } from '../shared/log.ts';
import { masker, secretsOf } from '../shared/mask.ts';
import { RUN_STATE_KEY } from '../shared/recheck.ts';
import type { PlanStep } from '../checks/recording.ts';
import { targetKey, type ActiveTarget, type ClickTestResult, type ToBackground } from '../shared/messages.ts';
import { hostOf, siteOf, sitePatterns } from '../shared/site.ts';
import { visitsKey, type SiteVisits, type VisitMeta } from '../shared/visits.ts';
import { ApiPage } from './api-page.tsx';
import { ContextPage } from './context-page.tsx';
import { DashboardPage } from './dashboard-page.tsx';
import { ErrorsPage } from './errors-page.tsx';
import { EventsPage } from './events-page.tsx';
import { ExperiencesPage } from './experiences-page.tsx';
import { IdentityPage } from './identity-page.tsx';
import { Atomise, FileContext, FileIcon, LiveContext, LoadGateContext, MaskButton, MaskContext, NoteBase, OpenIcon, PageHeader, RailIcon, ShareContext, useMask, useRemembered, useStored, Waiting, type LoadGate, type OpenedFile, type PageId } from './parts.tsx';
import { QaPage, type ShowRequest } from './qa-page.tsx';
import { attachRun, deleteRun, savePendingRuns, saveRun, setTriage } from './qa-store.ts';
import { ShowBar, useShowMark, type ShowFocus } from './show.tsx';
import { PANEL_LOGO } from './atomise.ts';
import { logMarkOf, readLogMarks } from './log-marks.ts';
import { NewVisitor } from './new-visitor.tsx';
import { originsOf, runner, type RunState } from './runner.ts';
import { clearPageStorage, clearSite, siteOrigins, storeOfTab } from './reset.ts';
import { browserName } from './view.ts';
import { checksOf, readPack } from '../checks/report-pack.ts';
import { isZip, unzip } from '../shared/zip.ts';
import { changedChecks, mainClass, nowStatus, pageLabelOf, ReportBanner, ReportLayer, useReportedMark, useReportFlow, WrongIcon, type ReportContext } from './report.tsx';
import { SetupPage } from './setup-page.tsx';
import { keepTabs, READY_WAIT_MS, shownTab } from './tabs.ts';
import { EarlierVisits, openVisit, visitLine } from './visits-block.tsx';
import { SavedData } from './saved-data.tsx';
import { AccountsPage, type OpenIntent, type OpenSite } from './accounts-page.tsx';
import { isNoise, keyField, oneLine, pageFacts, summarize } from './summary.ts';
import {
  CLICK_WAIT_MS,
  FILTERS,
  detailText,
  entryKey,
  eventsAfter,
  exportFileName,
  exportText,
  fileLine,
  fileWarnings,
  formatOffset,
  groupKey,
  lastUserClick,
  matchesFilter,
  offsetLabel,
  clock,
  missedLoad,
  panelState,
  pathOf,
  rangeOf,
  type Filter,
} from './view.ts';

const NAME = 'Implementation Atomiser';
const VERSION = chrome.runtime.getManifest().version;
/** Stable empty values, so memos keyed on them hold until storage answers. */
/** The page load Setup shows: the one a QA step judged, when a step opened the page; else the current one. */
function shownLoad(groups: PageGroup[], current: PageGroup | null, focus: ShowFocus | null): PageGroup | null {
  if (focus?.show.page === 'setup' && focus.show.load !== null) return groups.find((g) => g.page?.t === focus.show.load) ?? current;
  return current;
}

/** The reasons steps weren't tested, with one set or taken back. */
function reasonsWith(all: Record<string, string> | undefined, id: string, reason: string | null): Record<string, string> {
  const next = { ...(all ?? {}) };
  if (reason) next[id] = reason;
  else delete next[id];
  return next;
}

const NO_RUNS: QaRun[] = [];
const NO_TRIAGE: Triage = {};
const ROW_LIMIT = 400;

type StorageListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;

interface TabInfo {
  tabId: number;
  url: string | null;
}

function send<T>(msg: ToBackground): Promise<T> {
  return chrome.runtime.sendMessage(msg) as Promise<T>;
}

async function readTab(windowId: number): Promise<TabInfo | null> {
  const [tab] = await chrome.tabs.query({ active: true, windowId });
  if (tab?.id === undefined) return null;
  let url = tab.url || tab.pendingUrl || null;
  if (!url) {
    // The "tabs" permission shares every tab's URL (from 0.7.21), so a new site shows its Allow card at
    // once. A build without it saw only sites already allowed, and the toolbar click lent the rest.
    const key = targetKey(windowId);
    const target = (await chrome.storage.session.get(key))[key] as ActiveTarget | undefined;
    if (target?.tabId === tab.id) url = target.url;
  }
  return { tabId: tab.id, url };
}

// ---- Hooks -----------------------------------------------------------------------------------

function useWindowId(): number | null {
  const [id, setId] = useState<number | null>(null);
  useEffect(() => {
    void chrome.windows.getCurrent().then((w) => setId(w.id ?? null));
  }, []);
  return id;
}

/** The tab the panel follows: the active tab in the panel's own window. */
function useActiveTab(windowId: number | null): TabInfo | null {
  const [tab, setTab] = useState<TabInfo | null>(null);
  useEffect(() => {
    if (windowId === null) return;
    let alive = true;
    // Only another tab or another address changes what the panel follows: other tabs loading don't.
    const refresh = (): void => {
      void readTab(windowId).then((t) => alive && setTab((prev) => (prev && t && prev.tabId === t.tabId && prev.url === t.url ? prev : t)));
    };
    const onActivated = (info: chrome.tabs.OnActivatedInfo): void => {
      if (info.windowId === windowId) refresh();
    };
    const onUpdated = (_id: number, change: chrome.tabs.OnUpdatedInfo): void => {
      if (change.url || change.status) refresh();
    };
    const onStorage: StorageListener = (changes, area) => {
      if (area === 'session' && changes[targetKey(windowId)]) refresh();
    };
    refresh();
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.storage.onChanged.addListener(onStorage);
    chrome.permissions.onAdded.addListener(refresh);
    chrome.permissions.onRemoved.addListener(refresh);
    return () => {
      alive = false;
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.storage.onChanged.removeListener(onStorage);
      chrome.permissions.onAdded.removeListener(refresh);
      chrome.permissions.onRemoved.removeListener(refresh);
    };
  }, [windowId]);
  return tab;
}

/**
 * What a tab's panel shows, read together: whether the TAM allowed the extension on the tab's site,
 * the tab's log, the findings opened and the QA journey. Nothing is cleared while the next read is
 * on its way, and the site (host) changes together with the rest, so the panel never shows one
 * site's state under another's name. While `live`, it follows their changes; a panel kept for later
 * holds what it last read, and reads again when its tab is back.
 */
interface TabData {
  host: string | null;
  /** Null when the tab has no site. */
  allowed: boolean | null;
  raw: LogEntry[];
  seen: string[] | undefined;
  qa: QaState | undefined;
}

function useTabData(tab: TabInfo, live: boolean): [TabData | null, (patch: Partial<TabData>) => void] {
  const [data, setData] = useState<TabData | null>(null);
  const host = tab.url ? hostOf(tab.url) : null;
  const { tabId } = tab;
  // Whether the tab changed while its panel was kept for later: if not, coming back reads nothing
  // again (and works nothing out again), so the panel is back as it was, at once.
  const changed = useRef(true);
  const current = useRef(data);
  current.current = data;
  useEffect(() => {
    const keys = [logKey(tabId), seenKey(tabId), qaKey(tabId)];
    const onStorage: StorageListener = (changes, area) => {
      if (area === 'session' && keys.some((k) => changes[k])) changed.current = true;
    };
    const onPermissions = (): void => {
      changed.current = true;
    };
    chrome.storage.onChanged.addListener(onStorage);
    chrome.permissions.onAdded.addListener(onPermissions);
    chrome.permissions.onRemoved.addListener(onPermissions);
    return () => {
      chrome.storage.onChanged.removeListener(onStorage);
      chrome.permissions.onAdded.removeListener(onPermissions);
      chrome.permissions.onRemoved.removeListener(onPermissions);
    };
  }, [tabId]);
  useEffect(() => {
    if (!live) return;
    const keys = { log: logKey(tabId), seen: seenKey(tabId), qa: qaKey(tabId) };
    let alive = true;
    let read = false;
    // Changes that arrive before the read answers are newer than it.
    const early: Partial<TabData> = {};
    const patch = (p: Partial<TabData>): void => {
      if (!alive) return;
      if (read) setData((d) => (d ? { ...d, ...p } : d));
      else Object.assign(early, p);
    };
    const onStorage: StorageListener = (changes, area) => {
      if (area !== 'session') return;
      const p: Partial<TabData> = {};
      if (changes[keys.log]) p.raw = (changes[keys.log].newValue ?? []) as LogEntry[];
      if (changes[keys.seen]) p.seen = changes[keys.seen].newValue as string[] | undefined;
      if (changes[keys.qa]) p.qa = changes[keys.qa].newValue as QaState | undefined;
      if (Object.keys(p).length) patch(p);
    };
    const allowedNow = (): Promise<boolean | null> =>
      host ? chrome.permissions.contains({ origins: sitePatterns(host) }).catch(() => false) : Promise.resolve(null);
    const onPermissions = (): void => void allowedNow().then((allowed) => patch({ allowed }));
    chrome.storage.onChanged.addListener(onStorage);
    chrome.permissions.onAdded.addListener(onPermissions);
    chrome.permissions.onRemoved.addListener(onPermissions);
    if (!changed.current && current.current?.host === host) {
      // Back from being kept, and nothing changed meanwhile.
      read = true;
    } else {
      void Promise.all([allowedNow(), chrome.storage.session.get(Object.values(keys)).catch(() => ({}) as Record<string, unknown>)]).then(([allowed, r]) => {
        if (!alive) return;
        read = true;
        setData({ host, allowed, raw: (r[keys.log] ?? []) as LogEntry[], seen: r[keys.seen] as string[] | undefined, qa: r[keys.qa] as QaState | undefined, ...early });
      });
    }
    return () => {
      // From here, what the tab changes is noted (see above), not followed.
      changed.current = false;
      alive = false;
      chrome.storage.onChanged.removeListener(onStorage);
      chrome.permissions.onAdded.removeListener(onPermissions);
      chrome.permissions.onRemoved.removeListener(onPermissions);
    };
  }, [tabId, host, live]);
  const update = useCallback((p: Partial<TabData>) => setData((d) => (d ? { ...d, ...p } : d)), []);
  return [data, update];
}

/** The tab's log, live from session storage. */
function useLog(tabId: number | null): LogEntry[] {
  const [log, setLog] = useState<LogEntry[]>([]);
  useEffect(() => {
    setLog([]);
    if (tabId === null) return;
    const key = logKey(tabId);
    let alive = true;
    void chrome.storage.session.get(key).then((r) => alive && setLog((r[key] ?? []) as LogEntry[]));
    const onStorage: StorageListener = (changes, area) => {
      if (area === 'session' && changes[key]) setLog((changes[key].newValue ?? []) as LogEntry[]);
    };
    chrome.storage.onChanged.addListener(onStorage);
    return () => {
      alive = false;
      chrome.storage.onChanged.removeListener(onStorage);
    };
  }, [tabId]);
  return log;
}

/** The time, every so often; it holds still in a panel kept for later (off: false). */
function useNow(every: number, on = true): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every, on]);
  return now;
}

/**
 * The time once the clock passes `at`, re-rendering then: a page load settles on time, not at the
 * next tick of useNow. 0 until then.
 */
function useWakeAt(at: number): number {
  const [woke, setWoke] = useState(0);
  useEffect(() => {
    const wait = at - Date.now();
    if (!(wait > 0) || wait > 60_000) return;
    const t = setTimeout(() => setWoke(Date.now()), wait + 20);
    return () => clearTimeout(t);
  }, [at]);
  return woke;
}

/** A replay whose panel stopped refreshing its state this long ago ended with that panel. */
const REPLAY_STALE_MS = 12_000;

/** The QA replay going on (or just ended) on this site: this panel's own, or another window's. */
function useReplay(site: string | null, live = true): RunState | null {
  const [mine, setMine] = useState<RunState | null>(runner.state);
  useEffect(() => {
    const off = runner.subscribe(setMine);
    return () => {
      off();
    };
  }, []);
  const stored = useStored<RunState>('session', RUN_STATE_KEY);
  const now = useNow(3000, live);
  const s = mine ?? stored;
  if (!s || !site || s.site !== site) return null;
  if (s !== mine && s.phase !== 'done' && now - s.at > REPLAY_STALE_MS) return null;
  return s;
}

/** Whether the panel is on screen: findings count as opened only when the TAM can see them. */
function useVisible(): boolean {
  const [visible, setVisible] = useState(document.visibilityState === 'visible');
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

// ---- Copy and download -------------------------------------------------------------------------

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

function downloadText(text: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---- Pieces ----------------------------------------------------------------------------------

/** The logo, top left. A click plays the layers loop once in its place, then the still logo is back. */
function Logo() {
  const [playing, setPlaying] = useState(false);
  const done = useCallback(() => setPlaying(false), []);
  return (
    <button type="button" class="logo-btn" aria-label="Play the logo animation" title="Play the logo animation" onClick={() => setPlaying(true)}>
      <span class={playing ? 'logo logo--playing' : 'logo'} aria-hidden="true">
        {Array.from({ length: 9 }, (_, i) => (
          <i key={i} />
        ))}
      </span>
      {/* 54 px leaves the 32 px tile room to turn and open; it is drawn as this logo, so nothing jumps at either end. */}
      {playing && <Atomise kind="layers" size={54} glow={false} once onDone={done} look={PANEL_LOGO} />}
    </button>
  );
}

function StateCard(props: { title: string; text: string; children?: ComponentChildren }) {
  return (
    <section class="state" aria-live="polite">
      <h2>{props.title}</h2>
      <p>{props.text}</p>
      {props.children}
    </section>
  );
}

function Facts({ group }: { group: PageGroup }) {
  const f = pageFacts(group.entries);
  return (
    <section class="facts-wrap" aria-label="This page load">
      <div class="facts">
        <span class="dsi-fact">
          Section <b>{f.sectionId ?? 'not seen yet'}</b>
        </span>
        {f.region && (
          <span class="dsi-fact">
            ID says <b>{f.region}</b>
          </span>
        )}
        {f.hostRegions.length > 0 && (
          <span class="dsi-fact">
            Hosts <b>{f.hostRegions.join(', ')}</b>
          </span>
        )}
        {f.context && (
          <span class="dsi-fact">
            Context <b>{f.context}</b>
          </span>
        )}
        <span class="dsi-fact">
          uia <b>{f.pageviews}</b>
        </span>
        <span class="dsi-fact">
          dpx <b>{f.events}</b>
        </span>
        <span class="dsi-fact">
          Choose <b>{f.chooses}</b>
        </span>
      </div>
      <EventNames names={f.eventNames} />
      {/* The line is there before the section is seen, so the link arriving doesn't move the page. */}
      {f.sectionId ? (
        <a class="admin-link" href={adminUrl(f.sectionId)} target="_blank" rel="noreferrer">
          Open section {f.sectionId} in DY admin
        </a>
      ) : (
        <span class="admin-link muted">DY admin link once the section is seen</span>
      )}
    </section>
  );
}

/** The page's dpx events by name, such as Add to Cart ×3. */
function EventNames({ names }: { names: Array<[string, number]> }) {
  if (!names.length) return null;
  return (
    <p class="event-names">
      {names.map(([name, n], i) => (
        <span key={name}>
          {i > 0 && ' · '}
          <b>{name}</b>
          {n > 1 && <span class="times"> ×{n}</span>}
        </span>
      ))}
    </p>
  );
}

interface ClickRun {
  at: number;
  selector: string;
  result: ClickTestResult;
}

/**
 * The scripted click test: the TAM clicks something on the page (such as Add to basket), then
 * repeats it from here as a script would, and sees whether DY sent the same event again.
 * The re-check will rely on scripted clicks, so this tells us whether a site accepts them.
 */
function ClickTest(props: { log: LogEntry[]; tabId: number; now: number }) {
  const last = lastUserClick(props.log);
  const [run, setRun] = useState<ClickRun | null>(null);
  const [selector, setSelector] = useState('');
  const [busy, setBusy] = useState(false);

  async function go(sel: string): Promise<void> {
    setBusy(true);
    const at = Date.now();
    const result = await send<ClickTestResult>({ type: 'click-test', tabId: props.tabId, selector: sel }).catch(
      (e: unknown): ClickTestResult => ({ found: false, error: String(e) }),
    );
    setRun({ at, selector: sel, result });
    setBusy(false);
  }

  function submit(ev: Event): void {
    ev.preventDefault();
    const sel = selector.trim();
    if (sel) void go(sel);
  }

  const after = run?.result.found ? eventsAfter(props.log, run.at) : [];
  const waiting = !!run?.result.found && !after.length && props.now - run.at < CLICK_WAIT_MS;

  return (
    <section class="click-test" aria-label="Scripted click test">
      <span class="dsi-label">Scripted click test</span>
      {last ? (
        <p class="click-last">
          Your last click: <b>{last.data.tag}</b>
          {last.data.text && ` "${last.data.text}"`} <time>{clock(last.t)}</time>
        </p>
      ) : (
        <p class="note">Click something on the page, such as Add to basket. It shows up here to repeat as a scripted click.</p>
      )}
      {last && !last.data.selector && <p class="note">That element has no unique CSS selector. Try the selector box below.</p>}
      {last?.data.selector && (
        <button type="button" class="btn btn--primary" disabled={busy} onClick={() => void go(last.data.selector!)}>
          Repeat it as a scripted click
        </button>
      )}
      {run && (
        <p class="click-result" role="status">
          {!run.result.found
            ? run.result.error
              ? `Couldn't click: ${run.result.error}`
              : `Nothing on the page matches ${run.selector} now.`
            : after.length
              ? `Clicked. DY sent ${after.map((e) => `${summarize(e).text} (${formatOffset(e.t - run.at)})`).join(', ')}.`
              : waiting
                ? 'Clicked. Waiting for DY…'
                : `Clicked${run.result.shown === false ? ' a hidden element' : ''}, but DY sent nothing within ${CLICK_WAIT_MS / 1000} seconds. The site may ignore scripted clicks here.`}
        </p>
      )}
      <details>
        <summary>Use a CSS selector instead</summary>
        <form class="selector-form" onSubmit={submit}>
          <label for={`selector-${props.tabId}`}>CSS selector</label>
          <input
            id={`selector-${props.tabId}`}
            value={selector}
            placeholder="button.add-to-cart"
            spellcheck={false}
            autocomplete="off"
            onInput={(ev) => setSelector((ev.target as HTMLInputElement).value)}
          />
          <button type="submit" class="btn" disabled={busy}>
            Click it
          </button>
        </form>
      </details>
    </section>
  );
}

function Row({ e, group, open, onToggle }: { e: LogEntry; group: PageGroup; open: boolean; onToggle: () => void }) {
  const mask = useMask();
  const s = summarize(e);
  const key = keyField(e);
  if (mask.on) {
    s.text = mask.text(s.text);
    if (s.sub) s.sub = mask.text(s.sub);
    if (key) key.value = mask.json(key.value);
  }
  const tagClass = s.style === 'plain' ? 'dsi-tag' : `dsi-tag dsi-tag--${s.style}`;
  return (
    <li>
      <button type="button" class="row" aria-expanded={open} onClick={onToggle}>
        <time>{offsetLabel(e, group.page)}</time>
        <span class={tagClass}>{s.tag}</span>
        <span class="text">
          {s.text}
          {key && (
            <code class="row-key">
              <span>{key.label}</span> {oneLine(key.value)}
            </code>
          )}
          {s.sub && <small>{s.sub}</small>}
        </span>
      </button>
      {open && (
        <div class="detail">
          {key && (
            <>
              <h4 class="detail-label">{key.label}</h4>
              <pre class="dsi-code detail-key">{JSON.stringify(key.value, null, 2)}</pre>
              <h4 class="detail-label">Everything in this request</h4>
            </>
          )}
          <pre class="dsi-code">{detailText(mask.json(e))}</pre>
        </div>
      )}
    </li>
  );
}

function PageSection(props: {
  group: PageGroup;
  number: number;
  latest: boolean;
  open: boolean;
  onToggle: () => void;
  filter: Filter;
  openRows: Set<string>;
  onToggleRow: (key: string) => void;
}) {
  const { group, number, latest, open, filter } = props;
  const [showAll, setShowAll] = useState(false);
  const rows = group.entries.filter((e) => !isNoise(e, filter === 'notes') && matchesFilter(e, filter));
  const shown = showAll ? rows : rows.slice(0, ROW_LIMIT);
  const label = group.page ? (latest ? 'Latest page' : `Page ${number}`) : 'Before a page load';
  const where = group.page ? pathOf(group.page.url) : '';
  const names = useMemo(() => pageFacts(group.entries).eventNames, [group]);
  return (
    <section class="page">
      <button type="button" class="page-head" aria-expanded={open} onClick={props.onToggle}>
        <span class="dsi-label">{label}</span>
        <span class="url">{where}</span>
        <span class="count">
          {group.page ? `${clock(group.page.t)} · ` : ''}
          {rows.length}
        </span>
        <svg class="chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
      {!latest && <EventNames names={names} />}
      {open &&
        (rows.length ? (
          <>
            <ul class="rows">
              {shown.map((e, i) => {
                const key = entryKey(e);
                return (
                  <Row
                    key={`${key}#${i}`}
                    e={e}
                    group={group}
                    open={props.openRows.has(key)}
                    onToggle={() => props.onToggleRow(key)}
                  />
                );
              })}
            </ul>
            {rows.length > shown.length && (
              <button type="button" class="btn" onClick={() => setShowAll(true)}>
                Show all {rows.length} rows
              </button>
            )}
          </>
        ) : (
          <p class="empty">Nothing for this filter on this page yet.</p>
        ))}
    </section>
  );
}

// ---- The panel -------------------------------------------------------------------------------

const PAGES: Array<{ id: PageId; label: string }> = [
  { id: 'accounts', label: 'Accounts' },
  { id: 'home', label: 'Home' },
  { id: 'qa', label: 'QA' },
  { id: 'setup', label: 'Setup' },
  { id: 'context', label: 'Context' },
  { id: 'events', label: 'Events' },
  { id: 'api', label: 'API' },
  { id: 'experiences', label: 'Experiences' },
  { id: 'identity', label: 'Identity' },
  { id: 'errors', label: 'Errors' },
];

const isFindingPage = (p: PageId): p is FindingPage => (FINDING_PAGES as string[]).includes(p);

interface LogViewProps {
  log: LogEntry[];
  groups: PageGroup[];
  filter: Filter;
  onFilter: (f: Filter) => void;
  openRows: Set<string>;
  onToggleRow: (key: string) => void;
  pageOpen: Map<string, boolean>;
  onTogglePage: (key: string, open: boolean) => void;
}

/** The filters and the rows of every page load, newest first. */
function LogList(props: LogViewProps) {
  const { log, groups, filter } = props;
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { events: 0, all: 0, dy: 0, cookies: 0, notes: 0 };
    for (const e of log) {
      if (e.k === 'page') continue;
      for (const f of FILTERS) if (!isNoise(e, f.id === 'notes') && matchesFilter(e, f.id)) c[f.id]++;
    }
    return c;
  }, [log]);
  const ordered = [...groups].reverse();
  return (
    <>
      <div class="filters" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button type="button" key={f.id} class="dsi-filter" aria-pressed={filter === f.id} onClick={() => props.onFilter(f.id)}>
            {f.label} <span class="dsi-mono">{counts[f.id]}</span>
          </button>
        ))}
      </div>
      <div class="pages">
        {ordered.map((g, i) => {
          const key = groupKey(g);
          const open = props.pageOpen.get(key) ?? i === 0;
          return (
            <PageSection
              key={key}
              group={g}
              number={groups.length - i}
              latest={i === 0}
              open={open}
              onToggle={() => props.onTogglePage(key, !open)}
              filter={filter}
              openRows={props.openRows}
              onToggleRow={props.onToggleRow}
            />
          );
        })}
      </div>
    </>
  );
}

function Footer(props: {
  status: string;
  hasLog: boolean;
  allowed: boolean | null;
  site: string | null;
  onCopy: () => void;
  onDownload: () => void;
  /** Left out for a file: the file isn't the tab's log. */
  onClear?: () => void;
  onRemove?: () => void;
  note?: string;
}) {
  return (
    <footer class="foot">
      <p class="note status" role="status">
        {props.status}
      </p>
      {props.hasLog && (
        <div class="actions">
          <button type="button" class="btn" onClick={props.onCopy}>
            Copy log
          </button>
          <button type="button" class="btn" onClick={props.onDownload}>
            Download log
          </button>
          {props.onClear && (
            <button type="button" class="btn" onClick={props.onClear}>
              Clear log
            </button>
          )}
        </div>
      )}
      <p class="note">
        {props.note ?? 'Watches only. Nothing leaves this browser. When the tab closes, its journey is kept under Earlier visits on Home.'}
        {props.allowed && props.site && props.onRemove && (
          <>
            {' '}
            <button type="button" class="link" onClick={props.onRemove}>
              Stop running on {props.site}
            </button>
          </>
        )}
      </p>
    </footer>
  );
}

/** The pages, then the Log, and Open at the foot. */
function Rail(props: {
  page: PageId;
  onPage: (p: PageId) => void;
  unseen: Record<FindingPage, number>;
  qa: { done: number; total: number } | null;
  /** The opened file: the logo carries a file badge. */
  file: OpenedFile | null;
  site: string | null;
  onOpen: () => void;
  masked: boolean;
  onMask: (on: boolean) => void;
  /** Spot something wrong (0.8): pressed while a report is being made. */
  reporting: boolean;
  onReport: () => void;
  /** My accounts at the top: not while a file is open (it reads the file, not this browser). */
  accounts?: boolean;
}) {
  const { page, unseen, qa, file } = props;
  const pages = props.accounts === false ? PAGES.filter((p) => p.id !== 'accounts') : PAGES;
  const watching = `Watching ${props.site ?? 'this tab'}`;
  return (
    <nav class="dsi-rail rail" aria-label="Atomiser pages">
      <div class="rail-inner">
        <div class="rail-logo">
          <Logo />
          {file ? (
            <span class="logo-file" role="img" aria-label={`Reading ${file.name}`} title={`Reading ${file.name}`}>
              <FileIcon size={11} />
            </span>
          ) : (
            <span class="live-dot" role="img" aria-label={watching} title={watching} />
          )}
        </div>
        {pages.map((p) => {
          const n = isFindingPage(p.id) ? unseen[p.id] : 0;
          const qaMark = p.id === 'qa' && qa ? `${qa.done}/${qa.total}` : null;
          return [
            <button
              type="button"
              key={p.id}
              class="dsi-rail-item"
              aria-current={page === p.id ? 'page' : undefined}
              aria-label={n ? `${p.label}, ${n} new ${n === 1 ? 'finding' : 'findings'}` : qaMark ? `${p.label}, ${qa!.done} of ${qa!.total} steps` : undefined}
              onClick={() => props.onPage(p.id)}
            >
              <span class="rail-icon">
                <RailIcon id={p.id} />
                {n > 0 && <span class="rail-dot" aria-hidden="true" />}
              </span>
              {qaMark ? <span class="rail-qa dsi-mono">{qaMark}</span> : p.label}
            </button>,
            p.id === 'accounts' && <span key="accounts-rule" class="rail-rule" aria-hidden="true" />,
          ];
        })}
        <span class="rail-rule" aria-hidden="true" />
        <button type="button" class="dsi-rail-item" aria-current={page === 'log' ? 'page' : undefined} onClick={() => props.onPage('log')}>
          <span class="rail-icon">
            <RailIcon id="log" />
          </span>
          Log
        </button>
        <button
          type="button"
          class="dsi-rail-item rail-open"
          title={file ? 'Open another HAR or saved log' : 'Open a HAR or a saved log'}
          aria-label={file ? 'Open another HAR or saved log' : 'Open a HAR or a saved log'}
          onClick={props.onOpen}
        >
          <span class="rail-icon">
            <OpenIcon />
          </span>
          Open
        </button>
        <button
          type="button"
          class="dsi-rail-item rail-wrong"
          aria-pressed={props.reporting}
          title={props.reporting ? 'Stop the report' : 'Spot something wrong? Make a report pack for the Atomiser team'}
          aria-label={props.reporting ? 'Stop the report' : 'Spot something wrong? Make a report pack'}
          onClick={props.onReport}
        >
          <span class="rail-icon">
            <WrongIcon size={18} />
          </span>
          Wrong?
        </button>
        <MaskButton on={props.masked} onToggle={props.onMask} class="icon-btn mask-btn rail-mask" />
      </div>
    </nav>
  );
}

// ---- Opening a file ---------------------------------------------------------------------------

function UploadIcon({ size = 20 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 15V4M7.5 8.5L12 4l4.5 4.5" />
      <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

function CloseIcon({ size = 13 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** 42 MB, 1.5 MB, 320 KB */
function sizeOf(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 10) return `${Math.round(mb)} MB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

interface FileProblem {
  name: string;
  text: string;
}

/** Which file every page reads, what it holds and what it leaves out, with Close. */
function FileBanner({ file, onClose }: { file: OpenedFile; onClose: () => void }) {
  return (
    <section class="file-banner" aria-label="Opened file">
      <div class="file-banner-top">
        <FileIcon size={16} />
        <span class="file-name" title={file.name}>
          {file.visit ? (file.visit.incognito ? 'Incognito visit' : 'Visit') : file.name}
        </span>
        <button type="button" class="btn file-close" onClick={onClose}>
          <CloseIcon />
          Close
        </button>
      </div>
      <span class="file-line">
        {file.visit ? `${rangeOf(file.visit.since, file.visit.until)} · ${visitLine(file.visit)} · kept by ${file.summary.savedBy}` : fileLine(file.summary)}
      </span>
      {fileWarnings(file.summary).map((w) => (
        <span key={w} class="file-warn">
          {w}
        </span>
      ))}
      {/* The two mistakes the guide prevents: no cookies, or recording begun after the page loaded. */}
      {file.summary.kind === 'har' && (file.summary.noCookies || !file.summary.pages) && (
        <span class="file-line">
          <DevGuide lead="For another recording, send the site’s developers the guide:" />
        </span>
      )}
    </section>
  );
}

/** A file that couldn't be opened. */
function FileNotice({ problem, onDismiss }: { problem: FileProblem; onDismiss: () => void }) {
  return (
    <div class="file-notice" role="alert">
      <p>
        <b>Couldn’t open {problem.name}.</b> {problem.text}
      </p>
      <button type="button" class="icon-btn" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}>
        <CloseIcon />
      </button>
    </div>
  );
}

/** While a file is dragged over the panel: it opens wherever it's dropped. */
function DropOverlay() {
  return (
    <div class="drop-overlay" aria-hidden="true">
      <div class="drop-card">
        <span class="drop-icon">
          <UploadIcon size={22} />
        </span>
        <b>Drop to open</b>
        <span>A .har from Chrome, or a log the Atomiser saved</span>
      </div>
    </div>
  );
}

/** While the file is read and turned into a log (a large HAR takes a few seconds). */
function ReadingCard({ name, bytes }: { name: string; bytes: number }) {
  return (
    <div class="drop-overlay drop-overlay--reading" role="status">
      <div class="reading-card">
        <span class="reading-icon">
          <FileIcon size={16} />
        </span>
        <span class="reading-text">
          <span class="file-name">{name}</span>
          <span class="muted">Reading {sizeOf(bytes)}…</span>
          <span class="reading-bar" aria-hidden="true">
            <i />
          </span>
        </span>
      </div>
    </div>
  );
}

/** Before any site is open: open a HAR or a saved log instead, and how to record a HAR. */
/** The one-page guide for a site's developers on recording a HAR and sending it, shipped in the
 * extension (guides/record-a-har.html, rendered to PDF and PNG by npm run guide). */
const GUIDE = 'guides/record-a-har';
const GUIDE_NAME = 'How to record a HAR file';
const guideUrl = (ext: 'pdf' | 'png') => chrome.runtime.getURL(`${GUIDE}.${ext}`);

function DownloadIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5" />
      <path d="M5 19h14" />
    </svg>
  );
}

/** Download links for the developers' guide: a card, or one line after `lead`. */
function DevGuide({ lead }: { lead?: string }) {
  const pdf = (
    <a class={lead ? 'link' : 'btn'} href={guideUrl('pdf')} download={`${GUIDE_NAME}.pdf`}>
      {!lead && <DownloadIcon />}
      PDF
    </a>
  );
  const png = (
    <a class={lead ? 'link' : 'btn'} href={guideUrl('png')} download={`${GUIDE_NAME}.png`}>
      {!lead && <DownloadIcon />}
      {lead ? 'image' : 'Image'}
    </a>
  );
  if (lead) {
    return (
      <span class="guide-line">
        {lead} {pdf} or {png}.
      </span>
    );
  }
  return (
    <div class="guide">
      <span class="guide-icon">
        <FileIcon size={16} />
      </span>
      <span class="guide-text">
        <b>Guide for the site’s developers</b>
        <span>How to record a HAR and send it, on one page. Theirs to keep.</span>
      </span>
      <span class="guide-actions">
        {pdf}
        {png}
      </span>
    </div>
  );
}

function OpenCard({ onChoose, short }: { onChoose: () => void; short?: boolean }) {
  const choose = (
    <button type="button" class="btn btn--primary" onClick={onChoose}>
      <OpenIcon size={16} />
      Choose a file
    </button>
  );
  return (
    <section class="state open-card" aria-label="Open a HAR or a saved log">
      <h2>Or open a HAR or a saved log</h2>
      <p>For a site you can’t browse yourself. Every page then reads the file instead of a tab.</p>
      {short ? (
        <>
          <div>{choose}</div>
          <p class="note">
            <DevGuide lead="Need one from the site’s developers? Send them the guide:" />
          </p>
        </>
      ) : (
        <>
          <div class="drop-zone">
            <span class="drop-icon">
              <UploadIcon />
            </span>
            <b>Drop a file here</b>
            <span class="muted">A .har from Chrome, or a log the Atomiser saved (.json)</span>
            {choose}
          </div>
          <div class="open-steps">
            <h3>Recording a HAR</h3>
            <ol>
              <li>
                Open Chrome DevTools on the <b>Network</b> tab before loading the site, and tick <b>Preserve log</b>.
              </li>
              <li>Walk the journey: home, a category, a product, add to cart.</li>
              <li>
                Click <b>Export HAR</b>. For the Identity checks, first turn on <b>Allow to generate HAR with sensitive data</b> in DevTools’ settings
                (Preferences, Network), then use <b>Export HAR (with sensitive data)</b>. That file holds the visitor’s cookies: ask for one from a test account or an incognito window.
              </li>
            </ol>
          </div>
          <DevGuide />
        </>
      )}
      <p class="note">The file is read in this browser. Nothing is uploaded.</p>
    </section>
  );
}

/** Files dragged over the panel: true while one is over it. A file dropped anywhere on the panel opens. */
function useFileDrop(onFiles: (files: File[]) => void): boolean {
  const [over, setOver] = useState(false);
  const handler = useRef(onFiles);
  handler.current = onFiles;
  useEffect(() => {
    let depth = 0;
    const carriesFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const enter = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      depth++;
      setOver(true);
    };
    const move = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      // Without this, Chrome opens a dropped file in the panel in place of the Atomiser.
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) handler.current(files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', move);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', move);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);
  return over;
}

/** A report pack opens on the page it was made on; any other file on Home. */
function openingPage(file: OpenedFile): PageId {
  const p = file.report?.where.panelPage as PageId | undefined;
  return p && p !== 'accounts' && (PAGES.some((x) => x.id === p) || p === 'log') ? p : 'home';
}

/** Every page, read from an opened HAR or saved log instead of the tab, under a banner with Close. */
function FileView(props: { file: OpenedFile; onClose: () => void; onOpen: () => void; notice: ComponentChildren; masked: boolean; onMask: (on: boolean) => void }) {
  const { file, masked, onMask: setMasked } = props;
  // A saved log was exported as stored, so its notes are aligned like the tab's. A HAR's are already on one clock.
  const log = useMemo(() => alignNotes(file.log), [file]);
  // A report pack opens on the page it was made on.
  const [page, setPage] = useState<PageId>(() => openingPage(file));
  const [filter, setFilter] = useState<Filter>('events');
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const [pageOpen, setPageOpen] = useState<Map<string, boolean>>(new Map());
  const [status, setStatus] = useState('');
  // An earlier visit with a go-live QA run in it opens on that run.
  const [skipped, setSkipped] = useState<QaStepId[]>((file.visit?.qa?.skipped ?? []) as QaStepId[]);
  // Findings opened, for the dots: kept only while the file is open.
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());

  const reports = useMemo(() => reportsOf(log), [log]);
  const { groups, current } = reports;
  const latest = groups.length ? groups[groups.length - 1] : null;
  const dash = useMemo(() => dashboardReport(reports), [reports]);
  const findings = useMemo(() => findingsOf(reports), [reports]);
  const unseen = useMemo(() => unseenByPage(findings, seen), [findings, seen]);
  const secrets = useMemo(() => secretsOf(log), [log]);
  const mask = useMemo(() => masker(masked, secrets), [masked, secrets]);
  const site = file.summary.site;
  const kindWord = file.summary.kind === 'har' ? 'a HAR' : 'a log';
  const noteBase = useMemo<NoteContext>(
    () => ({
      sectionId: dash.sectionId,
      version: VERSION,
      page: current?.page ? { url: current.page.url, t: current.page.t } : null,
      source: `${file.name}, ${kindWord} saved by ${file.summary.savedBy}`,
    }),
    [dash.sectionId, current, file, kindWord],
  );
  // The whole file is the journey, so the QA steps read it from its first entry (a visit's QA run, from its start).
  const first = useMemo(() => log.reduce((m, e) => Math.min(m, e.t), Infinity), [log]);
  const qaSince = file.report?.qa?.since ?? file.visit?.qa?.since ?? (Number.isFinite(first) ? first : 0);
  // Clicks marked found or not in DY's API logs on the API page: read again on each page change.
  const logMarks = useMemo(readLogMarks, [page]);
  const qaRun = useMemo(() => qaReport(log, qaSince, optionsOf({ ...(file.visit?.qa ?? {}), skipped }, logMarkOf(reports.api, logMarks))), [log, qaSince, skipped, reports, logMarks, file]);
  // Show on <Page>: the page a QA step or fix opened, and the row it was judged on.
  const [focus, setFocus] = useState<ShowFocus | null>(null);
  const [qaView, setQaView] = useState<{ tab: 'steps' | 'fixes'; n: number; fix?: string; step?: string } | null>(null);
  useShowMark(focus, page);
  useEffect(() => {
    if (focus && page !== focus.show.page) setFocus(null);
  }, [page]);
  const showOn = (r: ShowRequest): void => {
    setFocus({ ...r, n: Date.now() });
    setPage(r.show.page);
  };
  // Share: the fix list, built on the click, with the account manager's choices for the site. The
  // whole file is the journey, so QA shares the same list.
  const triage = useStored<Triage>('local', site ? triageKey(site) : null) ?? NO_TRIAGE;
  const logMark = useMemo(() => logMarkOf(reports.api, logMarks), [reports, logMarks]);
  const fixes = useCallback((): FixList => fixList(log, { version: VERSION, reports, source: noteBase.source, logMark }), [log, reports, noteBase, logMark]);
  const share = useCallback((): FixList => reviewOf(fixes(), { triage }), [fixes, triage]);
  // QA shares what its steps caught too.
  const qaFixes = useCallback((): FixList => fixList(log, { version: VERSION, reports, source: noteBase.source, logMark, qa: qaRun }), [log, reports, noteBase, logMark, qaRun]);
  const qaShare = useCallback((): FixList => reviewOf(qaFixes(), { triage }), [qaFixes, triage]);
  // "How long ago" reads from the end of the file, not from today.
  const now = file.summary.last ?? Date.now();

  // Spot something wrong (0.8), on a file too; and a report pack opened: its item outlined, then and now.
  const flow = useReportFlow(page);
  const reportCtx = (): ReportContext => ({
    page,
    pageLabel: pageLabelOf(page),
    site,
    url: current?.page?.url ?? groups.find((g) => g.page)?.page?.url ?? null,
    version: VERSION,
    logText: exported,
    entries: file.log.length,
    loads: groups.length,
    reports,
    dash,
    qa: qaRun,
    qaSaved: null,
    source: { kind: file.visit ? 'visit' : file.summary.kind === 'har' ? 'har' : 'log', name: file.name, savedBy: file.summary.savedBy, incognito: file.visit ? !!file.visit.incognito : null },
    tabId: null,
    windowId: null,
    triage,
  });
  const [markTick, setMarkTick] = useState(0);
  useReportedMark(file.report, page, markTick);
  const nowChecks = useMemo(() => (file.report ? checksOf(reports) : []), [file.report, reports]);
  const changed = useMemo(() => (file.report ? changedChecks(file.report.checks, nowChecks) : []), [file.report, nowChecks]);
  const nowReported = useMemo(() => (file.report ? nowStatus(file.report, nowChecks, qaRun) : null), [file.report, nowChecks, qaRun]);

  useEffect(() => {
    if (!isFindingPage(page)) return;
    const fresh = findings.filter((f) => f.page === page && !seen.has(f.key)).map((f) => f.key);
    if (fresh.length) setSeen(new Set([...seen, ...fresh]));
  }, [page, findings, seen]);

  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(''), 6000);
    return () => clearTimeout(t);
  }, [status]);

  const url = current?.page?.url ?? groups.find((g) => g.page)?.page?.url ?? null;
  const exported = () => exportText(VERSION, url, file.log, new Date(), { kind: file.summary.kind, name: file.name, savedBy: file.summary.savedBy });

  async function copy(): Promise<void> {
    const ok = await copyText(exported());
    setStatus(ok ? `Copied ${log.length} entries as JSON.` : 'Copy failed. Use Download instead.');
  }

  function download(): void {
    downloadText(exported(), exportFileName(site));
    setStatus(file.summary.kind === 'har' ? 'Saved the HAR as an Atomiser log in your Downloads folder.' : 'Saved the log to your Downloads folder.');
  }

  const logView: LogViewProps = {
    log,
    groups,
    filter,
    onFilter: setFilter,
    openRows,
    onToggleRow: (key) =>
      setOpenRows((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    pageOpen,
    onTogglePage: (key, open) => setPageOpen((prev) => new Map(prev).set(key, open)),
  };
  const empty = <p class="empty">No page load in this file.</p>;

  return (
    <FileContext.Provider value={file}>
    <MaskContext.Provider value={mask}>
    <NoteBase.Provider value={noteBase}>
    <ShareContext.Provider value={share}>
    <div class="shell">
      <Rail
        page={page}
        onPage={setPage}
        unseen={unseen}
        qa={{ done: qaRun.done, total: qaRun.total }}
        file={file}
        site={site}
        onOpen={props.onOpen}
        masked={masked}
        onMask={setMasked}
        reporting={!!flow.stage}
        onReport={() => (flow.stage ? flow.cancel() : void flow.start())}
        accounts={false}
      />
      <main class={mainClass(flow)}>
        <ReportLayer flow={flow} ctx={reportCtx} page={page} />
        {props.notice}
        {file.report ? (
          <ReportBanner
            pack={file.report}
            version={VERSION}
            now={nowReported}
            changed={changed}
            onClose={props.onClose}
            onShow={() => {
              setPage(openingPage(file));
              setMarkTick((n) => n + 1);
            }}
          />
        ) : (
          <FileBanner file={file} onClose={props.onClose} />
        )}
        {page === 'home' && (
          <DashboardPage d={dash} site={site} now={now} masked={masked} onMask={setMasked} onNavigate={setPage} qa={{ done: qaRun.done, total: qaRun.total, line: outcomeLine(qaCounts(qaRun.steps, true)) }} share={share} />
        )}
        {focus && page === focus.show.page && (
          <ShowBar
            focus={focus}
            onBack={() => {
              setQaView({ tab: 'steps', n: Date.now(), ...(focus.step ? { step: focus.step.id } : {}) });
              setPage('qa');
            }}
            onFix={(key) => {
              setQaView({ tab: 'fixes', n: Date.now(), fix: key });
              setPage('qa');
            }}
          />
        )}
        {page === 'qa' && (
          <QaPage
            report={qaRun}
            saved={null}
            runs={NO_RUNS}
            comparison={null}
            fixes={qaFixes}
            triage={triage}
            onTriage={site ? (key, e) => void setTriage(site, key, e) : null}
            site={site}
            onStart={() => undefined}
            onStop={() => undefined}
            onSkip={(id, skip) => setSkipped((prev) => (skip ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)))}
            onOpenRun={() => undefined}
            share={qaShare}
            onOpenApi={() => setPage('api')}
            ticket={() => validationTicket(log, { version: VERSION, qa: qaRun, reports })}
            onShow={showOn}
            view={qaView}
          />
        )}
        {page === 'setup' && (shownLoad(groups, current, focus) ? <SetupPage group={shownLoad(groups, current, focus)!} report={shownLoad(groups, current, focus) === current ? reports.setup : undefined} /> : empty)}
        {page === 'context' && <ContextPage log={log} report={reports.context} />}
        {page === 'events' && <EventsPage log={log} report={reports.events} onClear={() => undefined} />}
        {page === 'api' && <ApiPage log={log} report={reports.api} onNavigate={setPage} />}
        {page === 'experiences' && <ExperiencesPage log={log} report={reports.experiences} />}
        {page === 'identity' && <IdentityPage log={log} report={reports.identity} masked={masked} onMask={setMasked} />}
        {page === 'errors' && <ErrorsPage r={reports.errors} />}
        {page === 'log' && (
          <>
            <PageHeader title="Log" where={`${file.name} · ${NAME} ${VERSION}`}>
              Everything DY did on each page load in this file, newest first.
            </PageHeader>
            {latest && <Facts group={latest} />}
            {log.length > 0 ? <LogList {...logView} /> : empty}
            <Footer
              status={status}
              hasLog={log.length > 0}
              allowed={null}
              site={site}
              onCopy={() => void copy()}
              onDownload={download}
              note={
                file.summary.kind === 'har'
                  ? 'Read from the file in this browser. Nothing leaves it. Download log saves it in the Atomiser’s own format.'
                  : 'Read from the file in this browser. Nothing leaves it.'
              }
            />
          </>
        )}
      </main>
    </div>
    </ShareContext.Provider>
    </NoteBase.Provider>
    </MaskContext.Provider>
    </FileContext.Provider>
  );
}

/** Wait until the tab's address passes the test, or the time is up. Chrome shows the extension no address off the sites it may read, so a blank page reads as ''. */
async function waitForUrl(tabId: number, ok: (url: string) => boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return false;
    if (ok(t.pendingUrl || t.url || '') && t.status === 'complete') return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

interface TabPanelProps {
  /** The tab, with its latest address. */
  tab: TabInfo;
  windowId: number;
  /** Its tab is the one followed: the panel follows its changes. A panel kept for later holds still. */
  live: boolean;
  /** On screen (not kept for later, nor behind an opened file). */
  shown: boolean;
  masked: boolean;
  onMask: (on: boolean) => void;
  /** Where it opens: the page this tab was on last time, or the page you're on now. */
  initialPage: PageId;
  onPage: (tabId: number, page: PageId) => void;
  /** Its first read is in (and its page's): it can be shown. False as it goes. */
  onReady: (tabId: number, ready: boolean) => void;
  notice: ComponentChildren;
  onOpenFile: () => void;
  onOpenVisit: (v: VisitMeta) => void;
  /** My accounts: opens a site in a new tab, maybe on a saved QA run. */
  onOpenSite: OpenSite;
  /** Opened from My accounts: where this tab's panel should land. Cleared once it has. */
  intent: OpenIntent | null;
  onIntentDone: (tabId: number) => void;
}

const NO_LOG: LogEntry[] = [];

function writeTabValue(key: string, v: unknown): void {
  void (v === undefined ? chrome.storage.session.remove(key) : chrome.storage.session.set({ [key]: v })).catch(() => undefined);
}

/**
 * A tab's panel, drawn again only when its own props change: switching tabs shows one panel and
 * hides another without working either out again. Where it opens only counts the first time.
 */
class KeptPanel extends Component<TabPanelProps> {
  shouldComponentUpdate(next: TabPanelProps): boolean {
    return (Object.keys(next) as Array<keyof TabPanelProps>).some((k) => k !== 'initialPage' && next[k] !== this.props[k]);
  }
  render() {
    return <TabPanel {...this.props} />;
  }
}

/** One tab's panel: the rail and its pages while watching, or what to do next. */
function TabPanel(props: TabPanelProps) {
  const { windowId, live, shown, masked, onMask: setMasked } = props;
  // While "New visitor" takes the tab through a blank page, the panel stays on the site.
  const [resetting, setResetting] = useState<{ tab: TabInfo; since: number } | null>(null);
  const [resetAt, setResetAt] = useState<number | null>(null);
  const tab = resetting?.tab ?? props.tab;
  const [data, update] = useTabData(tab, live);
  // The site as read with the rest: it changes when the tab's new state is in, not before.
  const host = data?.host ?? null;
  const site = host ? siteOf(host) : null;
  const allowed = data?.allowed ?? null;
  // As stored, for export; and with the page's notes on the browser's clock, for reading.
  const raw = data?.raw ?? NO_LOG;
  const log = useMemo(() => alignNotes(raw), [raw]);
  const now = useNow(2000, live);

  // The page this tab was on, or the page you were on when you first came to it.
  const [page, setPage] = useState<PageId>(props.initialPage);
  useEffect(() => props.onPage(tab.tabId, page), [page]);
  const [filter, setFilter] = useState<Filter>('events');
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const [pageOpen, setPageOpen] = useState<Map<string, boolean>>(new Map());
  const [status, setStatus] = useState('');

  // Every report, run once per change of the log: the dashboard, the dots and the pages share them.
  const reports = useMemo(() => reportsOf(log), [log]);
  const { groups, current } = reports;
  const state = resetting ? 'watching' : panelState(host, allowed, groups, now);
  const latest = groups.length ? groups[groups.length - 1] : null;
  const dash = useMemo(() => dashboardReport(reports), [reports]);
  // The Context page's findings wait until the page load settles, so the dots don't flicker.
  const clockNow = Math.max(now, useWakeAt(reports.context.settleAt));
  const settled = clockNow >= reports.context.settleAt;
  const findings = useMemo(() => findingsOf(reports, settled ? Infinity : -Infinity), [reports, settled]);
  // A page load the watcher didn't see start: the pages keep the last one and say so.
  const missed = useMemo(() => missedLoad(groups, clockNow), [groups, clockNow]);

  // Masking for screen sharing: the visitor's IDs from this log, hidden wherever they show.
  const secrets = useMemo(() => secretsOf(log), [log]);
  const mask = useMemo(() => masker(masked, secrets), [masked, secrets]);
  const noteBase = useMemo<NoteContext>(
    () => ({ sectionId: dash.sectionId, version: VERSION, page: current?.page ? { url: current.page.url, t: current.page.t } : null }),
    [dash.sectionId, current],
  );

  // Alert dots: findings not opened yet. A page's findings count as opened while it is on screen.
  const tabId = tab.tabId;
  const seenList = data?.seen;
  const setSeenList = (v: string[] | undefined): void => {
    update({ seen: v });
    writeTabValue(seenKey(tabId), v);
  };
  const seenLoaded = !!data;
  const seen = useMemo(() => new Set(seenList ?? []), [seenList]);
  const unseen = useMemo(() => unseenByPage(findings, seen), [findings, seen]);
  const visible = useVisible();
  useEffect(() => {
    // Only on screen: not while kept for later, nor behind an opened file.
    if (!shown || !visible || !seenLoaded || !isFindingPage(page)) return;
    const fresh = findings.filter((f) => f.page === page && !seen.has(f.key)).map((f) => f.key);
    if (fresh.length) setSeenList([...(seenList ?? []), ...fresh].slice(-500));
  }, [shown, visible, seenLoaded, page, findings, seen]);

  // The go-live QA journey, if one is running in this tab.
  const qa = data?.qa;
  const setQa = (v: QaState | undefined): void => {
    update({ qa: v });
    writeTabValue(qaKey(tabId), v);
  };
  // Clicks marked found or not in DY's API logs on the API page: read again on each page change.
  const logMarks = useMemo(readLogMarks, [page]);
  const logMark = useMemo(() => logMarkOf(reports.api, logMarks), [reports, logMarks]);
  // A replay of a saved run on this site, going on in a window of its own: QA shows its tab's journey.
  const replay = useReplay(site, live);
  const replaying = !!replay && replay.phase !== 'done';
  const replayRaw = useLog(replaying ? replay!.tabId : null);
  const replayLog = useMemo(() => (replaying ? alignNotes(replayRaw).filter((e) => e.t >= replay!.started) : null), [replaying, replayRaw, replay?.started]);
  const qaRun = useMemo(() => {
    if (replaying && replayLog) return qaReport(replayLog, replay!.started, replay!.skipped, logMark);
    return qa ? qaReport(log, qa.since, optionsOf(qa, logMark)) : null;
  }, [log, qa, logMark, replaying, replayLog, replay?.started, replay?.skipped]);
  // Runs kept for this site, and the account manager's choices on its fixes (src/checks/qa-runs.ts).
  const qaRuns = useStored<QaRun[]>('local', site ? qaRunsKey(site) : null) ?? NO_RUNS;
  const triage = useStored<Triage>('local', site ? triageKey(site) : null) ?? NO_TRIAGE;
  // A run whose tab closed before End is kept by its visit: it joins the saved runs here.
  const visitIndex = useStored<SiteVisits>('local', site ? visitsKey(site) : null);
  useEffect(() => {
    if (site && visitIndex) void savePendingRuns(site, VERSION).catch(() => undefined);
  }, [site, visitIndex]);
  // With no run going, QA shows a saved one: the newest, or the one picked from the list.
  const [shownRun, setShownRun] = useState<string | null>(null);
  // Opened from My accounts: Go-live QA, on the run picked, on its Steps or Fixes.
  const [qaView, setQaView] = useState<{ tab: 'steps' | 'fixes'; n: number; fix?: string; step?: string } | null>(null);
  // Show on <Page>: the page a QA step or fix opened, and the row it was judged on.
  const [focus, setFocus] = useState<ShowFocus | null>(null);
  useShowMark(shown ? focus : null, page);
  useEffect(() => {
    if (focus && page !== focus.show.page) setFocus(null);
  }, [page]);
  const showOn = (r: ShowRequest): void => {
    setFocus({ ...r, n: Date.now() });
    setPage(r.show.page);
  };
  useEffect(() => {
    const intent = props.intent;
    if (!intent) return;
    setPage(intent.page);
    setShownRun(intent.runId);
    setQaView({ tab: intent.view, n: Date.now() });
    props.onIntentDone(tab.tabId);
  }, [props.intent]);
  const savedRun = qa || replaying ? null : qaRuns.find((r) => r.id === shownRun) ?? qaRuns[0] ?? null;
  const qaLog = useMemo(() => (replaying ? replayLog : qa ? log.filter((e) => e.t >= qa.since) : null), [log, qa, replaying, replayLog]);
  const qaSince = replaying ? replay!.started : qa ? qa.since : savedRun ? savedRun.since : 0;
  const before = useMemo(() => previousRun(qaRuns, qaSince), [qaRuns, qaSince]);
  // This run's fixes and every check it saw, while the QA page is open: the comparison updates as you browse.
  const qaNow = useMemo(() => {
    if (!qaLog || !qaRun || page !== 'qa') return null;
    const r = reportsOf(qaLog);
    return { fixes: fixList(qaLog, { version: VERSION, reports: r, logMark, qa: qaRun, browser: browserName() }), coverage: coverageOf([...checksSeen(qaLog, r), ...qaSeen(qaRun)]) };
  }, [qaLog, qaRun, page, logMark]);
  const comparison = useMemo(() => {
    if (!before) return null;
    if (qa || replaying) return qaNow ? compareRuns(before, qaNow) : null;
    return savedRun ? compareRuns(before, savedRun) : null;
  }, [before, qa, replaying, qaNow, savedRun]);
  // Share: the fix list, built on the click, with the account manager's choices. Home shares
  // everything in the tab; QA the run on screen, against the run before it.
  const share = useCallback((): FixList => reviewOf(fixList(log, { version: VERSION, reports, logMark }), { triage }), [log, reports, triage, logMark]);
  const qaFixes = useMemo(() => {
    if (qaLog) return (): FixList => qaNow?.fixes ?? fixList(qaLog, { version: VERSION, logMark, browser: browserName(), ...(qaRun ? { qa: qaRun } : {}) });
    if (savedRun) return (): FixList => runFixes(savedRun);
    return null;
  }, [qaLog, qaNow, savedRun, logMark, qaRun]);
  const qaShare = useMemo(() => {
    if (!qaFixes) return null;
    return (): FixList => reviewOf(qaFixes(), { triage, comparison, firstSeen: before?.firstSeen });
  }, [qaFixes, triage, comparison, before]);
  // The validation ticket: from the run going on, or as kept with a saved run (from 0.7.6).
  const qaTicket = useMemo(() => {
    if (qaLog && qaRun) return (): ValidationTicket => validationTicket(qaLog, { version: VERSION, qa: qaRun });
    const kept = savedRun?.ticket;
    return kept ? (): ValidationTicket => kept : null;
  }, [qaLog, qaRun, savedRun]);

  // Spot something wrong (0.8): Wrong? in the rail, then the pick, the form and the pack.
  const flow = useReportFlow(page);
  // Pick mode listens on the whole panel: it ends when this tab's panel goes out of view.
  useEffect(() => {
    if (!shown && flow.stage?.step === 'pick') flow.cancel();
  }, [shown]);
  const reportCtx = (): ReportContext => ({
    page,
    pageLabel: pageLabelOf(page),
    site,
    url: tab?.url ?? null,
    version: VERSION,
    logText: () => exportText(VERSION, tab?.url ?? null, raw),
    entries: raw.length,
    loads: groups.length,
    reports,
    dash,
    qa: qaRun,
    qaSaved: page === 'qa' && !qa ? savedRun : null,
    source: { kind: 'tab', incognito: null },
    tabId: tab?.tabId ?? null,
    windowId,
    triage,
  });

  // A saved run's evidence holds IDs of its own (an order number, a hashed email): masked with the tab's.
  const qaMask = useMemo(() => (savedRun && masked ? masker(masked, [...secrets, ...runSecrets(savedRun)]) : mask), [savedRun, masked, secrets, mask]);
  // A saved run's page loads are shown only while they are still in this tab's log.
  const runInLog = useMemo(() => !!savedRun && log.some((e) => e.k === 'page' && e.t >= savedRun.since && e.t <= savedRun.until), [savedRun, log]);

  /** A developer's file (a HAR of a test order) fills a step: of the run going on, or of the saved run on screen. */
  async function attachFile(id: QaStepId, f: File): Promise<string | null> {
    if (f.size > MAX_FILE_BYTES) return `${f.name} is ${sizeOf(f.size)}, and the panel reads up to ${sizeOf(MAX_FILE_BYTES)}.`;
    const read = openFile(await f.text());
    if (!read.ok) return read.error;
    if (site && read.summary.site && read.summary.site !== site) return `${f.name} was recorded on ${read.summary.site}, not on ${site}.`;
    const step = qaReport(read.log, 0).steps.find((s) => s.id === id);
    if (!step || step.status === 'todo') return `${f.name} doesn’t show this step. Ask for a HAR recorded with Preserve log on, from the cart to the page after the order.`;
    if (qa) {
      setQa({ ...qa, attached: [...(qa.attached ?? []).filter((a) => a.id !== id), { id, file: f.name, step: liveStepOf(savedStepOf(step)) }] });
      return null;
    }
    if (!savedRun || !site) return null;
    const fixes = fixList(read.log, { version: VERSION, qa: { steps: [step] }, source: f.name }).fixes.filter((x) => x.steps?.some((st) => st.id === id));
    const ok = await attachRun(site, savedRun.id, { id, file: f.name, step, fixes }).catch(() => false);
    return ok ? null : 'Couldn’t add the file to this run.';
  }

  /** End the journey: the run is kept for the site, and stays on screen. */
  async function endRun(): Promise<void> {
    if (!qa || !qaRun || !qaLog || !site) {
      setQa(undefined);
      return;
    }
    try {
      const run = await saveRun({ site, log: qaLog, report: qaRun, skipped: qa.skipped, endedBy: 'button', version: VERSION, before, logMark });
      setShownRun(run.id);
    } catch {
      setStatus('Couldn’t save the run: Chrome’s storage for the extension may be full.');
    }
    setQa(undefined);
  }

  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(''), 6000);
    return () => clearTimeout(t);
  }, [status]);

  // The reset is over once the page it opened shows in the log (or after a while).
  useEffect(() => {
    if (!resetting || resetAt === null || resetAt < resetting.since) return;
    if (log.some((e) => e.k === 'page' && e.t >= resetting.since) || now - resetAt > 8000) setResetting(null);
  }, [resetting, resetAt, log, now]);

  /** "New visitor": the page leaves the tab first, so nothing on it can write the old visitor back; then the site is cleared and the page opened again. */
  async function newVisitor(origins: string[], beforeReload?: () => void): Promise<boolean> {
    if (!tab?.url || !site) return false;
    const { tabId, url } = tab;
    const since = Date.now();
    setResetting({ tab, since });
    try {
      // An incognito window keeps its own cookies and storage: they are cleared directly too.
      const incognito = !!(await chrome.tabs.get(tabId).catch(() => null))?.incognito;
      const store = await storeOfTab(tabId);
      await clearPageStorage(tabId, incognito);
      await chrome.tabs.update(tabId, { url: 'about:blank' });
      await waitForUrl(tabId, (u) => u === '' || u === 'about:blank', 5000);
      await clearSite(site, origins, store);
      // The journey so far is kept as an earlier visit, ended by New visitor.
      await send<boolean>({ type: 'clear', tabId, reason: 'new-visitor' }).catch(() => false);
      setOpenRows(new Set());
      beforeReload?.();
      await chrome.tabs.update(tabId, { url });
      setResetAt(Date.now());
      return true;
    } catch {
      setResetting(null);
      await chrome.tabs.update(tabId, { url }).catch(() => undefined);
      return false;
    }
  }

  /** The site's addresses this tab has opened, for clearing each one's storage. */
  const tabOrigins = (): string[] => (site ? siteOrigins(site, [...new Set(log.filter((e) => e.k === 'page').map((e) => e.url))]) : []);

  /** Start a QA run by hand: as a new visitor (the site cleared and the page opened again), or as the tab is. */
  async function startQa(fresh: boolean): Promise<void> {
    setShownRun(null);
    if (!fresh) {
      setQa({ since: Date.now(), skipped: [] });
      return;
    }
    const ok = await newVisitor(tabOrigins(), () => setQa({ since: Date.now(), skipped: [] }));
    if (!ok) setStatus('Couldn’t start as a new visitor: the page didn’t open again. Start as you are, or try again.');
  }

  /** Replay a saved run in a window of its own; it is saved as the site's next run. */
  function startReplay(run: QaRun, steps: PlanStep[], fresh: boolean): void {
    if (!site || windowId === null || runner.busy) return;
    const swaps = (run.journey ?? []).filter((s) => s.kind === 'page' && s.pageKind === 'product').map((s) => ({ url: s.url, category: s.category, pattern: s.pattern }));
    void runner.start({
      site,
      run,
      steps,
      newVisitor: fresh,
      origins: siteOrigins(site, originsOf(steps, tab?.url ? [tab.url] : [])),
      fromWindowId: windowId,
      panelWidth: window.innerWidth,
      version: VERSION,
      swaps,
    });
  }

  // When a replay ends, QA shows the run it was saved as.
  useEffect(() => {
    if (replay?.phase === 'done' && replay.runId) setShownRun(replay.runId);
  }, [replay?.phase, replay?.runId]);

  function toggleRow(key: string): void {
    setOpenRows((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function allowAndReload(): Promise<void> {
    if (!host || !tab) return;
    // Called straight from the click: Chrome only shows its prompt during a user gesture.
    const ok = await chrome.permissions.request({ origins: sitePatterns(host) }).catch(() => false);
    if (!ok) {
      setStatus(`Not allowed on ${site}. Nothing was changed.`);
      return;
    }
    await send<boolean>({ type: 'sync' }).catch(() => false);
    await chrome.tabs.reload(tab.tabId);
  }

  async function reload(): Promise<void> {
    if (!tab) return;
    await send<boolean>({ type: 'sync' }).catch(() => false);
    await chrome.tabs.reload(tab.tabId);
  }

  async function clear(): Promise<void> {
    if (!tab) return;
    await send<boolean>({ type: 'clear', tabId: tab.tabId }).catch(() => false);
    setOpenRows(new Set());
    setStatus('Log cleared. The journey so far is kept under Earlier visits on Home.');
  }

  async function copy(): Promise<void> {
    const ok = await copyText(exportText(VERSION, tab?.url ?? null, raw));
    setStatus(ok ? `Copied ${log.length} entries as JSON.` : 'Copy failed. Use Download instead.');
  }

  function download(): void {
    downloadText(exportText(VERSION, tab?.url ?? null, raw), exportFileName(site));
    setStatus('Saved the log to your Downloads folder.');
  }

  async function removeAccess(): Promise<void> {
    if (!host) return;
    const ok = await chrome.permissions.remove({ origins: sitePatterns(host) }).catch(() => false);
    setStatus(ok ? `${NAME} no longer runs on ${site}.` : `Couldn't remove access to ${site}.`);
  }

  const logView: LogViewProps = {
    log,
    groups,
    filter,
    onFilter: setFilter,
    openRows,
    onToggleRow: toggleRow,
    pageOpen,
    onTogglePage: (key, open) => setPageOpen((prev) => new Map(prev).set(key, open)),
  };
  const footer = (
    <Footer
      status={status}
      hasLog={log.length > 0}
      allowed={allowed}
      site={site}
      onCopy={() => void copy()}
      onDownload={download}
      onClear={() => void clear()}
      onRemove={() => void removeAccess()}
    />
  );

  const notice = props.notice;
  const chooseFile = props.onOpenFile;

  // Shown once its first read is in, and what its page reads on the way (LoadGate): one frame, whole.
  const pending = useRef(0);
  const isReady = useRef(false);
  const [, setGateTick] = useState(0);
  const gate = useMemo<LoadGate>(
    () => ({
      begin() {
        if (isReady.current) return () => undefined;
        pending.current++;
        let open = true;
        return () => {
          if (!open) return;
          open = false;
          pending.current--;
          if (!isReady.current) setGateTick((n) => n + 1);
        };
      },
    }),
    [],
  );
  useEffect(() => {
    if (isReady.current || !data || pending.current > 0) return;
    isReady.current = true;
    props.onReady(tabId, true);
  });
  useEffect(() => () => props.onReady(tabId, false), []);

  if (!data) return null;
  const wrap = (body: ComponentChildren) => (
    <LoadGateContext.Provider value={gate}>
      <LiveContext.Provider value={live}>{body}</LiveContext.Provider>
    </LoadGateContext.Provider>
  );

  // Watching: the rail and its pages.
  if (state === 'watching') {
    return wrap(
      <MaskContext.Provider value={mask}>
      <NoteBase.Provider value={noteBase}>
      <ShareContext.Provider value={share}>
      <div class="shell">
        <Rail
          page={page}
          onPage={setPage}
          unseen={unseen}
          qa={qaRun ? { done: qaRun.done, total: qaRun.total } : null}
          file={null}
          site={site}
          onOpen={chooseFile}
          masked={masked}
          onMask={setMasked}
          reporting={!!flow.stage}
          onReport={() => (flow.stage ? flow.cancel() : void flow.start())}
        />
        <main class={mainClass(flow)}>
          <ReportLayer flow={flow} ctx={reportCtx} page={page} />
          {notice}
          {missed && !missed.starting && missed.group.page && (
            <MissedNotice path={pathOf(missed.group.page.url)} shown={current?.page ? pathOf(current.page.url) : null} onReload={() => void reload()} />
          )}
          {page === 'home' && (
            <DashboardPage
              d={dash}
              site={site}
              now={now}
              masked={masked}
              onMask={setMasked}
              onNavigate={setPage}
              qa={qaRun ? { done: qaRun.done, total: qaRun.total, line: outcomeLine(qaCounts(qaRun.steps)) } : null}
              share={share}
              visitor={site && <NewVisitor site={site} tabId={tab.tabId} log={log} resetAt={resetAt} busy={replaying || !!resetting} onNewVisitor={() => newVisitor(tabOrigins())} />}
            >
              {site && <EarlierVisits site={site} tabId={tab.tabId} onOpen={props.onOpenVisit} />}
              <SavedData />
            </DashboardPage>
          )}
          {focus && page === focus.show.page && (
            <ShowBar
              focus={focus}
              onBack={() => {
                setQaView({ tab: 'steps', n: Date.now(), ...(focus.step ? { step: focus.step.id } : {}) });
                setPage('qa');
              }}
              onFix={(key) => {
                setQaView({ tab: 'fixes', n: Date.now(), fix: key });
                setPage('qa');
              }}
            />
          )}
          {page === 'qa' && (
            <MaskContext.Provider value={qaMask}>
            <QaPage
              report={qaRun}
              saved={savedRun}
              runs={qaRuns}
              comparison={comparison}
              fixes={qaFixes}
              triage={triage}
              onTriage={site ? (key, e) => void setTriage(site, key, e) : null}
              site={site}
              onStart={(fresh) => void startQa(fresh)}
              onReplay={site ? startReplay : null}
              replay={replay}
              onStop={() => void endRun()}
              onSkip={(id, skip) => qa && setQa({ ...qa, skipped: skip ? [...new Set([...qa.skipped, id])] : qa.skipped.filter((x) => x !== id) })}
              onOpenRun={setShownRun}
              share={qaShare}
              onOpenApi={() => setPage('api')}
              ticket={qaTicket}
              tabId={qa ? tab.tabId : null}
              onDeleteRun={site ? (id) => void deleteRun(site, id).then(() => setShownRun((s) => (s === id ? null : s))) : null}
              view={qaView}
              onReason={qa && !replaying ? (id, reason) => setQa({ ...qa, notTested: reasonsWith(qa.notTested, id, reason) }) : null}
              onAttach={site && !replaying ? attachFile : null}
              onShow={qa || replaying || runInLog ? showOn : null}
            />
            </MaskContext.Provider>
          )}
          {page === 'accounts' && <AccountsPage onOpen={props.onOpenSite} />}
          {page === 'setup' &&
            (shownLoad(groups, current, focus) ? (
              <SetupPage group={shownLoad(groups, current, focus)!} report={shownLoad(groups, current, focus) === current ? reports.setup : undefined} />
            ) : (
              <Waiting>Waiting for the page to load…</Waiting>
            ))}
          {page === 'context' && <ContextPage log={log} report={reports.context} now={clockNow} starting={missed?.starting ? missed.group.page?.url ?? null : null} />}
          {page === 'events' && <EventsPage log={log} report={reports.events} onClear={() => void clear()} />}
          {page === 'api' && <ApiPage log={log} report={reports.api} onNavigate={setPage} tabId={tab.tabId} now={now} />}
          {page === 'experiences' && <ExperiencesPage log={log} report={reports.experiences} tabId={tab.tabId} />}
          {page === 'identity' && <IdentityPage log={log} report={reports.identity} masked={masked} onMask={setMasked} />}
          {page === 'errors' && <ErrorsPage r={reports.errors} />}
          {page === 'log' && (
            <>
              <PageHeader title="Log" where={site ? `${site} · ${NAME} ${VERSION}` : null}>
                Everything DY did on each page load, newest first.
              </PageHeader>
              {latest && <Facts group={latest} />}
              <ClickTest log={log} tabId={tab.tabId} now={now} />
              {log.length > 0 ? <LogList {...logView} /> : <Waiting>Waiting for the page to load…</Waiting>}
              {footer}
            </>
          )}
        </main>
      </div>
      </ShareContext.Provider>
      </NoteBase.Provider>
      </MaskContext.Provider>,
    );
  }

  // Not watching yet: what to do next, and any log kept from before.
  return wrap(
    <div class="app">
      <header class="head">
        <Logo />
        <div class="site">
          <h1>{site ?? NAME}</h1>
          <span>{site ? `${NAME} · ${VERSION}` : VERSION}</span>
        </div>
      </header>
      {notice}
      {/* The opening screen has time to be watched: the logo atomised, all the way to the lattice. */}
      <div class="hero">
        <Atomise kind="lattice" size={160} />
      </div>

      {state === 'no-site' && (
        <>
          <StateCard
            title="Open a customer site"
            text="Go to the site you want to inspect, or pick one of your accounts below. The panel follows the tab you're on, and asks to be allowed on each new site."
          />
          <AccountsPage onOpen={props.onOpenSite} compact />
          <OpenCard onChoose={chooseFile} />
          <SavedData compact />
        </>
      )}

      {state === 'ask' && site && (
        <StateCard
          title={`Allow on ${site}?`}
          text={`It reads DY's requests, the DY cookies and the page's DY settings on ${site}${site.includes('.') && !/^[\d.]+$/.test(site) ? ' and its subdomains' : ''}. It watches only, and nothing leaves this browser. Chrome will ask you to confirm, then the page reloads so the watcher starts before DY's script.`}
        >
          <button type="button" class="btn btn--primary" onClick={() => void allowAndReload()}>
            Allow on {site} and reload
          </button>
        </StateCard>
      )}

      {state === 'reload' && (
        <StateCard
          title="Reload to start watching"
          text="The watcher has to start before DY's script, so it needs a fresh page load. If this keeps showing after a reload, the watcher can't run on this page: export the log and send it over."
        >
          <button type="button" class="btn btn--primary" onClick={() => void reload()}>
            Reload the page
          </button>
        </StateCard>
      )}

      {(state === 'ask' || state === 'reload') && <OpenCard onChoose={chooseFile} short />}

      {log.length > 0 && <LogList {...logView} />}
      {footer}
    </div>,
  );
}

/**
 * The side panel: follows the active tab in its window, with a panel per tab (src/panel/tabs.ts).
 * A HAR or a saved log the TAM opens is read instead of the tab, until Close.
 */
function App() {
  // A HAR or a saved log the TAM opened: while one is open, every page reads it instead of the tab.
  const [file, setFile] = useState<OpenedFile | null>(null);
  const [reading, setReading] = useState<{ name: string; bytes: number } | null>(null);
  const [problem, setProblem] = useState<FileProblem | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const dragging = useFileDrop((files) => void openFiles(files));
  const windowId = useWindowId();
  const followed = useActiveTab(windowId);
  const [masked, setMasked] = useRemembered<boolean>('ia:mask', false);
  // My accounts: sites opened in a new tab, and where each one's panel should land.
  const [intents, setIntents] = useState<ReadonlyMap<number, OpenIntent>>(new Map());
  const onIntentDone = useCallback((id: number) => {
    setIntents((m) => {
      if (!m.has(id)) return m;
      const next = new Map(m);
      next.delete(id);
      return next;
    });
  }, []);

  // Each tab's panel, kept for a few tabs after you leave it, and shown once it has read its tab.
  const [kept, setKept] = useState<readonly TabInfo[]>([]);
  const [ready, setReady] = useState<ReadonlySet<number>>(new Set());
  const closed = useRef(new Set<number>());
  const last = useRef<number | null>(null);
  const target = followed?.tabId ?? null;
  const shown = shownTab(target, ready, last.current, kept);
  // Each tab's page and scroll, while the panel is open (also for tabs whose panels weren't kept).
  const memory = useRef(new Map<number, { page: PageId; y: number }>());
  const owner = useRef<number | null>(null);

  useLayoutEffect(() => {
    setKept((k) => keepTabs(k, followed, shown, closed.current));
  }, [followed, shown]);
  useEffect(() => {
    const onRemoved = (id: number): void => {
      closed.current.add(id);
      memory.current.delete(id);
      setKept((k) => keepTabs(k, null, last.current, closed.current));
    };
    chrome.tabs.onRemoved.addListener(onRemoved);
    return () => chrome.tabs.onRemoved.removeListener(onRemoved);
  }, []);

  const onReady = useCallback((id: number, ok: boolean) => {
    setReady((r) => {
      if (r.has(id) === ok) return r;
      const next = new Set(r);
      if (ok) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  // A panel that hasn't read its tab in time is shown anyway, with what it has.
  useEffect(() => {
    if (target === null || ready.has(target)) return;
    const t = setTimeout(() => onReady(target, true), READY_WAIT_MS);
    return () => clearTimeout(t);
  }, [target, ready]);
  const onPage = useCallback((id: number, page: PageId) => {
    memory.current.set(id, { y: memory.current.get(id)?.y ?? 0, page });
  }, []);

  // The panels' own props follow a frame behind: a switch first only shows one panel and hides the
  // other, then (once that frame is drawn) the one you left holds still and the one you came back
  // to follows its tab again. A panel reading its tab for the first time follows it at once.
  const [settled, setSettled] = useState<{ target: number | null; shown: number | null }>({ target: null, shown: null });
  const onScreen = file ? null : shown;
  useEffect(() => {
    if (settled.target !== target || settled.shown !== onScreen) setSettled({ target, shown: onScreen });
  });

  // The scroll is the page's (one for the whole panel): each tab's is noted as you scroll, and put
  // back when its panel is shown again, before the frame is drawn. An opened file starts at the top.
  const scroller = onScreen;
  useEffect(() => {
    const onScroll = (): void => {
      const id = owner.current;
      if (id !== null) memory.current.set(id, { page: memory.current.get(id)?.page ?? 'home', y: window.scrollY });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  useLayoutEffect(() => {
    last.current = shown;
  }, [shown]);
  useLayoutEffect(() => {
    owner.current = scroller;
    window.scrollTo(0, scroller === null ? 0 : memory.current.get(scroller)?.y ?? 0);
  }, [scroller]);

  /** Open the first of the files picked or dropped: a HAR, or a log the Atomiser saved. */
  async function openFiles(files: File[]): Promise<void> {
    const f = files[0];
    if (!f || reading) return;
    setProblem(null);
    if (f.size > MAX_FILE_BYTES) {
      setProblem({ name: f.name, text: `It’s ${sizeOf(f.size)}, and the panel reads up to ${sizeOf(MAX_FILE_BYTES)}. Record a shorter journey.` });
      return;
    }
    setReading({ name: f.name, bytes: f.size });
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      // Let the reading card show before the file is parsed, which holds the panel up for a moment.
      await new Promise((r) => setTimeout(r, 30));
      // A report pack (0.8): its log opens, with what was reported.
      if (isZip(bytes)) {
        const files = await unzip(bytes).catch(() => null);
        const dec = new TextDecoder();
        const checks = files?.get('checks.json');
        const logFile = files?.get('log.json');
        const pack = checks ? readPack(dec.decode(checks)) : null;
        if (!pack || !logFile) {
          setProblem({ name: f.name, text: 'It’s a zip, but not a report pack from the Atomiser. Open the HAR or log inside it instead.' });
          return;
        }
        const result = openFile(dec.decode(logFile));
        if (result.ok) setFile({ name: f.name, bytes: f.size, summary: result.summary, log: result.log, report: pack });
        else setProblem({ name: f.name, text: `Its log couldn’t be read: ${result.error}` });
        return;
      }
      const text = new TextDecoder().decode(bytes);
      const result = openFile(text);
      if (result.ok) setFile({ name: f.name, bytes: f.size, summary: result.summary, log: result.log });
      else setProblem({ name: f.name, text: result.error });
    } catch {
      setProblem({ name: f.name, text: 'The browser couldn’t read it.' });
    } finally {
      setReading(null);
    }
  }

  /** An earlier visit on the site, opened like a saved log. */
  const showVisit = useCallback(async function showVisit(v: VisitMeta): Promise<void> {
    setProblem(null);
    const opened = await openVisit(v);
    if (opened) setFile(opened);
    else setProblem({ name: `the visit of ${rangeOf(v.since, v.until)}`, text: 'It was deleted, or nothing was kept from it.' });
  }, []);

  const chooseFile = useCallback(() => picker.current?.click(), []);

  /** My accounts: a site in a new tab, next to this one. With an intent, its panel opens on that QA run. */
  const openSite = useCallback<OpenSite>((url, intent) => {
    void chrome.tabs
      .create({ url, active: true, ...(windowId !== null ? { windowId } : {}) })
      .then((t) => {
        if (t.id === undefined || !intent) return;
        memory.current.set(t.id, { page: intent.page, y: 0 });
        setIntents((m) => new Map(m).set(t.id!, intent));
      })
      .catch(() => undefined);
  }, [windowId]);

  const notice = problem && <FileNotice problem={problem} onDismiss={() => setProblem(null)} />;
  const extras = (
    <>
      <input
        ref={picker}
        type="file"
        accept=".har,.json,.zip,application/json,application/zip"
        hidden
        onChange={(e) => {
          const input = e.currentTarget;
          const files = Array.from(input.files ?? []);
          // Cleared, so picking the same file again opens it again.
          input.value = '';
          void openFiles(files);
        }}
      />
      {dragging && !reading && <DropOverlay />}
      {reading && <ReadingCard name={reading.name} bytes={reading.bytes} />}
    </>
  );

  // Where the page you're on now is noted: a tab seen for the first time opens on it.
  const here = last.current !== null ? memory.current.get(last.current)?.page : undefined;

  return (
    <>
      {/* A file is open: every page reads it, until Close. */}
      {file && (
        <FileView
          key={file.visit?.id ?? `${file.name}|${file.bytes}`}
          file={file}
          notice={notice}
          onOpen={chooseFile}
          onClose={() => {
            setFile(null);
            setProblem(null);
          }}
          masked={masked}
          onMask={setMasked}
        />
      )}
      {/* In the order the tabs opened, so a panel's place on the page never moves. */}
      {windowId !== null &&
        [...kept]
          .sort((a, b) => a.tabId - b.tabId)
          .map((t) => {
            const on = t.tabId === onScreen;
            const settledOn = t.tabId === settled.shown;
            return (
              <div key={t.tabId} class={on ? 'tab-view' : 'tab-view tab-view--kept'} inert={!on} aria-hidden={on ? undefined : 'true'}>
                <KeptPanel
                  tab={t}
                  windowId={windowId}
                  live={ready.has(t.tabId) ? t.tabId === settled.target : t.tabId === target}
                  shown={settledOn}
                  masked={masked}
                  onMask={setMasked}
                  initialPage={memory.current.get(t.tabId)?.page ?? here ?? 'home'}
                  onPage={onPage}
                  onReady={onReady}
                  notice={settledOn ? notice : null}
                  onOpenFile={chooseFile}
                  onOpenVisit={showVisit}
                  onOpenSite={openSite}
                  intent={intents.get(t.tabId) ?? null}
                  onIntentDone={onIntentDone}
                />
              </div>
            );
          })}
      {extras}
    </>
  );
}



/** A page load the watcher didn't see start: shown on every page, instead of swapping the panel for Reload. */
function MissedNotice({ path, shown, onReload }: { path: string; shown: string | null; onReload: () => void }) {
  return (
    <div class="card missed" role="status">
      <p>
        The watcher didn’t see <span class="dsi-mono">{path}</span> start{shown ? <>, so these pages still show <span class="dsi-mono">{shown}</span></> : ''}.
      </p>
      <button type="button" class="btn" onClick={onReload}>
        Reload to check it
      </button>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
