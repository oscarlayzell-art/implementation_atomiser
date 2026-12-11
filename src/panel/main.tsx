// The side panel. Before watching: allow the site and reload, so the watcher starts before DY's
// script. While watching: a rail with Home, QA and the check pages (read from the tab's log), then
// Re-check (replay the TAM's browsing and compare with the good run) and the Log (every DY request,
// cookie and page note, and the scripted click test).

import { render, type ComponentChildren } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { dashboardReport } from '../checks/dashboard.ts';
import { FINDING_PAGES, findingsOf, reportsOf, unseenByPage, type FindingPage } from '../checks/findings.ts';
import type { NoteContext } from '../checks/notes.ts';
import { qaReport, type QaStepId } from '../checks/qa.ts';
import { goodRun, liveDifferences } from '../checks/recheck.ts';
import { adminUrl } from '../shared/dy.ts';
import { alignNotes, logKey, qaKey, seenKey, type LogEntry, type PageGroup, type QaState } from '../shared/log.ts';
import { masker, secretsOf } from '../shared/mask.ts';
import { runsKey, type SiteRuns } from '../shared/recheck.ts';
import { targetKey, type ActiveTarget, type ClickTestResult, type ToBackground } from '../shared/messages.ts';
import { hostOf, siteOf, sitePatterns } from '../shared/site.ts';
import { ApiPage } from './api-page.tsx';
import { ContextPage } from './context-page.tsx';
import { DashboardPage } from './dashboard-page.tsx';
import { ErrorsPage } from './errors-page.tsx';
import { EventsPage } from './events-page.tsx';
import { ExperiencesPage } from './experiences-page.tsx';
import { IdentityPage } from './identity-page.tsx';
import { MaskButton, MaskContext, NoteBase, PageHeader, RailIcon, useMask, useRemembered, type PageId } from './parts.tsx';
import { QaPage } from './qa-page.tsx';
import { RecheckPage, useStored } from './recheck-page.tsx';
import { clearSite } from './reset.ts';
import { SetupPage } from './setup-page.tsx';
import { isNoise, keyField, oneLine, pageFacts, summarize } from './summary.ts';
import {
  CLICK_WAIT_MS,
  FILTERS,
  detailText,
  entryKey,
  eventsAfter,
  exportFileName,
  exportText,
  formatOffset,
  groupKey,
  lastUserClick,
  matchesFilter,
  offsetLabel,
  clock,
  panelState,
  pathOf,
  type Filter,
} from './view.ts';

