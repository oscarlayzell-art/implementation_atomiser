// The Experiences page: the campaigns and variations served on each page load, from DY's script
// (its impression beacons) and from Choose (its answers), the visitor's global control group
// bucket, and what DY stores of its experiment selections (dyexps). Reports what was served; the
// checks on it live on the API calls page.

import type { Choice } from '../shared/api.ts';
import { groupByPage, pageIndexAt, pagesOf, type DyRequestEntry, type LogEntry } from '../shared/log.ts';
import { apiReport, type ApiCall, type Bucket } from './api.ts';
import { isKnownLoad } from './setup.ts';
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
  /** When the page load this page belongs to started (its first page's t). */
  load: number;
  /** Reached without a page load: a single-page site moved here. */
  moved: boolean;
}

export interface StoredValue {
  name: string;
  where: 'local storage' | 'cookie';
  value: string;
  /** The value parsed, when it is JSON (or URL-encoded JSON). */
  decoded: unknown;
  /** The value read as DY's script writes it (see parseExps), else null. */
  exps: StoredExp[] | null;
  /** How many of those entries name a campaign and variation the script reported in this visit. */
  matched: number;
  t: number;
}

/**
 * One experiment selection in dyexps, as DY's script 2.105 writes it (undocumented; read from the
 * order of its fields, which match the script's impression beacons):
 * campaign|version::0:firstServed:…|variation:…|n|…:lastServed, entries joined by ##.
 */
export interface StoredExp {
  /** e in /var, expId in /batch. */
  campaign: string;
  /** ve in /var, verId in /batch. */
  version: string | null;
  /** va in /var, varIds in /batch. */
  variations: string[];
  /** When the visitor was first given it, and when the script last served it, in ms since 1970. */
  first: number | null;
  last: number | null;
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

/** A time in ms since 1970 written into dyexps: 13 digits, from 2001 to 2100. */
function stampsIn(text: string): number[] {
  return (text.match(/(?<!\d)\d{13}(?!\d)/g) ?? []).map(Number).filter((n) => n > 1e12 && n < 4.1e12);
}

/** dyexps as DY's script writes it, else null (also when any entry doesn't fit the pattern). */
export function parseExps(value: string): StoredExp[] | null {
  const text = (safeDecode(value) ?? value).trim();
  if (!text || text.startsWith('{') || text.startsWith('[')) return null;
  const rows: StoredExp[] = [];
  for (const entry of text.split('##')) {
    if (!entry) continue;
    const f = entry.split('|');
    if (f.length < 3 || !/^\d+$/.test(f[0])) return null;
    const [version, ...rest] = f[1].split('::');
    const variations = f[2].split(':')[0].split(',').filter((x) => /^\d+$/.test(x));
    if (!variations.length) return null;
    rows.push({
      campaign: f[0],
      version: /^\d+$/.test(version) ? version : null,
      variations,
      first: stampsIn(rest.join('::'))[0] ?? null,
      last: stampsIn(f.slice(3).join('|')).at(-1) ?? null,
    });
  }
  return rows.length ? rows : null;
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
  const loads: ExperienceLoad[] = groups.flatMap((group, index) => pagesOf(group).map((page, pi, pages) => {
    // DY's script reports each impression twice (a /var beacon and a /batch item): count each way
    // apart, and keep the larger count.
    const served = new Map<string, ScriptServed & { counts: { var: number; batch: number } }>();
    for (const e of page.entries) {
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
      .filter((c) => c.kind === 'choose' && pageIndexAt(pages, c.t) === pi)
      .map((call) => ({
        call,
        served: (call.answer?.choices ?? []).map((choice) => ({ call, choice })),
        missing: call.answer ? null : call.answerCut ? 'Its answer was cut short in this log, so its campaigns can\u2019t be read. Builds from 0.3.0 keep whole answers.' : 'Its answer isn\u2019t in the log.',
      }));
    const own = new Set(page.entries);
    const ctx = pageViews(group).filter((v) => own.has(v.e) && v.ctx).at(-1)?.ctx ?? null;
    const loadT = group.page?.t ?? group.entries[0]?.t ?? 0;
    return {
      index,
      url: pi === 0 ? group.page?.url ?? page.url : page.url,
      t: pi === 0 ? loadT : page.t,
      full: isKnownLoad(group),
      type: ctx?.type ?? null,
      script: [...served.values()].map(({ counts: _counts, ...x }) => x).sort((a, b) => a.t - b.t),
      choose,
      load: loadT,
      moved: page.moved,
    };
  }));

  // DY's experiment selections, as last seen: local storage from the watcher's notes, and any cookie.
  const stored = new Map<string, StoredValue>();
  let storedWatched = false;
  // Every campaign and variation the script reported in the visit, to match the stored entries with.
  const reported = new Set(loads.flatMap((l) => l.script.flatMap((x) => x.variations.map((v) => `${x.campaign}|${v}`))));
  const read = (name: string, where: StoredValue['where'], value: string, t: number): StoredValue => {
    const exps = parseExps(value);
    const matched = exps ? exps.filter((x) => x.variations.some((v) => reported.has(`${x.campaign}|${v}`))).length : 0;
    return { name, where, value, decoded: decodeStored(value), exps, matched, t };
  };
  for (const e of [...log].sort((a, b) => a.t - b.t)) {
    if (e.k === 'note' && (e.kind === 'load' || e.kind === 'storage')) {
      const storage = dataOf(dataOf(e.data).storage);
      if (storage.exps === undefined) continue;
      storedWatched = true;
      for (const [name, value] of Object.entries(dataOf(storage.exps))) {
        if (typeof value === 'string') stored.set(`local:${name}`, read(name, 'local storage', value, e.t));
      }
    } else if (e.k === 'cookies') {
      for (const c of e.cookies) if (EXPS.test(c.name)) stored.set(`cookie:${c.name}`, read(c.name, 'cookie', c.value, e.t));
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
