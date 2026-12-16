// A backup of everything the Atomiser keeps in this browser: saved QA runs, earlier visits, fix
// triage, test logins, recordings, and the panel's own settings and log marks. Saved as a JSON file
// and restored into any build, so nothing is lost when the extension is loaded from a new folder or
// on another computer. Pure: the panel reads and writes Chrome's storage (src/panel/saved-data.tsx).
//
// Restore adds, it never deletes: a key the browser lacks is taken from the file; lists are joined
// (by id where items have one); objects are joined key by key; where both hold a plain value, the
// browser's own wins.

import { USAGE_KEY } from './usage.ts';

export const BACKUP_TOOL = 'Implementation Atomiser';
export const BACKUP_KIND = 'saved-data';

export interface Backup {
  tool: typeof BACKUP_TOOL;
  kind: typeof BACKUP_KIND;
  /** The build that made it. */
  version: string;
  /** Epoch ms. */
  exportedAt: number;
  /** chrome.storage.local, whole. */
  local: Record<string, unknown>;
  /** The panel page's localStorage keys the Atomiser writes (ia.*, ia:*). */
  panel: Record<string, string>;
}

/** Keys that hold nothing worth carrying: stores removed from the Atomiser. */
const DROPPED = [/^rec:/, /^runs:/];
/** The panel's own localStorage keys. */
export const isPanelKey = (k: string): boolean => /^ia[.:]/.test(k);

export function makeBackup(local: Record<string, unknown>, panel: Record<string, string>, version: string, now: number): Backup {
  const p: Record<string, string> = {};
  for (const [k, v] of Object.entries(panel)) if (isPanelKey(k)) p[k] = v;
  // The usage trail stays on this computer: it leaves only by Export usage (0.7.40).
  const { [USAGE_KEY]: _usage, ...kept } = local;
  return { tool: BACKUP_TOOL, kind: BACKUP_KIND, version, exportedAt: now, local: kept, panel: p };
}