const NAME = 'Implementation Atomiser';
const VERSION = chrome.runtime.getManifest().version;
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
    // Chrome only shares the URL of a site the extension may read; the toolbar click lends it.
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
    const refresh = (): void => {
      void readTab(windowId).then((t) => alive && setTab(t));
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

/** Whether the TAM has allowed the extension on this site. Null while checking. */
function useAllowed(host: string | null): boolean | null {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  useEffect(() => {
    setAllowed(null);
    if (!host) return;
    let alive = true;
    const check = (): void => {
      void chrome.permissions.contains({ origins: sitePatterns(host) }).then((ok) => alive && setAllowed(ok));
    };
    check();
    chrome.permissions.onAdded.addListener(check);
    chrome.permissions.onRemoved.addListener(check);
    return () => {
      alive = false;
      chrome.permissions.onAdded.removeListener(check);
      chrome.permissions.onRemoved.removeListener(check);
    };
  }, [host]);
  return allowed;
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

function useNow(every: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

/** A value kept in session storage for one tab, live: the findings opened, the QA journey. */
function useTabValue<T>(key: string | null): [T | undefined, (v: T | undefined) => void, boolean] {
  const [value, setValue] = useState<T | undefined>(undefined);
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => {
    setValue(undefined);
    if (!key) return;
    let alive = true;
    void chrome.storage.session.get(key).then((r) => {
      if (!alive) return;
      setValue(r[key] as T | undefined);
      setLoaded(key);
    });
    const onStorage: StorageListener = (changes, area) => {
      if (area === 'session' && changes[key]) setValue(changes[key].newValue as T | undefined);
    };
    chrome.storage.onChanged.addListener(onStorage);
    return () => {
      alive = false;
      chrome.storage.onChanged.removeListener(onStorage);
    };
  }, [key]);
  const set = (v: T | undefined): void => {
    setValue(v);
    if (!key) return;
    void (v === undefined ? chrome.storage.session.remove(key) : chrome.storage.session.set({ [key]: v })).catch(() => undefined);
  };
  return [value, set, loaded === key && key !== null];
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

function Logo() {
  return (
    <div class="logo" aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} />
      ))}
    </div>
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
      {f.sectionId && (
        <a class="admin-link" href={adminUrl(f.sectionId)} target="_blank" rel="noreferrer">
          Open section {f.sectionId} in DY admin
        </a>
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
          <label for="selector">CSS selector</label>
          <input
            id="selector"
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

function Footer(props: { status: string; hasLog: boolean; allowed: boolean | null; site: string | null; onCopy: () => void; onDownload: () => void; onClear: () => void; onRemove: () => void }) {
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
          <button type="button" class="btn" onClick={props.onClear}>
            Clear log
          </button>
        </div>
      )}
      <p class="note">
        Watches only. The log stays in this browser and is cleared when the tab closes.
        {props.allowed && props.site && (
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

function App() {
  const windowId = useWindowId();
  const followed = useActiveTab(windowId);
  // While "New visitor" takes the tab through a blank page, the panel stays on the site.
  const [resetting, setResetting] = useState<{ tab: TabInfo; since: number } | null>(null);
  const [resetAt, setResetAt] = useState<number | null>(null);
  const tab = resetting?.tab ?? followed;
  const host = tab?.url ? hostOf(tab.url) : null;
  const site = host ? siteOf(host) : null;
  const allowed = useAllowed(host);
  // As stored, for export; and with the page's notes on the browser's clock, for reading.
  const raw = useLog(tab?.tabId ?? null);
  const log = useMemo(() => alignNotes(raw), [raw]);
  const now = useNow(2000);

  // The panel opens on the dashboard.
  const [page, setPage] = useState<PageId>('home');
  const [masked, setMasked] = useRemembered<boolean>('ia:mask', false);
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
  // Re-check: this page against the site's good run, while browsing by hand.
  const runs = useStored<SiteRuns>('local', site ? runsKey(site) : null);
  const good = useMemo(() => goodRun(runs), [runs]);
  const live = useMemo(() => liveDifferences(reports, good), [reports, good]);
  const findings = useMemo(() => [...findingsOf(reports), ...live], [reports, live]);

  // Masking for screen sharing: the visitor's IDs from this log, hidden wherever they show.
  const secrets = useMemo(() => secretsOf(log), [log]);
  const mask = useMemo(() => masker(masked, secrets), [masked, secrets]);
  const noteBase = useMemo<NoteContext>(
    () => ({ sectionId: dash.sectionId, version: VERSION, page: current?.page ? { url: current.page.url, t: current.page.t } : null }),
    [dash.sectionId, current],
  );

  // Alert dots: findings not opened yet. A page's findings count as opened while it is on screen.
  const tabId = tab?.tabId ?? null;
  const [seenList, setSeenList, seenLoaded] = useTabValue<string[]>(tabId === null ? null : seenKey(tabId));
  const seen = useMemo(() => new Set(seenList ?? []), [seenList]);
  const unseen = useMemo(() => unseenByPage(findings, seen), [findings, seen]);
  const visible = useVisible();
  useEffect(() => {
    if (!visible || !seenLoaded || !isFindingPage(page)) return;
    const fresh = findings.filter((f) => f.page === page && !seen.has(f.key)).map((f) => f.key);
    if (fresh.length) setSeenList([...(seenList ?? []), ...fresh].slice(-500));
  }, [visible, seenLoaded, page, findings, seen]);

  // The go-live QA journey, if one is running in this tab.
  const [qa, setQa] = useTabValue<QaState>(tabId === null ? null : qaKey(tabId));
  const qaRun = useMemo(() => (qa ? qaReport(log, qa.since, qa.skipped as QaStepId[]) : null), [log, qa]);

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
  async function newVisitor(origins: string[]): Promise<boolean> {
    if (!tab?.url || !site) return false;
    const { tabId, url } = tab;
    const since = Date.now();
    setResetting({ tab, since });
    try {
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => sessionStorage.clear() }).catch(() => undefined);
      await chrome.tabs.update(tabId, { url: 'about:blank' });
      await waitForUrl(tabId, (u) => u === '' || u === 'about:blank', 5000);
      await clearSite(site, origins);
      await send<boolean>({ type: 'clear', tabId }).catch(() => false);
      setOpenRows(new Set());
      await chrome.tabs.update(tabId, { url });
      setResetAt(Date.now());
      return true;
    } catch {
      setResetting(null);
      await chrome.tabs.update(tabId, { url }).catch(() => undefined);
      return false;
    }
  }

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
    setStatus('Log cleared for this tab.');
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

  // Watching: the rail and its pages.
  if (state === 'watching' && tab) {
    return (
      <MaskContext.Provider value={mask}>
      <NoteBase.Provider value={noteBase}>
      <div class="shell">
        <nav class="dsi-rail rail" aria-label="Atomiser pages">
          <div class="rail-inner">
            <div class="rail-logo">
              <Logo />
              <span class="live-dot" role="img" aria-label={`Watching ${site ?? 'this tab'}`} title={`Watching ${site ?? 'this tab'}`} />
            </div>
            {PAGES.map((p) => {
              const n = isFindingPage(p.id) ? unseen[p.id] : 0;
              const qaMark = p.id === 'qa' && qaRun ? `${qaRun.done}/${qaRun.total}` : null;
              return (
                <button
                  type="button"
                  key={p.id}
                  class="dsi-rail-item"
                  aria-current={page === p.id ? 'page' : undefined}
                  aria-label={n ? `${p.label}, ${n} new ${n === 1 ? 'finding' : 'findings'}` : qaMark ? `${p.label}, ${qaRun!.done} of ${qaRun!.total} steps` : undefined}
                  onClick={() => setPage(p.id)}
                >
                  <span class="rail-icon">
                    <RailIcon id={p.id} />
                    {n > 0 && <span class="rail-dot" aria-hidden="true" />}
                  </span>
                  {qaMark ? <span class="rail-qa dsi-mono">{qaMark}</span> : p.label}
                </button>
              );
            })}
            <span class="rail-rule" aria-hidden="true" />
            <button
              type="button"
              class="dsi-rail-item"
              aria-current={page === 'recheck' ? 'page' : undefined}
              aria-label={unseen.recheck ? `Re-check, ${unseen.recheck} new ${unseen.recheck === 1 ? 'difference' : 'differences'} from the good run` : undefined}
              onClick={() => setPage('recheck')}
            >
              <span class="rail-icon">
                <RailIcon id="recheck" />
                {unseen.recheck > 0 && <span class="rail-dot" aria-hidden="true" />}
              </span>
              Re-check
            </button>
            <button type="button" class="dsi-rail-item" aria-current={page === 'log' ? 'page' : undefined} onClick={() => setPage('log')}>
              <span class="rail-icon">
                <RailIcon id="log" />
              </span>
              Log
            </button>
            <MaskButton on={masked} onToggle={setMasked} class="icon-btn mask-btn rail-mask" />
          </div>
        </nav>
        <main class="main">
          {page === 'home' && (
            <DashboardPage
              d={dash}
              site={site}
              now={now}
              masked={masked}
              onMask={setMasked}
              onNavigate={setPage}
              qa={qaRun ? { done: qaRun.done, total: qaRun.total } : null}
            />
          )}
          {page === 'qa' && (
            <QaPage
              report={qaRun}
              site={site}
              onStart={() => setQa({ since: Date.now(), skipped: [] })}
              onStop={() => setQa(undefined)}
              onSkip={(id, skip) => qa && setQa({ ...qa, skipped: skip ? [...new Set([...qa.skipped, id])] : qa.skipped.filter((x) => x !== id) })}
            />
          )}
          {page === 'setup' &&
            (current ? <SetupPage group={current} report={reports.setup} /> : <p class="empty">Waiting for the page to load…</p>)}
          {page === 'context' && <ContextPage log={log} report={reports.context} />}
          {page === 'events' && <EventsPage log={log} report={reports.events} onClear={() => void clear()} />}
          {page === 'api' && <ApiPage log={log} report={reports.api} onNavigate={setPage} />}
          {page === 'experiences' && <ExperiencesPage log={log} report={reports.experiences} />}
          {page === 'identity' && <IdentityPage log={log} report={reports.identity} masked={masked} onMask={setMasked} />}
          {page === 'errors' && <ErrorsPage r={reports.errors} />}
          {page === 'recheck' && site && (
            <RecheckPage
              site={site}
              tabId={tab.tabId}
              tabUrl={tab.url}
              windowId={windowId}
              log={log}
              runs={runs}
              live={live}
              liveGood={good}
              now={now}
              onNewVisitor={newVisitor}
              resetAt={resetAt}
            />
          )}
          {page === 'log' && (
            <>
              <PageHeader title="Log" where={site ? `${site} · ${NAME} ${VERSION}` : null}>
                Everything DY did on each page load, newest first.
              </PageHeader>
              {latest && <Facts group={latest} />}
              <ClickTest log={log} tabId={tab.tabId} now={now} />
              {log.length > 0 ? <LogList {...logView} /> : <p class="empty">Waiting for the page to load…</p>}
              {footer}
            </>
          )}
        </main>
      </div>
      </NoteBase.Provider>
      </MaskContext.Provider>
    );
  }

  // Not watching yet: what to do next, and any log kept from before.
  return (
    <div class="app">
      <header class="head">
        <Logo />
        <div class="site">
          <h1>{site ?? NAME}</h1>
          <span>{site ? `${NAME} · ${VERSION}` : VERSION}</span>
        </div>
      </header>

      {state === 'no-site' && (
        <StateCard
          title="Open a customer site"
          text={`Go to the site you want to inspect and click the ${NAME} icon in the toolbar. The panel follows the tab you're on.`}
        />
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

      {log.length > 0 && <LogList {...logView} />}
      {footer}
    </div>
  );
}

render(<App />, document.getElementById('app')!);
