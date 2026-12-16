// DY's Experience API as the browser sees it: Choose (/v2/serve/user/choose) and Engagement
// (/v2/collect/user/engagement), read the way dy.dev's API reference describes them. Pure, so the
// background (which trims each answer as it arrives) and the checks share it, and tests run in Node.

import { MAX_TEXT } from './decode.ts';
import { classifyDyUrl, type RequestKind } from './dy.ts';
import { hash53 } from './hash.ts';

/** The watcher keeps API answers whole up to this, so the background can read every slot. */
export const MAX_API_RESPONSE = 1024 * 1024;

/** A sorting or recommendation answer can list hundreds of products: these many are kept. */
export const MAX_SLOTS = 200;

export const API_KINDS: ReadonlySet<RequestKind> = new Set<RequestKind>(['choose', 'engagement-api', 'api-other', 'collect-api']);

export function isApiUrl(url: string): boolean {
  const kind = classifyDyUrl(url)?.kind;
  return !!kind && API_KINDS.has(kind);
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function text(v: unknown): string | null {
  return typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'bigint' ? String(v) : null;
}

function texts(v: unknown): string[] {
  return Array.isArray(v) ? v.map(text).filter((x): x is string => x !== null) : [];
}

// ---- Requests --------------------------------------------------------------------------------

/** How a call identified the visitor: user.dyid, user.dyid_server and session.dy. */
export interface ApiIds {
  dyid: string | null;
  dyidServer: string | null;
  session: string | null;
  /** user.active_consent_accepted, when sent (as true/false, or the text "true"/"false"). */
  consent: boolean | null;
}

export function apiIds(body: unknown): ApiIds {
  const v = obj(body);
  const user = obj(v?.user);
  const session = obj(v?.session);
  const consent = user?.active_consent_accepted;
  return {
    dyid: text(user?.dyid) || null,
    dyidServer: text(user?.dyid_server) || null,
    session: text(session?.dy) || null,
    // Text "true"/"false" reads as its value: Oscar checked a site sending it works (declined N1, 15 Dec).
    consent: typeof consent === 'boolean' ? consent : consent === 'true' ? true : consent === 'false' ? false : null,
  };
}

/** What a Choose call asked for. */
export interface ChooseRequest {
  names: string[];
  groups: string[];
  /** context.page.type, such as PRODUCT. */
  pageType: string | null;
  pageData: string[];
  /** context.listedItems: the products a sorting campaign may reorder. */
  listed: number;
  /** options.isImplicitPageview: the call also counts as a page view. DY's default is false. */
  implicitPageview: boolean | null;
  /** options.returnAnalyticsMetadata: the answer names each campaign, experience and variation. */
  analyticsMetadata: boolean | null;
}

export function chooseRequest(body: unknown): ChooseRequest {
  const v = obj(body);
  const selector = obj(v?.selector);
  const context = obj(v?.context);
  const page = obj(context?.page);
  const options = obj(v?.options);
  const flag = (x: unknown): boolean | null => (typeof x === 'boolean' ? x : null);
  return {
    names: texts(selector?.names),
    groups: texts(selector?.groups),
    pageType: text(page?.type),
    pageData: texts(page?.data),
    listed: Array.isArray(context?.listedItems) ? context.listedItems.length : 0,
    implicitPageview: flag(options?.isImplicitPageview),
    analyticsMetadata: flag(options?.returnAnalyticsMetadata),
  };
}

/** One engagement an Engagement call reports. */
export interface EngagementItem {
  /** CLICK, IMP, SLOT_CLICK, SLOT_IMP or PN_CLICK. */
  type: string;
  decisionId: string | null;
  slotId: string | null;
  variations: string[];
}

export function engagementItems(body: unknown): EngagementItem[] {
  const list = obj(body)?.engagements;
  if (!Array.isArray(list)) return [];
  return list.map((x) => {
    const g = obj(x) ?? {};
    const slotIds = texts(g.slotIds);
    return {
      type: text(g.type) ?? '?',
      decisionId: text(g.decisionId),
      slotId: text(g.slotId) ?? slotIds[0] ?? null,
      variations: texts(g.variations),
    };
  });
}

// ---- Choose answers ----------------------------------------------------------------------------

export interface Slot {
  sku: string;
  /** A fingerprint of the slot ID (hash53): DY's slot IDs run to hundreds of characters. */
  slot: string;
}

export interface Variation {
  id: string | null;
  /** From analyticsMetadata, when the call asked for it. */
  name: string | null;
  /** payload.type, such as CUSTOM_JSON, RECS or SORT. */
  payload: string | null;
  slots: Slot[];
  /** How many slots the answer had, when more than were kept. */
  slotCount: number;
  experience: string | null;
  campaignName: string | null;
}

export interface Choice {
  /** The campaign's ID. */
  id: string | null;
  /** The selector name the call asked for. */
  name: string;
  /** DECISION, RECS_DECISION, SORTING_DECISION, NO_DECISION and others. */
  type: string;
  decisionId: string | null;
  groups: string[];
  variations: Variation[];
}

export interface ReturnedCookie {
  name: string;
  value: string;
  /** Seconds. */
  maxAge: number | null;
}

export interface ChooseAnswer {
  choices: Choice[];
  cookies: ReturnedCookie[];
  warnings: string[];
}

function variationOf(v: unknown): Variation {
  const x = obj(v) ?? {};
  const payload = obj(x.payload);
  const data = obj(payload?.data);
  const meta = obj(x.analyticsMetadata);
  const rawSlots = Array.isArray(data?.slots) ? data.slots : [];
  const slots: Slot[] = [];
  for (const s of rawSlots.slice(0, MAX_SLOTS)) {
    const o = obj(s);
    const slotId = text(o?.slotId);
    slots.push({ sku: (text(o?.sku) ?? '').slice(0, 80), slot: slotId ? hash53(slotId) : '' });
  }
  return {
    id: text(x.id),
    name: text(meta?.variationName) ?? text(x.name),
    payload: text(payload?.type),
    slots,
    slotCount: rawSlots.length,
    experience: text(meta?.experienceName),
    campaignName: text(meta?.campaignName),
  };
}

/** The parts of a Choose answer the checks read. Null when the value isn't a Choose answer. */
export function chooseAnswer(value: unknown): ChooseAnswer | null {
  const v = obj(value);
  if (!v || (!Array.isArray(v.choices) && !Array.isArray(v.cookies))) return null;
  const choices: Choice[] = (Array.isArray(v.choices) ? v.choices : []).map((c) => {
    const x = obj(c) ?? {};
    return {
      id: text(x.id),
      name: text(x.name) ?? '',
      type: text(x.type) ?? '?',
      decisionId: text(x.decisionId),
      groups: texts(x.groups),
      variations: (Array.isArray(x.variations) ? x.variations : []).map(variationOf),
    };
  });
  const cookies: ReturnedCookie[] = (Array.isArray(v.cookies) ? v.cookies : []).flatMap((c) => {
    const x = obj(c);
    const name = text(x?.name);
    if (!x || !name) return [];
    const maxAge = Number(x.maxAge);
    return [{ name, value: text(x.value) ?? '', maxAge: Number.isFinite(maxAge) ? maxAge : null }];
  });
  const warnings = (Array.isArray(v.warnings) ? v.warnings : []).map((w) => {
    const x = obj(w);
    return [text(x?.code), text(x?.message)].filter(Boolean).join(': ') || String(w);
  });
  return { choices, cookies, warnings };
}

/** A NO_DECISION choice: no targeting rule matched and the campaign has no default. */
export function isNoDecision(c: Choice): boolean {
  return c.type === 'NO_DECISION';
}

// ---- Trimming an answer as it arrives -----------------------------------------------------------

/**
 * A fetch-response or xhr-response note from an API host, trimmed for the log: the answer read
 * into `api` (Choose only), the text cut to MAX_TEXT for showing, and its full size in `bytes`.
 */
export function compactApiNote(data: unknown): unknown {
  const d = obj(data);
  if (!d || typeof d.body !== 'string' || typeof d.url !== 'string' || !isApiUrl(d.url)) return data;
  const body = d.body;
  const cut = d.cut === true || body.endsWith('… (cut)');
  let api: ChooseAnswer | null = null;
  if (!cut && classifyDyUrl(d.url)?.kind === 'choose') {
    try {
      api = chooseAnswer(JSON.parse(body));
    } catch {
      api = null;
    }
  }
  const out: Record<string, unknown> = { ...d, bytes: typeof d.bytes === 'number' ? d.bytes : body.length };
  if (body.length > MAX_TEXT) {
    out.body = body.slice(0, MAX_TEXT);
    out.cut = true;
  }
  if (api) out.api = api;
  return out;
}

// ---- The global control group ------------------------------------------------------------------

/** DY's own example puts 5% of visitors in the global control group: buckets 0 to 4. */
export const CONTROL_BUCKETS = 5;

/**
 * The visitor's bucket from 0 to 99, as DY's Impact Report evaluator works it out from the DYID:
 * the high 32 bits of the 64-bit ID, shifted right by 20, then modulo 100.
 */
export function controlBucket(dyid: string): number | null {
  const s = dyid.trim();
  if (!/^-?\d{1,20}$/.test(s)) return null;
  try {
    const u = BigInt.asUintN(64, BigInt(s));
    return Number(u >> 52n) % 100;
  } catch {
    return null;
  }
}
