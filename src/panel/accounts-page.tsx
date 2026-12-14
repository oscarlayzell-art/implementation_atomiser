// My accounts (0.7.23): every customer site checked, grouped into accounts by DY section, ordered
// so the TAM sees where to spend time: High fixes first, then Medium (fixes with no priority count
// as Medium), then the longest since validated. An account opens to its latest run, notes, sections
// and runs. Built in src/checks/accounts.ts from what the Atomiser keeps; the background notes each
// host DY's script ran on. Nothing leaves the browser.

import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ACCOUNTS_KEY,
  accountOfSite,
  addAccount,
  addUrl,
  agoText,
  buildAccounts,
  filterAccounts,
  HOSTS_KEY,
  hostsFromLog,
  mediumOf,
  mergeAccounts,
  noteHost,
  readSection,
  readUrl,
  setMeta,
  setTypedSection,
  sitesOf,
  sortAccounts,
  totalsOf,
  typedSection,
  type AccountFilter,
  type AccountStore,
  type AccountView,
  type AccountsInput,
  type Counts,
  type HostsSeen,
  type RunRef,
  type SectionLabel,
  type SectionView,
  type SortBy,
} from '../checks/accounts.ts';
import type { QaRun, Triage } from '../checks/qa-runs.ts';
import { adminUrl } from '../shared/dy.ts';
import type { LogEntry } from '../shared/log.ts';
import { visitLogKey, type SiteVisits } from '../shared/visits.ts';
import { useRemembered } from './parts.tsx';

/** Where opening a site lands: QA, on a saved run, on its Steps or Fixes. */
export interface OpenIntent {
  page: 'qa';
  runId: string;
  view: 'steps' | 'fixes';
}
export type OpenSite = (url: string, intent?: OpenIntent) => void;

const WATCHED = /^(qaRuns|triage|visits):/;
const isWatched = (k: string) => k === HOSTS_KEY || k === ACCOUNTS_KEY || WATCHED.test(k);

/** Sites whose hosts were read from their newest saved visit this session (from before 0.7.23). */
const backfilled = new Set<string>();

async function readInput(): Promise<Omit<AccountsInput, 'now'>> {
  const local = chrome.storage.local;
  const keys = typeof local.getKeys === 'function' ? (await local.getKeys()).filter(isWatched) : null;
  const all = (keys ? await local.get(keys) : await local.get(null)) as Record<string, unknown>;
  const runs: Record<string, QaRun[]> = {};
  const triage: Record<string, Triage> = {};
  const visits: Record<string, SiteVisits> = {};
  for (const [k, v] of Object.entries(all)) {
    const m = /^(qaRuns|triage|visits):(.+)$/.exec(k);
    if (!m || !v) continue;
    if (m[1] === 'qaRuns' && Array.isArray(v)) runs[m[2]] = v as QaRun[];
    else if (m[1] === 'triage') triage[m[2]] = v as Triage;
    else if (m[1] === 'visits' && Array.isArray((v as SiteVisits).visits)) visits[m[2]] = v as SiteVisits;
  }
  return { hosts: (all[HOSTS_KEY] ?? {}) as HostsSeen, store: (all[ACCOUNTS_KEY] ?? {}) as AccountStore, runs, triage, visits };
}

/** Sites saved before 0.7.23 have visits but no hosts: their newest visit's log gives them, once. */
async function backfill(input: Omit<AccountsInput, 'now'>): Promise<void> {
  const known = new Set(Object.values(input.hosts).map((h) => h.site));
  let hosts = input.hosts;
  let changed = false;
  for (const [site, index] of Object.entries(input.visits)) {
    if (known.has(site) || backfilled.has(site)) continue;
    backfilled.add(site);
    const v = index.visits[0];
    if (!v) continue;
    const key = visitLogKey(v.id);
    const log = ((await chrome.storage.local.get(key))[key] ?? []) as LogEntry[];
    for (const h of hostsFromLog(log)) {
      hosts = noteHost(hosts, h.host, h.section, h.t);
      changed = true;
    }
  }
  if (changed) {
    // Merged with what the background wrote meanwhile: its sightings are newer.
    const now = ((await chrome.storage.local.get(HOSTS_KEY))[HOSTS_KEY] ?? {}) as HostsSeen;
    let merged = hosts;
    for (const [host, h] of Object.entries(now)) merged = noteHost(merged, host, h.section, h.last);
    await chrome.storage.local.set({ [HOSTS_KEY]: merged });
  }
}