export const backupFileName = (now: number): string => {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `implementation-atomiser-saved-data-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** True when the parsed JSON is a backup (and not a log or a HAR). */
export function isBackup(v: unknown): v is Backup {
  return isObj(v) && v.tool === BACKUP_TOOL && v.kind === BACKUP_KIND && isObj(v.local);
}

export type ParsedBackup = { ok: true; backup: Backup } | { ok: false; reason: string };

export function parseBackup(text: string): ParsedBackup {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, reason: "This file isn't JSON, so it isn't a backup of saved data." };
  }
  if (!isBackup(v)) return { ok: false, reason: "This file isn't a backup of the Atomiser's saved data. Use Back up to make one." };
  const panel: Record<string, string> = {};
  if (isObj(v.panel)) for (const [k, s] of Object.entries(v.panel)) if (isPanelKey(k) && typeof s === 'string') panel[k] = s;
  return { ok: true, backup: { ...v, panel, version: String(v.version ?? ''), exportedAt: Number(v.exportedAt) || 0 } };
}

const idOf = (x: unknown): string | null => (isObj(x) && typeof x.id === 'string' ? x.id : null);

/** Joins what the browser holds (mine) with the file's (theirs). Mine wins where both hold a plain value. */
export function mergeValue(mine: unknown, theirs: unknown): unknown {
  if (mine === undefined || mine === null) return theirs;
  if (theirs === undefined || theirs === null) return mine;
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    // Lists of things with ids (runs, visits): join by id, the browser's copy first.
    if (mine.every((x) => idOf(x) !== null) && theirs.every((x) => idOf(x) !== null)) {
      const have = new Set(mine.map(idOf));
      const joined = [...mine, ...theirs.filter((x) => !have.has(idOf(x)))];
      // Runs and visits are kept newest first.
      const since = (x: unknown) => (isObj(x) && typeof x.since === 'number' ? x.since : null);
      return joined.every((x) => since(x) !== null) ? joined.sort((a, b) => since(b)! - since(a)!) : joined;
    }
    // Lists of plain values (site names): join without repeats.
    const plain = (x: unknown) => x === null || typeof x !== 'object';
    if (mine.every(plain) && theirs.every(plain)) return [...mine, ...theirs.filter((x) => !mine.includes(x))];
    // Anything else (a visit's log entries): the same key is the same thing, so keep the browser's.
    return mine;
  }
  if (isObj(mine) && isObj(theirs)) {
    const out: Record<string, unknown> = { ...mine };
    for (const [k, v] of Object.entries(theirs)) out[k] = mergeValue(mine[k], v);
    return out;
  }
  return mine;
}

/** A visit the old browser still had open can't grow any more: it ended there. */
function endOpenVisits(key: string, v: unknown): unknown {
  if (!/^visits:/.test(key) || !isObj(v) || !Array.isArray(v.visits)) return v;
  return { ...v, visits: v.visits.map((x) => (isObj(x) && !x.endedBy ? { ...x, endedBy: 'restart' } : x)) };
}

export interface RestorePlan {
  /** Only the keys that change. */
  local: Record<string, unknown>;
  panel: Record<string, string>;
  counts: SavedCounts;
}

/** What to write so the browser holds both its own data and the file's. */
export function restorePlan(current: Record<string, unknown>, currentPanel: Record<string, string>, backup: Backup): RestorePlan {
  const local: Record<string, unknown> = {};
  for (const [k, raw] of Object.entries(backup.local)) {
    if (DROPPED.some((re) => re.test(k))) continue;
    // Which visits were open is the old browser's business; its visits are ended below.
    if (k === 'openVisits') continue;
    // Usage stays with the computer it was recorded on.
    if (k === USAGE_KEY) continue;
    const theirs = endOpenVisits(k, raw);
    const merged = mergeValue(current[k], theirs);
    if (JSON.stringify(merged) !== JSON.stringify(current[k])) local[k] = merged;
  }
  const panel: Record<string, string> = {};
  for (const [k, s] of Object.entries(backup.panel)) {
    const mine = currentPanel[k];
    if (mine === undefined) {
      panel[k] = s;
      continue;
    }
    try {
      const merged = JSON.stringify(mergeValue(JSON.parse(mine), JSON.parse(s)));
      if (merged !== mine) panel[k] = merged;
    } catch {
      // Not JSON: the browser's own setting stays.
    }
  }
  return { local, panel, counts: countSaved(backup.local) };
}

export interface SavedCounts {
  sites: number;
  qaRuns: number;
  visits: number;
  logins: number;
}

/** What a store holds, in the terms the panel shows. */
export function countSaved(local: Record<string, unknown>): SavedCounts {
  const sites = new Set<string>();
  let qaRuns = 0;
  let visits = 0;
  let logins = 0;
  for (const [k, v] of Object.entries(local)) {
    const m = /^(qaRuns|visits|login|triage):(.+)$/.exec(k);
    if (!m) continue;
    if (m[1] === 'qaRuns' && Array.isArray(v)) qaRuns += v.length;
    else if (m[1] === 'qaRuns' && isObj(v) && Array.isArray(v.runs)) qaRuns += v.runs.length;
    else if (m[1] === 'visits' && isObj(v) && Array.isArray(v.visits)) visits += v.visits.length;
    else if (m[1] === 'login' && v) logins += 1;
    else continue;
    sites.add(m[2]);
  }
  return { sites: sites.size, qaRuns, visits, logins };
}

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** "3 QA runs, 7 earlier visits and 1 test login, on 2 sites" */
export function countsText(c: SavedCounts): string {
  const parts = [c.qaRuns && n(c.qaRuns, 'QA run'), c.visits && n(c.visits, 'earlier visit'), c.logins && n(c.logins, 'test login')].filter(Boolean) as string[];
  if (!parts.length) return 'nothing saved yet';
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `${list}, on ${n(c.sites, 'site')}`;
}
