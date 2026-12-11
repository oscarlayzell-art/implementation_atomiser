// The Experiences page: the campaigns and variations served on each page load, from DY's script
// (its impression beacons) and from Choose (its answers), the visitor's global control group
// bucket, and what DY stores of its experiment selections (dyexps). Reports what was served; the
// checks on it live on the API calls page.

import type { Choice } from '../shared/api.ts';
import { groupByPage, type DyRequestEntry, type LogEntry } from '../shared/log.ts';
import { apiReport, type ApiCall, type Bucket } from './api.ts';
import { isFullLoad } from './setup.ts';
import { pageViews } from './signals.ts';
import { dataOf } from './types.ts';

/** A campaign DY's script served, as its impression beacons report it. Names aren't sent, only IDs. */
export interface ScriptServed {
  /** The campaign's ID: e in /var, expId in /batch. */
  campaign: string;
  /** The variations served: va in /var, varIds in /batch. */
  variations: string[];
  /** ve in /var, verId in /batch. */
  version: string | null;
  /** A recommendation strategy's impression, with the products it showed. */
  recs: boolean;
  products: number;
  /** How many impressions reported it on this page load. */
  times: number;
  t: number;
}

export interface ChooseServed {
  call: ApiCall;
  choice: Choice;
}

/** A Choose call on the load, with what it returned, or why that isn't known. */
export interface ChooseCall {
  call: ApiCall;
  served: ChooseServed[];
  /** Why its campaigns can't be read: its answer wasn't in the log, or was cut short. */
  missing: string | null;
}

export interface ExperienceLoad {
  index: number;
  url: string;
  t: number;
  full: boolean;
  /** The context type DY was told on this load, such as PRODUCT. */
  type: string | null;
  script: ScriptServed[];
  choose: ChooseCall[];
}

export interface StoredValue {
  name: string;
  where: 'local storage' | 'cookie';
  value: string;
  /** The value parsed, when it is JSON (or URL-encoded JSON). */
  decoded: unknown;
  t: number;
}

export interface ExperiencesReport {
  /** Newest first: each load that served something, and always the latest. */
  loads: ExperienceLoad[];
  bucket: Bucket | null;
  stored: StoredValue[];
  /** Whether any page load in the log was watched from build 0.3.0 on, which records dyexps. */
  storedWatched: boolean;
}

function idList(v: unknown): string[] {
  let x = v;
  if (typeof x === 'string') {
    try {
      x = JSON.parse(x);
    } catch {
      return x ? [x as string] : [];
    }
  }
  if (Array.isArray(x)) return x.map((y) => String(y));
  return x === null || x === undefined || x === '' ? [] : [String(x)];
}

const isBatch = (e: DyRequestEntry) => e.kind === 'batch' || (e.kind === 'px-other' && /\/batch(\/|$)/.test(e.path));

/** Every campaign impression in a DY request: /var t=ri, or /batch imp and strategy_imp items. */
type Impression = Omit<ScriptServed, 'times'> & { via: 'var' | 'batch' };

function impressions(e: DyRequestEntry): Impression[] {
  if (e.method === 'OPTIONS') return [];
  const body = dataOf(e.body?.value);
  if (e.kind === 'engagement') {
    const src = body.t !== undefined ? body : e.params;
    if (src.t !== 'ri' || src.e === undefined) return [];
    return [{ campaign: String(src.e), variations: idList(src.va), version: src.ve === undefined || src.ve === null ? null : String(src.ve), recs: false, products: 0, t: e.t, via: 'var' }];
  }
  if (!isBatch(e) || !Array.isArray(body.data)) return [];
  return body.data.flatMap((item) => {
    const d = dataOf(item);
    if ((d.type !== 'imp' && d.type !== 'strategy_imp') || d.expId === undefined || d.expId === null) return [];
    const rcom = Array.isArray(d.rcomInfo) ? d.rcomInfo : [];
    const products = rcom.reduce((n: number, r) => n + (Array.isArray(dataOf(r).slots) ? (dataOf(r).slots as unknown[]).length : 0), 0);
    return [{
      campaign: String(d.expId),
      variations: idList(d.varIds),
      version: d.verId === undefined || d.verId === null ? null : String(d.verId),
      recs: d.type === 'strategy_imp' || rcom.length > 0,
      products,
      t: e.t,
      via: 'batch' as const,
    }];
  });
}

