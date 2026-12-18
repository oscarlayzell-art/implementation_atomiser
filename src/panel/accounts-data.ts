// The accounts' storage, read and written by My accounts and by Home's new-site line (0.7.26).

import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  ACCOUNTS_KEY,
  ASK_FROM_KEY,
  buildAccounts,
  HOSTS_KEY,
  hostsFromLog,
  noteHost,
  type AccountStore,
  type AccountView,
  type AccountsInput,
  type HostsSeen,
} from '../checks/accounts.ts';
import type { QaRun, Triage } from '../checks/qa-runs.ts';
import type { LogEntry } from '../shared/log.ts';
import { visitLogKey, type SiteVisits } from '../shared/visits.ts';

const WATCHED = /^(qaRuns|triage|visits):/;
const isWatched = (k: string) => k === HOSTS_KEY || k === ACCOUNTS_KEY || k === ASK_FROM_KEY || WATCHED.test(k);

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
  const askFrom = typeof all[ASK_FROM_KEY] === 'number' ? (all[ASK_FROM_KEY] as number) : null;
  return { hosts: (all[HOSTS_KEY] ?? {}) as HostsSeen, store: (all[ACCOUNTS_KEY] ?? {}) as AccountStore, runs, triage, visits, askFrom };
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
// The last read, shared (0.7.40): a part that mounts later starts from it instead of from nothing,
// so Home's lines don't arrive one after another; reads at the same moment share one promise.
let lastInput: Omit<AccountsInput, 'now'> | null = null;
let reading: Promise<Omit<AccountsInput, 'now'>> | null = null;
const readShared = (): Promise<Omit<AccountsInput, 'now'>> =>
  (reading ??= readInput().then(
    (i) => {
      lastInput = i;
      reading = null;
      return i;
    },
    (e) => {
      reading = null;
      throw e;
    },
  ));

export function useAccountsInput(on = true): Omit<AccountsInput, 'now'> | null {
  const [input, setInput] = useState<Omit<AccountsInput, 'now'> | null>(() => lastInput);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      void readShared()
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
      timer = setTimeout(() => {
        reading = null;
        load();
      }, 300);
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

export interface Saved {
  before: AccountStore;
  after: AccountStore;
}

/** One change to the accounts store, read fresh first. What it was and became, for Undo. */
export async function saveStore(change: (s: AccountStore) => AccountStore): Promise<Saved> {
  const before = ((await chrome.storage.local.get(ACCOUNTS_KEY))[ACCOUNTS_KEY] ?? {}) as AccountStore;
  const after = change(before);
  await chrome.storage.local.set({ [ACCOUNTS_KEY]: after });
  return { before, after };
}

/** Undo: the accounts that change touched go back to what they were; anything changed since stays. */
export async function undoSave(saved: Saved): Promise<void> {
  const ids = new Set([...Object.keys(saved.before), ...Object.keys(saved.after)].filter((id) => saved.before[id] !== saved.after[id]));
  await saveStore((st) => {
    const next = { ...st };
    for (const id of ids) {
      if (saved.before[id]) next[id] = saved.before[id];
      else delete next[id];
    }
    return next;
  });
}

/** Every account, built again when what it's built from changes, and once a minute for "ago". */
export function useAccounts(fixedNow?: number): { accounts: AccountView[] | null; input: Omit<AccountsInput, 'now'> | null; now: number } {
  const input = useAccountsInput();
  const [now, setNow] = useState(() => fixedNow ?? Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const accounts = useMemo(() => (input ? buildAccounts({ ...input, now }) : null), [input, now]);
  return { accounts, input, now };
}
