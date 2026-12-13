// The Experiences page: the campaigns and variations served on each page load, from DY's script
// (its impression beacons) and from Choose (its answers), the visitor's global control group
// bucket, and what DY stores of its experiment selections (dyexps). Reports what was served; the
// checks on it live on the API calls page.

import { isNoDecision, type Choice } from '../shared/api.ts';
import { campaignsOf, isControl, type PageCampaign } from '../shared/campaigns.ts';
import { groupByPage, pageIndexAt, pagesOf, type DyRequestEntry, type LogEntry } from '../shared/log.ts';
import { apiReport, campaignKind, type ApiCall, type ApiReport, type Bucket } from './api.ts';
import { isKnownLoad } from './setup.ts';
import { ctxData, pageViews, type Ctx } from './signals.ts';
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
  /** Which page of its load this is (0 for the page the load opened). */
  part: number;
  /** The campaigns DY's script ran here, by name (DYO), as last noted. Null when not noted. */
  named: PageCampaign[] | null;
  /** Each recommendation the script reported: the context it used, and whether it fell back. */
  recsUsed: RecsUsed[];
  /** The page's context as DY was last told it. */
  ctx: Ctx | null;
}

export interface RecsUsed {
  campaign: string;
  ctx: Ctx | null;
  fallback: boolean;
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
  /** Every page of the visit, newest first, the latest one first even when nothing ran there. */
  pages: ExperienceLoad[];
  /** One entry per campaign seen in the visit, by name where DY's script gave one. */
  campaigns: CampaignView[];
  /** Whether any page noted DY's campaign names (builds from 0.7.0, watching live). */
  named: boolean;
  visit: VisitSummary;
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
    const namedNote = page.entries.filter((e) => e.k === 'note' && e.kind === 'campaigns').sort((a, b) => a.t - b.t).at(-1);
    const named = namedNote?.k === 'note' ? campaignsOf(namedNote.data)?.campaigns ?? null : null;
    const recsUsed = page.entries.flatMap((e) => (e.k === 'dy' ? recsIn(e) : []));
    return {
      part: pi,
      named,
      recsUsed,
      ctx,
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
  const campaigns = campaignViews(loads, api);
  return {
    loads: loads.filter((l, i) => i === latest || l.script.length || l.choose.length).reverse(),
    pages: [...loads].reverse(),
    campaigns,
    named: loads.some((l) => l.named !== null),
    visit: visitSummary(campaigns, api),
    bucket: api.bucket,
    stored: [...stored.values()],
    storedWatched,
  };
}

// ---- One entry per campaign ------------------------------------------------------------------

/** Where a campaign stood on one page. */
export type CampaignStatus =
  /** DY put it on the page, or reported its impression, or Choose returned content for it. */
  | 'shown'
  /** It ran, but the element DY places it at isn't on the page. */
  | 'missing'
  /** It ran and isn't on the page yet: it may wait for a trigger (exit intent, scroll, a delay). */
  | 'waiting'
  /** The visitor's variation is the control: the original page. */
  | 'control'
  /** Choose returned nothing for it (NO_DECISION). */
  | 'nothing';

export interface CampaignOnPage {
  page: ExperienceLoad;
  status: CampaignStatus;
  /** The variations served, by name when known, else by ID. */
  variations: string[];
  /** IDs to compare across pages. */
  variationKey: string;
  products: number;
  /** Impressions DY's script reported for it on this page. */
  impressions: number;
  /** Recommendations: the context it used, whether that differs from the page's, and fallback. */
  recsCtx: Ctx | null;
  ctxDiffers: boolean;
  fallback: boolean;
}

export interface CampaignView {
  key: string;
  source: 'script' | 'api' | 'server';
  recs: boolean;
  name: string;
  /** False when only IDs are known (no name from DY's script or Choose). */
  named: boolean;
  experience: string | null;
  /** The ID DY's admin opens the campaign by, when known. */
  campaignId: string | null;
  /** The experiment ID DY's impression beacons report. */
  experiment: string | null;
  selector: string | null;
  place: string | null;
  weight: number | null;
  /** The latest Choose decision's ID, for Show on page to find what it put there. */
  decision: string | null;
  /** Every page it ran on, newest first. */
  on: CampaignOnPage[];
}

export interface VisitSummary {
  campaigns: number;
  shown: number;
  missing: CampaignView[];
  waiting: CampaignView[];
  control: number;
  /** Campaigns that served another variation on a later page. */
  varied: CampaignView[];
  recs: { widgets: number; fallback: CampaignView[]; ctxDiffers: CampaignView[] };
  clicks: { total: number; reported: number };
}

/** Recommendations in a /batch: each strategy impression's context and fallback flag. */
function recsIn(e: DyRequestEntry): RecsUsed[] {
  if (!isBatch(e) || e.method === 'OPTIONS') return [];
  const body = dataOf(e.body?.value);
  if (!Array.isArray(body.data)) return [];
  return body.data.flatMap((item) => {
    const d = dataOf(item);
    if (d.expId === undefined || d.expId === null || !Array.isArray(d.rcomInfo)) return [];
    return d.rcomInfo.map((r) => {
      const info = dataOf(r);
      const c = dataOf(info.context);
      return {
        campaign: String(d.expId),
        ctx: typeof c.type === 'string' ? { type: c.type, data: Array.isArray(c.data) ? c.data.map(String) : [] } as Ctx : null,
        fallback: info.fallback === true,
      };
    });
  });
}

/**
 * The recommendation used other SKUs than the page's context of the same type. Another type is no
 * sign of trouble: a strategy based on the cart asks with CART on a product page.
 */
function ctxDiffer(used: Ctx | null, page: Ctx | null): boolean {
  if (!used || !page || used.type !== page.type) return false;
  const a = ctxData(used);
  const b = ctxData(page);
  return a.length > 0 && b.length > 0 && a.join('|') !== b.join('|');
}

function campaignViews(loads: ExperienceLoad[], api: ApiReport): CampaignView[] {
  const views = new Map<string, CampaignView>();
  const view = (key: string, make: () => Omit<CampaignView, 'key' | 'on'>): CampaignView => {
    let v = views.get(key);
    if (!v) {
      v = { key, on: [], ...make() };
      views.set(key, v);
    }
    return v;
  };
  for (const page of loads) {
    const byExperiment = new Map(page.script.map((s) => [s.campaign, s]));
    const used = new Set<string>();
    const recsOf = (experiment: string | null) => {
      const r = experiment ? page.recsUsed.filter((x) => x.campaign === experiment) : [];
      const ctx = r.find((x) => x.ctx)?.ctx ?? null;
      return { recsCtx: ctx, ctxDiffers: r.some((x) => ctxDiffer(x.ctx, page.ctx)), fallback: r.some((x) => x.fallback) };
    };
    // Campaigns DY's script named, matched with its beacons by experiment ID.
    for (const c of page.named ?? []) {
      const imp = c.experiment ? byExperiment.get(c.experiment) : undefined;
      if (c.experiment) used.add(c.experiment);
      const status: CampaignStatus = isControl(c) ? 'control' : c.rendered || imp ? 'shown' : c.selector && c.found === false ? 'missing' : 'waiting';
      const v = view(c.experiment ? `x:${c.experiment}` : `o:${c.id}`, () => ({
        source: 'script', recs: false, name: c.name, named: true, experience: c.experience, campaignId: c.id,
        experiment: c.experiment, selector: c.selector, place: c.place, weight: c.weight, decision: null,
      }));
      // A page with names fills in what an earlier page without them left out.
      if (!v.named) Object.assign(v, { name: c.name, named: true, experience: c.experience, campaignId: c.id, selector: c.selector, place: c.place, weight: c.weight });
      v.recs ||= !!imp?.recs || /recommend/i.test(c.type ?? '');
      v.on.push({
        page, status, variations: c.variations.length ? c.variations : imp?.variations ?? [],
        variationKey: (c.beaconVariations.length ? c.beaconVariations : c.variationIds).join(','),
        products: imp?.products ?? 0, impressions: imp?.times ?? 0, ...recsOf(c.experiment),
      });
    }
    // Impressions with no name: builds before 0.7.0, a saved HAR, or a campaign DYO didn't list.
    for (const s of page.script) {
      if (used.has(s.campaign)) continue;
      const v = view(`x:${s.campaign}`, () => ({
        source: 'script', recs: false, name: `Campaign ${s.campaign}`, named: false, experience: null, campaignId: null,
        experiment: s.campaign, selector: null, place: null, weight: null, decision: null,
      }));
      v.recs ||= s.recs;
      v.on.push({ page, status: 'shown', variations: s.variations, variationKey: s.variations.join(','), products: s.products, impressions: s.times, ...recsOf(s.campaign) });
    }
    // Campaigns Choose returned in the browser.
    for (const { served } of page.choose) {
      for (const { choice } of served) {
        const first = choice.variations[0];
        const v = view(`a:${choice.id ?? choice.name}`, () => ({
          source: 'api', recs: false, name: first?.campaignName ?? choice.name, named: true, experience: first?.experience ?? null,
          campaignId: choice.id, experiment: null, selector: null, place: null, weight: null, decision: null,
        }));
        v.recs ||= campaignKind(choice) === 'recs';
        if (choice.decisionId && !isNoDecision(choice)) v.decision = choice.decisionId;
        v.on.push({
          page, status: isNoDecision(choice) ? 'nothing' : 'shown',
          variations: choice.variations.map((x) => x.name ?? x.id ?? '').filter(Boolean),
          variationKey: choice.variations.map((x) => x.id ?? '').join(','),
          products: choice.variations.reduce((n, x) => n + (x.slotCount || x.slots.length), 0),
          impressions: 0, recsCtx: null, ctxDiffers: false, fallback: false,
        });
      }
    }
  }
  // Content a Choose on the site's server picked, found by its IDs on the page.
  for (const sc of api.server) {
    const page = [...loads].reverse().find((l) => l.t <= sc.t) ?? loads[0];
    if (!page) continue;
    const ids = sc.variations.join(',');
    const v = view(`s:${ids}`, () => ({
      source: 'server', recs: sc.slots.length > 0, name: `Chosen on the server · variation ${sc.variations.join(', ')}`, named: false,
      experience: null, campaignId: null, experiment: null, selector: null, place: null, weight: null, decision: null,
    }));
    if (v.on.some((o) => o.page === page)) continue;
    v.on.push({ page, status: 'shown', variations: sc.variations.map(String), variationKey: ids, products: sc.slots.length, impressions: 0, recsCtx: null, ctxDiffers: false, fallback: false });
  }
  for (const v of views.values()) v.on.sort((a, b) => b.page.t - a.page.t);
  // Newest first, by the page each campaign last ran on, then by name.
  return [...views.values()].sort((a, b) => (b.on[0]?.page.t ?? 0) - (a.on[0]?.page.t ?? 0) || a.name.localeCompare(b.name));
}

function visitSummary(campaigns: CampaignView[], api: ApiReport): VisitSummary {
  const latest = (c: CampaignView) => c.on[0]?.status;
  const recs = campaigns.filter((c) => c.recs);
  return {
    campaigns: campaigns.length,
    shown: campaigns.filter((c) => latest(c) === 'shown').length,
    missing: campaigns.filter((c) => latest(c) === 'missing'),
    waiting: campaigns.filter((c) => latest(c) === 'waiting'),
    control: campaigns.filter((c) => latest(c) === 'control').length,
    varied: campaigns.filter((c) => new Set(c.on.filter((o) => o.variationKey && o.status !== 'nothing').map((o) => o.variationKey)).size > 1),
    recs: {
      widgets: recs.length,
      fallback: recs.filter((c) => c.on.some((o) => o.fallback)),
      ctxDiffers: recs.filter((c) => c.on.some((o) => o.ctxDiffers)),
    },
    clicks: { total: api.clicks.length, reported: api.clicks.filter((c) => c.reported).length },
  };
}