/** JSON, or URL-encoded JSON, else null. */
export function decodeStored(value: string): unknown {
  for (const attempt of [value, safeDecode(value)]) {
    if (attempt === null) continue;
    const s = attempt.trim();
    if (!s.startsWith('{') && !s.startsWith('[')) continue;
    try {
      return JSON.parse(s);
    } catch {
      // try the next way
    }
  }
  return null;
}

function safeDecode(v: string): string | null {
  try {
    const d = decodeURIComponent(v);
    return d === v ? null : d;
  } catch {
    return null;
  }
}

const EXPS = /^_?dy_?(att_)?exps$/i;

export function experiencesReport(log: LogEntry[]): ExperiencesReport {
  const groups = groupByPage(log);
  const api = apiReport(log);
  const loads: ExperienceLoad[] = groups.map((group, index) => {
    // DY's script reports each impression twice (a /var beacon and a /batch item): count each way
    // apart, and keep the larger count.
    const served = new Map<string, ScriptServed & { counts: { var: number; batch: number } }>();
    for (const e of group.entries) {
      if (e.k !== 'dy') continue;
      for (const { via, ...imp } of impressions(e)) {
        const key = `${imp.campaign}|${[...imp.variations].sort().join(',')}`;
        const had = served.get(key) ?? { ...imp, times: 0, counts: { var: 0, batch: 0 } };
        had.counts[via]++;
        had.times = Math.max(had.counts.var, had.counts.batch);
        had.products = Math.max(had.products, imp.products);
        had.recs ||= imp.recs;
        had.t = Math.min(had.t, imp.t);
        served.set(key, had);
      }
    }
    const choose: ChooseCall[] = (api.loads[index]?.calls ?? [])
      .filter((c) => c.kind === 'choose')
      .map((call) => ({
        call,
        served: (call.answer?.choices ?? []).map((choice) => ({ call, choice })),
        missing: call.answer ? null : call.answerCut ? 'Its answer was cut short in this log, so its campaigns can\u2019t be read. Builds from 0.3.0 keep whole answers.' : 'Its answer isn\u2019t in the log.',
      }));
    const ctx = pageViews(group).find((v) => v.ctx)?.ctx ?? null;
    return {
      index,
      url: group.page?.url ?? '',
      t: group.page?.t ?? group.entries[0]?.t ?? 0,
      full: isFullLoad(group),
      type: ctx?.type ?? null,
      script: [...served.values()].map(({ counts: _counts, ...x }) => x).sort((a, b) => a.t - b.t),
      choose,
    };
  });

  // DY's experiment selections, as last seen: local storage from the watcher's notes, and any cookie.
  const stored = new Map<string, StoredValue>();
  let storedWatched = false;
  for (const e of [...log].sort((a, b) => a.t - b.t)) {
    if (e.k === 'note' && (e.kind === 'load' || e.kind === 'storage')) {
      const storage = dataOf(dataOf(e.data).storage);
      if (storage.exps === undefined) continue;
      storedWatched = true;
      for (const [name, value] of Object.entries(dataOf(storage.exps))) {
        if (typeof value === 'string') stored.set(`local:${name}`, { name, where: 'local storage', value, decoded: decodeStored(value), t: e.t });
      }
    } else if (e.k === 'cookies') {
      for (const c of e.cookies) if (EXPS.test(c.name)) stored.set(`cookie:${c.name}`, { name: c.name, where: 'cookie', value: c.value, decoded: decodeStored(c.value), t: e.t });
    }
  }

  const latest = loads.length - 1;
  return {
    loads: loads.filter((l, i) => i === latest || l.script.length || l.choose.length).reverse(),
    bucket: api.bucket,
    stored: [...stored.values()],
    storedWatched,
  };
}