/** Everything the accounts are built from, read again whenever one of its keys changes. */
function useAccountsInput(on = true): Omit<AccountsInput, 'now'> | null {
  const [input, setInput] = useState<Omit<AccountsInput, 'now'> | null>(null);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      void readInput()
        .then((i) => {
          if (!alive) return;
          setInput(i);
          void backfill(i).catch(() => undefined);
        })
        .catch(() => undefined);
    load();
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !Object.keys(changes).some(isWatched)) return;
      clearTimeout(timer);
      timer = setTimeout(load, 300);
    };
    chrome.storage.onChanged.addListener(changed);
    return () => {
      alive = false;
      clearTimeout(timer);
      chrome.storage.onChanged.removeListener(changed);
    };
  }, [on]);
  return input;
}

/** The account a site is in, for Home: its name, how many sites it holds, a section typed by hand. */
export interface SiteAccount {
  id: string | null;
  name: string | null;
  sites: number;
  typed: string | null;
  /** Saves a section ID typed for this site; false when it isn't one. */
  saveSection: (raw: string) => boolean;
}

/** Read only while Home is on screen (`on`): every site's runs are read to build the accounts. */
export function useSiteAccount(site: string | null, on: boolean, at: { section: string | null; host: string | null }): SiteAccount | null {
  const input = useAccountsInput(on && !!site);
  const account = useMemo(() => (input && site ? accountOfSite(buildAccounts({ ...input, now: Date.now() }), site, at) : null), [input, site, at.section, at.host]);
  return useMemo(() => {
    if (!site || !input) return null;
    return {
      id: account?.id ?? null,
      name: account?.name ?? null,
      sites: account ? sitesOf(account) : 0,
      typed: typedSection(account),
      saveSection: (raw) => {
        const section = readSection(raw);
        if (!section) return false;
        void saveStore((s) => setTypedSection(s, account, site, section, Date.now())).catch(() => undefined);
        return true;
      },
    };
  }, [site, input, account]);
}

async function saveStore(change: (s: AccountStore) => AccountStore): Promise<void> {
  const s = ((await chrome.storage.local.get(ACCOUNTS_KEY))[ACCOUNTS_KEY] ?? {}) as AccountStore;
  await chrome.storage.local.set({ [ACCOUNTS_KEY]: change(s) });
}

// ---- Small parts -------------------------------------------------------------------------------

function Icon({ d, size = 14 }: { d: ComponentChildren; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style={{ flex: 'none' }}>
      {d}
    </svg>
  );
}
const OPEN_D = (
  <>
    <path d="M14 4h6v6M20 4l-9 9" />
    <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </>
);
const CHEVRON_D = <path d="M9 6l6 6-6 6" />;
const BACK_D = <path d="M15 6l-6 6 6 6" />;
const PIN_D = <path d="M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7" />;
const PLUS_D = <path d="M12 5v14M5 12h14" />;
const CLOCK_D = (
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </>
);

function Pills({ c }: { c: Counts }) {
  const m = mediumOf(c);
  if (!c.high && !m && !c.low) return <span class="acct-none">No open fixes</span>;
  return (
    <span class="acct-pills">
      {c.high > 0 && (
        <span class="acct-pill acct-pill--high">
          High <b>{c.high}</b>
        </span>
      )}
      {m > 0 && (
        <span class="acct-pill acct-pill--medium" title={c.unset ? `${c.unset} with no priority yet: counted as Medium until you set one` : undefined}>
          Medium <b>{m}</b>
          {c.unset > 0 && <span class="acct-unset">· {c.unset} unset</span>}
        </span>
      )}
      {c.low > 0 && (
        <span class="acct-pill acct-pill--low">
          Low <b>{c.low}</b>
        </span>
      )}
    </span>
  );
}

function Tag({ children, accent }: { children: ComponentChildren; accent?: boolean }) {
  return <span class={accent ? 'acct-tag acct-tag--accent' : 'acct-tag'}>{children}</span>;
}

const dateText = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const timeText = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const whenText = (t: number, now: number) => {
  const ago = agoText(t, now);
  return ago === 'today' || ago === 'yesterday' ? `${ago}, ${timeText(t)}` : `${dateText(t)}, ${timeText(t)}`;
};
const hostOfUrl = (url: string | null) => {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
};

function OpenButton({ url, onOpen, label }: { url: string; onOpen: OpenSite; label?: string }) {
  const host = hostOfUrl(url) ?? url;
  const text = label ?? `Open ${host} in a new tab`;
  return (
    <button type="button" class="icon-btn acct-open" aria-label={text} title={text} onClick={() => onOpen(url)}>
      <Icon d={OPEN_D} />
    </button>
  );
}

// ---- The list ----------------------------------------------------------------------------------

function Row({ a, now, onOpen, onPick }: { a: AccountView; now: number; onOpen: OpenSite; onPick: (id: string) => void }) {
  const others = a.urls - 1;
  const shown = hostOfUrl(a.openUrl);
  return (
    <li class="acct-row">
      <button type="button" class="acct-pick" onClick={() => onPick(a.id)} aria-label={`Open the ${a.name} account`}>
        <span class="acct-name">
          {a.name}
          {a.pinned && (
            <span class="acct-pin" role="img" aria-label="Pinned">
              <Icon d={PIN_D} size={12} />
            </span>
          )}
          {a.hidden && <Tag>Hidden</Tag>}
          {a.sections.length > 0 && a.sections.every((s) => s.label === 'Staging') && <Tag>Staging</Tag>}
          {a.due && <Tag accent>Due</Tag>}
        </span>
        {shown && (
          <span class="acct-host">
            {shown}
            {others > 0 ? ` + ${others} more` : ''}
          </span>
        )}
        <span class="acct-when">
          {a.validated !== null ? (
            <>
              Validated {agoText(a.validated, now)} <span class="muted">· {dateText(a.validated)}</span>
            </>
          ) : (
            <>
              No QA run yet
              {a.lastLooked !== null && <span class="muted"> · last looked at {dateText(a.lastLooked)}</span>}
            </>
          )}
        </span>
        {a.counts && <Pills c={a.counts} />}
      </button>
      <span class="acct-row-end">
        {a.openUrl && <OpenButton url={a.openUrl} onOpen={onOpen} />}
        <span class="acct-chevron" aria-hidden="true">
          <Icon d={CHEVRON_D} />
        </span>
      </span>
    </li>
  );
}

function AddForm({ onDone }: { onDone: (id: string | null) => void }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [section, setSection] = useState('');
  const [error, setError] = useState('');
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  async function save(e: Event) {
    e.preventDefault();
    const u = readUrl(url);
    if (!u) return setError('Type the site’s address, such as www.example.com.');
    const s = section.trim() ? readSection(section) : null;
    if (section.trim() && !s) return setError('A section ID is digits only, such as 9876543.');
    let id: string | null = null;
    await saveStore((store) => {
      const r = addAccount(store, { name, url: u.url, section: s }, Date.now());
      id = r.id;
      return r.store;
    });
    onDone(id);
  }
  return (
    <form class="card acct-form" onSubmit={(e) => void save(e)} aria-label="Add an account">
      <span class="acct-form-title">Add an account you haven’t checked yet</span>
      <label class="acct-field">
        <span>Name</span>
        <input ref={first} type="text" value={name} onInput={(e) => setName(e.currentTarget.value)} placeholder="Customer name" />
      </label>
      <label class="acct-field">
        <span>URL</span>
        <input type="text" value={url} onInput={(e) => setUrl(e.currentTarget.value)} placeholder="www.example.com" required />
      </label>
      <label class="acct-field">
        <span>Section</span>
        <input type="text" inputMode="numeric" value={section} onInput={(e) => setSection(e.currentTarget.value)} placeholder="Optional: found on your first visit" />
      </label>
      {error && (
        <p class="note acct-error" role="alert">
          {error}
        </p>
      )}
      <span class="acct-actions">
        <button type="submit" class="btn btn--primary btn--small">
          Add account
        </button>
        <button type="button" class="btn btn--small" onClick={() => onDone(null)}>
          Cancel
        </button>
      </span>
    </form>
  );
}

const SORTS: Array<[SortBy, string, string]> = [
  ['priority', 'Priority', 'High first, then Medium, then the longest since validated'],
  ['validated', 'Last validated', 'The longest since validated first'],
  ['name', 'A–Z', 'By name'],
];

function List(props: { accounts: AccountView[]; now: number; onOpen: OpenSite; onPick: (id: string) => void; compact?: boolean }) {
  const [sort, setSort] = useRemembered<SortBy>('ia:accounts-sort', 'priority');
  const [filter, setFilter] = useState<AccountFilter>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [adding, setAdding] = useState(false);
  const hiddenCount = props.accounts.filter((a) => a.hidden).length;
  const visible = showHidden ? props.accounts : props.accounts.filter((a) => !a.hidden);
  const totals = totalsOf(visible);
  const sorted = sortAccounts(filterAccounts(visible, filter), sort);
  const validated = sorted.filter((a) => a.counts);
  const notYet = sorted.filter((a) => !a.counts);
  const sections = new Set(visible.flatMap((a) => a.sections.map((s) => s.id ?? `none:${a.id}`))).size;
  const tile = (f: Exclude<AccountFilter, null>, n: number, label: string, sub: string, cls: string) => (
    <button type="button" class={`acct-tile ${cls}`} aria-pressed={filter === f} onClick={() => setFilter(filter === f ? null : f)}>
      <b>{n}</b>
      <span>{label}</span>
      <span class="muted">{sub}</span>
    </button>
  );
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  return (
    <>
      <header class="page-header">
        <span class="where">
          {plural(visible.length, 'account')} · {plural(sections, 'section')}
        </span>
        <div class="title-row">
          {props.compact ? <h2 class="acct-h">My accounts</h2> : <h1>My accounts</h1>}
          {!adding && (
            <button type="button" class="btn btn--primary btn--small" onClick={() => setAdding(true)}>
              <Icon d={PLUS_D} />
              Add account
            </button>
          )}
        </div>
      </header>
      {adding && (
        <AddForm
          onDone={(id) => {
            setAdding(false);
            if (id) props.onPick(id);
          }}
        />
      )}
      {!visible.length && !adding && (
        <section class="card">
          <p class="lead">Accounts appear here as you check their sites, grouped by the DY section in their script. Add one you haven’t checked yet with Add account.</p>
        </section>
      )}
      {visible.length > 0 && (
        <section class="card acct-summary" aria-label="Where your time goes">
          <span class="acct-summary-title">Where your time goes</span>
          <div class="acct-tiles">
            {tile('high', totals.high, 'High', plural(totals.highAccounts, 'account'), 'acct-tile--high')}
            {tile('medium', totals.medium, 'Medium', plural(totals.mediumAccounts, 'account'), 'acct-tile--medium')}
            {tile('no-run', totals.noRun, 'No QA run', plural(totals.noRun, 'account'), '')}
          </div>
          <p class="note">
            Open fixes from each account’s latest Go-live QA runs, by the priority you set; fixes you haven’t prioritised count as Medium.{' '}
            {filter ? (
              <button type="button" class="link" onClick={() => setFilter(null)}>
                Show every account
              </button>
            ) : (
              'Tap a box to show only those accounts.'
            )}
          </p>
        </section>
      )}
      {visible.length > 1 && (
        <div class="acct-sortbar">
          <span class="acct-label">Sort</span>
          <div class="acct-seg" role="group" aria-label="Sort accounts">
            {SORTS.map(([id, label, title]) => (
              <button key={id} type="button" aria-pressed={sort === id} title={title} onClick={() => setSort(id)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {validated.length > 0 && (
        <ul class="acct-list" aria-label="Validated accounts">
          {validated.map((a) => (
            <Row key={a.id} a={a} now={props.now} onOpen={props.onOpen} onPick={props.onPick} />
          ))}
        </ul>
      )}
      {notYet.length > 0 && (
        <section class="block" aria-label="Not validated yet">
          <div class="block-head">
            <h2>Not validated yet</h2>
          </div>
          <ul class="acct-list">
            {notYet.map((a) => (
              <Row key={a.id} a={a} now={props.now} onOpen={props.onOpen} onPick={props.onPick} />
            ))}
          </ul>
        </section>
      )}
      {props.accounts.length > 0 && (
        <p class="note">
          Sites join this list when you check them, grouped into accounts by section ID.{' '}
          {hiddenCount > 0 && (
            <>
              {hiddenCount} hidden ·{' '}
              <button type="button" class="link" onClick={() => setShowHidden(!showHidden)}>
                {showHidden ? 'Hide them' : 'Show'}
              </button>
              .{' '}
            </>
          )}
          Kept in this browser and included in Back up.
        </p>
      )}
    </>
  );
}

// ---- One account -------------------------------------------------------------------------------

function TextSetting(props: { label: string; value: string; multiline?: boolean; placeholder: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(props.value);
  useEffect(() => setV(props.value), [props.value]);
  const save = () => {
    if (v !== props.value) props.onSave(v);
  };
  return (
    <label class="acct-field">
      <span>{props.label}</span>
      {props.multiline ? (
        <textarea rows={2} value={v} placeholder={props.placeholder} onInput={(e) => setV(e.currentTarget.value)} onBlur={save} />
      ) : (
        <input type="text" value={v} placeholder={props.placeholder} onInput={(e) => setV(e.currentTarget.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && save()} />
      )}
    </label>
  );
}

function SectionCard({ s, a, now, onOpen }: { s: SectionView; a: AccountView; now: number; onOpen: OpenSite }) {
  const setLabel = (label: SectionLabel) =>
    s.id && void saveStore((st) => setMeta(st, a.id, { labels: { ...(st[a.id]?.labels ?? {}), [s.id!]: label } }, Date.now()));
  return (
    <div class="card acct-section">
      <div class="acct-section-head">
        {s.id ? (
          <>
            <span class="muted">Section</span>
            <span class="acct-sid">{s.id}</span>
            {s.region && <Tag>{s.region}</Tag>}
            <button
              type="button"
              class={s.label === 'Staging' ? 'acct-tag acct-tag--accent acct-tag-btn' : 'acct-tag acct-tag-btn'}
              title="Change between Production and Staging"
              onClick={() => setLabel(s.label === 'Staging' ? 'Production' : 'Staging')}
            >
              {s.label}
            </button>
            <span class="acct-spacer" />
            <a href={adminUrl(s.id)} target="_blank" rel="noreferrer" class="acct-admin">
              DY admin
            </a>
          </>
        ) : (
          <span class="muted">No DY script seen on these pages</span>
        )}
      </div>
      <span class="acct-sub">
        {s.latest ? `Validated ${whenText(s.latest.until, now)}` : s.unconfirmed ? 'Added by hand · not visited yet' : 'No QA run yet'}
      </span>
      {s.latest && <Pills c={s.latest.counts} />}
      <ul class="acct-hosts">
        {s.hosts.map((h) => (
          <li key={h.host}>
            <span class="acct-host-text">
              <span class="acct-host">{h.manual ? h.url.replace(/^https:\/\//, '').replace(/\/$/, '') : h.host}</span>
              <span class="muted">
                {h.validated !== null
                  ? `QA run ${agoText(h.validated, now)}`
                  : h.last !== null
                    ? `looked at ${agoText(h.last, now) === 'today' ? 'today' : dateText(h.last)}`
                    : s.id && s.unconfirmed
                      ? 'section confirmed on your first visit'
                      : 'not visited yet'}
              </span>
            </span>
            <OpenButton url={h.url} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function RunRow({ r, latest, now, onOpen }: { r: RunRef; latest: boolean; now: number; onOpen: OpenSite }) {
  const url = r.host ? `https://${r.host}/` : `https://${r.site}/`;
  return (
    <li class="acct-run">
      <button type="button" class="acct-pick" onClick={() => onOpen(url, { page: 'qa', runId: r.id, view: 'steps' })} aria-label={`Open the run of ${whenText(r.since, now)} in Go-live QA`}>
        <span class="acct-name acct-name--run">
          {dateText(r.since)}, {timeText(r.since)}
          {latest && <Tag accent>Latest</Tag>}
          {r.replay && <Tag>Replay</Tag>}
        </span>
        <span class="acct-sub">
          {r.host ?? r.site} · {r.loads} page {r.loads === 1 ? 'load' : 'loads'} · {r.done} of {r.total} steps
        </span>
        <Pills c={r.counts} />
      </button>
      <span class="acct-chevron" aria-hidden="true">
        <Icon d={CHEVRON_D} />
      </span>
    </li>
  );
}

function AddUrlForm({ a, onDone }: { a: AccountView; onDone: () => void }) {
  const [url, setUrl] = useState('');
  const [section, setSection] = useState('');
  const [error, setError] = useState('');
  async function save(e: Event) {
    e.preventDefault();
    const u = readUrl(url);
    if (!u) return setError('Type the address, such as staging.example.com.');
    const s = section.trim() ? readSection(section) : null;
    if (section.trim() && !s) return setError('A section ID is digits only, such as 9876543.');
    await saveStore((st) => addUrl(st, a.id, { url: u.url, section: s }, Date.now()));
    onDone();
  }
  return (
    <form class="card acct-form" onSubmit={(e) => void save(e)} aria-label={`Add a URL to ${a.name}`}>
      <label class="acct-field">
        <span>URL</span>
        <input type="text" value={url} onInput={(e) => setUrl(e.currentTarget.value)} placeholder="staging.example.com" required />
      </label>
      <label class="acct-field">
        <span>Section</span>
        <input type="text" inputMode="numeric" value={section} onInput={(e) => setSection(e.currentTarget.value)} placeholder="Optional: found on your first visit" />
      </label>
      {error && (
        <p class="note acct-error" role="alert">
          {error}
        </p>
      )}
      <span class="acct-actions">
        <button type="submit" class="btn btn--primary btn--small">
          Add URL
        </button>
        <button type="button" class="btn btn--small" onClick={onDone}>
          Cancel
        </button>
      </span>
    </form>
  );
}

function Account(props: { a: AccountView; all: AccountView[]; now: number; onOpen: OpenSite; onBack: () => void }) {
  const { a, now, onOpen } = props;
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(a.name);
  const [addingUrl, setAddingUrl] = useState(false);
  const [merging, setMerging] = useState(false);
  const [into, setInto] = useState('');
  const others = props.all.filter((x) => x.id !== a.id).sort((x, y) => x.name.localeCompare(y.name));
  const patch = (p: Parameters<typeof setMeta>[2]) => void saveStore((st) => setMeta(st, a.id, p, Date.now()));
  const latest = a.latest;
  const latestUrl = latest ? (latest.host ? `https://${latest.host}/` : `https://${latest.site}/`) : null;
  const urlCount = a.urls;
  return (
    <>
      <header class="page-header">
        <button type="button" class="acct-back" onClick={props.onBack}>
          <Icon d={BACK_D} size={13} />
          All accounts
        </button>
        <div class="title-row">
          {renaming ? (
            <form
              class="acct-rename"
              onSubmit={(e) => {
                e.preventDefault();
                patch({ name: name.trim() || undefined });
                setRenaming(false);
              }}
            >
              <input type="text" value={name} aria-label="Account name" onInput={(e) => setName(e.currentTarget.value)} autoFocus />
              <button type="submit" class="btn btn--small">
                Save
              </button>
            </form>
          ) : (
            <h1>{a.name}</h1>
          )}
          {!renaming && (
            <button type="button" class="icon-btn acct-icon" aria-label="Rename" title="Rename" onClick={() => setRenaming(true)}>
              <Icon d={<path d="M4 20h4L19 9l-4-4L4 16v4z" />} />
            </button>
          )}
          <button
            type="button"
            class={a.pinned ? 'icon-btn acct-icon is-on' : 'icon-btn acct-icon'}
            aria-pressed={a.pinned}
            aria-label={a.pinned ? 'Unpin' : 'Pin to the top of the list'}
            title={a.pinned ? 'Unpin' : 'Pin to the top of the list'}
            onClick={() => patch({ pinned: a.pinned ? undefined : true })}
          >
            <Icon d={PIN_D} />
          </button>
        </div>
        <span class="where">
          {a.meta?.goLive ? `Go-live ${a.meta.goLive} · ` : ''}
          {a.sections.filter((s) => s.id).length} {a.sections.filter((s) => s.id).length === 1 ? 'section' : 'sections'} · {urlCount} {urlCount === 1 ? 'URL' : 'URLs'}
        </span>
      </header>

      <section class="card acct-latest">
        {latest && latestUrl ? (
          <>
            <span class="acct-latest-title">
              <Icon d={CLOCK_D} size={15} />
              Last validated {whenText(a.validated ?? latest.until, now)}
              {a.due && <Tag accent>Due</Tag>}
            </span>
            <span class="acct-sub">
              Go-live QA on <span class="acct-host">{latest.host ?? latest.site}</span> · {latest.done} of {latest.total} steps
            </span>
            {a.lastLooked !== null && a.lastLooked > latest.until + 60_000 && (
              <span class="note">Last looked at {whenText(a.lastLooked, now)}. A visit doesn’t count as validated.</span>
            )}
            {a.counts && <Pills c={a.counts} />}
            <span class="acct-actions">
              <button type="button" class="btn btn--primary btn--small" onClick={() => onOpen(latestUrl, { page: 'qa', runId: latest.id, view: 'fixes' })}>
                Open fixes
              </button>
              <button type="button" class="btn btn--small" onClick={() => onOpen(latestUrl, { page: 'qa', runId: latest.id, view: 'steps' })}>
                Open the run
              </button>
            </span>
            <span class="note">Opens the site in a new tab, on Go-live QA with this run. Replay this run is there.</span>
          </>
        ) : (
          <>
            <span class="acct-latest-title">
              <Icon d={CLOCK_D} size={15} />
              Not validated yet
            </span>
            <span class="acct-sub">
              {a.lastLooked !== null ? `Last looked at ${whenText(a.lastLooked, now)}. ` : ''}Open the site and run Go-live QA to see its fixes here.
            </span>
            {a.openUrl && (
              <span class="acct-actions">
                <button type="button" class="btn btn--primary btn--small" onClick={() => onOpen(a.openUrl!)}>
                  Open the site
                </button>
              </span>
            )}
          </>
        )}
      </section>

      <section class="block" aria-label="Go-live and notes">
        <div class="block-head">
          <h2>Go-live and notes</h2>
        </div>
        <div class="card acct-notes">
          <TextSetting label="Go-live" value={a.meta?.goLive ?? ''} placeholder="Date, such as 6 Jan" onSave={(v) => patch({ goLive: v.trim() || undefined })} />
          <TextSetting label="Notes" value={a.meta?.notes ?? ''} multiline placeholder="What to remember about this account" onSave={(v) => patch({ notes: v.trim() ? v : undefined })} />
        </div>
      </section>

      <section class="block" aria-label="Sections">
        <div class="block-head">
          <h2>Sections</h2>
          {!addingUrl && (
            <button type="button" class="link acct-headlink" onClick={() => setAddingUrl(true)}>
              + Add URL
            </button>
          )}
        </div>
        {addingUrl && <AddUrlForm a={a} onDone={() => setAddingUrl(false)} />}
        {a.sections.map((s) => (
          <SectionCard key={s.id ?? 'none'} s={s} a={a} now={now} onOpen={onOpen} />
        ))}
      </section>

      {a.runs.length > 0 && (
        <section class="block" aria-label="Go-live QA runs">
          <div class="block-head">
            <h2>Go-live QA runs</h2>
            <span class="block-aside">{a.runs.length} kept</span>
          </div>
          <ul class="acct-list">
            {a.runs.map((r, i) => (
              <RunRow key={r.id} r={r} latest={i === 0} now={now} onOpen={onOpen} />
            ))}
          </ul>
        </section>
      )}

      {merging ? (
        <form
          class="card acct-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!into) return;
            void saveStore((st) => mergeAccounts(st, a, into, Date.now())).then(props.onBack);
          }}
          aria-label="Merge into another account"
        >
          <label class="acct-field">
            <span>Merge into</span>
            <select value={into} onChange={(e) => setInto(e.currentTarget.value)}>
              <option value="">Choose an account</option>
              {others.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <p class="note">Its sections, URLs and notes move to that account, which keeps its own name.</p>
          <span class="acct-actions">
            <button type="submit" class="btn btn--primary btn--small" disabled={!into}>
              Merge
            </button>
            <button type="button" class="btn btn--small" onClick={() => setMerging(false)}>
              Cancel
            </button>
          </span>
        </form>
      ) : (
        <p class="note">
          {others.length > 0 && (
            <>
              <button type="button" class="link" onClick={() => setMerging(true)}>
                Merge into another account
              </button>
              {' · '}
            </>
          )}
          {a.hidden ? (
            <button type="button" class="link" onClick={() => patch({ hiddenAt: undefined })}>
              Show this account again
            </button>
          ) : (
            <button
              type="button"
              class="link"
              onClick={() => {
                patch({ hiddenAt: Date.now() });
                props.onBack();
              }}
            >
              Hide this account
            </button>
          )}
          . A hidden account comes back if you check one of its sites again.
        </p>
      )}
    </>
  );
}

// ---- The page ----------------------------------------------------------------------------------

/** My accounts: the list, or one account opened. `compact` on the screen with no site open. */
/** An account asked for from Home, once: coming back to My accounts later shows the list. */
let openTaken = 0;

export function AccountsPage(props: { onOpen: OpenSite; compact?: boolean; now?: number; open?: { id: string; n: number } | null }) {
  const input = useAccountsInput();
  const [openId, setOpenId] = useState<string | null>(() => {
    if (!props.open || props.open.n === openTaken) return null;
    openTaken = props.open.n;
    return props.open.id;
  });
  const [now, setNow] = useState(() => props.now ?? Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const accounts = useMemo(() => (input ? buildAccounts({ ...input, now }) : null), [input, now]);
  // A merge takes the opened account away: back to the list.
  const opened = openId && accounts ? accounts.find((a) => a.id === openId) ?? null : null;
  // (A new account shows a moment after it's saved, so only one that was there and went counts.)
  const found = useRef<string | null>(null);
  useEffect(() => {
    if (opened) found.current = opened.id;
    else if (openId && accounts && found.current === openId) setOpenId(null);
  }, [openId, accounts, opened]);
  // Opening or leaving an account starts at the top; the page's first draw keeps its scroll.
  const drawn = useRef(false);
  useEffect(() => {
    if (drawn.current) window.scrollTo(0, 0);
    drawn.current = true;
  }, [openId]);
  if (!accounts) return null;
  return (
    <div class="acct-page">
      {opened ? (
        <Account a={opened} all={accounts} now={now} onOpen={props.onOpen} onBack={() => setOpenId(null)} />
      ) : (
        <List accounts={accounts} now={now} onOpen={props.onOpen} onPick={setOpenId} compact={props.compact} />
      )}
    </div>
  );
}
