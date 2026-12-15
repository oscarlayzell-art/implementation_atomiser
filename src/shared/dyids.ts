// DY's decision and slot IDs, recognised by their shape wherever they turn up: in the page's HTML,
// in its scripts, or in the site's own answers. A Choose answer's decisionId is base64 of one
// complete MessagePack array; a slotId is another such array, then '*', then its decision's ID.
// When a page holds IDs like these that no Choose in the browser returned, a Choose on the
// customer's server picked that content. A decision must also name its variation IDs where DY's
// IDs keep them today (index 5), because other long base64 text (a file name, a token) sometimes
// unpacks as an array too, but never with those. If DY moves them, this reader needs the new place.

import { hash53 } from './hash.ts';

export interface DyId {
  kind: 'decision' | 'slot';
  /** A fingerprint of the whole ID (hash53, as slot IDs from Choose answers are kept). */
  hash: string;
  /** A fingerprint of its decision: the ID itself for a decision, the part after '*' for a slot. */
  decision: string;
  /** The variation IDs the decision names (always at least one: an ID without any isn't read as DY's). */
  variations: number[];
  /** A slot's SKU, when it is where DY keeps it today. */
  sku: string | null;
}

type Packed = null | boolean | number | string | Packed[] | { [key: string]: Packed } | Uint8Array;

const MAX_DEPTH = 8;
const utf8 = new TextDecoder();

/** One MessagePack value at b[i], and where the next one starts; null when it isn't one. */
function unpack(b: Uint8Array, i: number, depth: number): [Packed, number] | null {
  if (i >= b.length || depth > MAX_DEPTH) return null;
  const c = b[i];
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const need = (n: number) => i + n <= b.length;
  const many = (count: number, start: number, pairs: boolean): [Packed, number] | null => {
    // Every value takes at least one byte, so a count beyond what is left can't be real.
    if (count * (pairs ? 2 : 1) > b.length - start) return null;
    let at = start;
    if (pairs) {
      const out: Record<string, Packed> = {};
      for (let k = 0; k < count; k++) {
        const key = unpack(b, at, depth + 1);
        if (!key) return null;
        const value = unpack(b, key[1], depth + 1);
        if (!value) return null;
        out[String(key[0])] = value[0];
        at = value[1];
      }
      return [out, at];
    }
    const out: Packed[] = [];
    for (let k = 0; k < count; k++) {
      const v = unpack(b, at, depth + 1);
      if (!v) return null;
      out.push(v[0]);
      at = v[1];
    }
    return [out, at];
  };
  const bytes = (start: number, n: number): [Uint8Array, number] | null => (start + n <= b.length ? [b.subarray(start, start + n), start + n] : null);
  const text = (start: number, n: number): [string, number] | null => {
    const got = bytes(start, n);
    return got ? [utf8.decode(got[0]), got[1]] : null;
  };
  const big = (v: bigint): number | string => (v <= BigInt(Number.MAX_SAFE_INTEGER) && v >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(v) : v.toString());

  if (c <= 0x7f) return [c, i + 1];
  if (c >= 0xe0) return [c - 0x100, i + 1];
  if (c <= 0x8f) return many(c & 0x0f, i + 1, true);
  if (c <= 0x9f) return many(c & 0x0f, i + 1, false);
  if (c <= 0xbf) return text(i + 1, c & 0x1f);
  switch (c) {
    case 0xc0: return [null, i + 1];
    case 0xc2: return [false, i + 1];
    case 0xc3: return [true, i + 1];
    case 0xc4: return need(2) ? bytes(i + 2, b[i + 1]) : null;
    case 0xc5: return need(3) ? bytes(i + 3, view.getUint16(i + 1)) : null;
    case 0xc6: return need(5) ? bytes(i + 5, view.getUint32(i + 1)) : null;
    case 0xc7: return need(3) ? bytes(i + 3, b[i + 1]) : null;
    case 0xc8: return need(4) ? bytes(i + 4, view.getUint16(i + 1)) : null;
    case 0xc9: return need(6) ? bytes(i + 6, view.getUint32(i + 1)) : null;
    case 0xca: return need(5) ? [view.getFloat32(i + 1), i + 5] : null;
    case 0xcb: return need(9) ? [view.getFloat64(i + 1), i + 9] : null;
    case 0xcc: return need(2) ? [b[i + 1], i + 2] : null;
    case 0xcd: return need(3) ? [view.getUint16(i + 1), i + 3] : null;
    case 0xce: return need(5) ? [view.getUint32(i + 1), i + 5] : null;
    case 0xcf: return need(9) ? [big(view.getBigUint64(i + 1)), i + 9] : null;
    case 0xd0: return need(2) ? [view.getInt8(i + 1), i + 2] : null;
    case 0xd1: return need(3) ? [view.getInt16(i + 1), i + 3] : null;
    case 0xd2: return need(5) ? [view.getInt32(i + 1), i + 5] : null;
    case 0xd3: return need(9) ? [big(view.getBigInt64(i + 1)), i + 9] : null;
    case 0xd4: return need(3) ? bytes(i + 2, 1) : null;
    case 0xd5: return need(4) ? bytes(i + 2, 2) : null;
    case 0xd6: return need(6) ? bytes(i + 2, 4) : null;
    case 0xd7: return need(10) ? bytes(i + 2, 8) : null;
    case 0xd8: return need(18) ? bytes(i + 2, 16) : null;
    case 0xd9: return need(2) ? text(i + 2, b[i + 1]) : null;
    case 0xda: return need(3) ? text(i + 3, view.getUint16(i + 1)) : null;
    case 0xdb: return need(5) ? text(i + 5, view.getUint32(i + 1)) : null;
    case 0xdc: return need(3) ? many(view.getUint16(i + 1), i + 3, false) : null;
    case 0xdd: return need(5) ? many(view.getUint32(i + 1), i + 5, false) : null;
    case 0xde: return need(3) ? many(view.getUint16(i + 1), i + 3, true) : null;
    case 0xdf: return need(5) ? many(view.getUint32(i + 1), i + 5, true) : null;
    default: return null; // 0xc1 is never used
  }
}

const B64 = /^[A-Za-z0-9+/_-]+={0,2}$/;
/** The first base64 character of an array: fixarray (0x90-0x9f) or array16/array32 (0xdc, 0xdd). */
const ARRAY_START = /^[klmn3]/;

/** The bytes of a base64 text, either alphabet, with or without padding; null when it isn't base64. */
function fromBase64(s: string): Uint8Array | null {
  const t = s.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  if (t.length % 4 === 1) return null;
  try {
    const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** One complete MessagePack array of at least `min` values, or null. */
function packedArray(part: string, min: number): Packed[] | null {
  if (part.length < 24 || !ARRAY_START.test(part) || !B64.test(part)) return null;
  const b = fromBase64(part);
  if (!b) return null;
  const got = unpack(b, 0, 0);
  if (!got || got[1] !== b.length || !Array.isArray(got[0]) || got[0].length < min) return null;
  return got[0];
}

/** The same ID however it was written: the standard alphabet, without padding. */
export function normId(id: string): string {
  return id.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
}

/** A fingerprint of a decision ID, the same whichever base64 alphabet or padding it came in. */
export function decisionHash(id: string): string {
  return hash53(normId(id));
}

/** DY's variation IDs are large database IDs; a small number there means the text only looked like an ID. */
const MIN_VARIATION = 1000;

/**
 * The variation IDs a decision names (index 5 of its array, where DY keeps them today), or null
 * when that place holds anything else. Every decision that picked content names at least one, and
 * a run of base64 that only happens to unpack as an array (a file name, a token) almost never does.
 */
function variationsOf(a: Packed[]): number[] | null {
  const v = a[5];
  if (!Array.isArray(v) || !v.length || v.length > 50) return null;
  const out: number[] = [];
  for (const x of v) {
    const n = typeof x === 'number' ? x : typeof x === 'string' && /^\d{4,15}$/.test(x) ? Number(x) : NaN;
    if (!Number.isSafeInteger(n) || n < MIN_VARIATION) return null;
    out.push(n);
  }
  return out;
}

/** A decision ID's variation IDs, or null when the text isn't a decision ID that picked content. */
function decisionOf(part: string): number[] | null {
  const a = packedArray(part, 6);
  return a ? variationsOf(a) : null;
}

/** A DY decision or slot ID, read from its shape; null for anything else. */
export function readDyId(token: string): DyId | null {
  if (token.length < 24 || token.length > 4096) return null;
  const parts = token.split('*');
  if (parts.length === 1) {
    const variations = decisionOf(parts[0]);
    return variations ? { kind: 'decision', hash: hash53(token), decision: decisionHash(token), variations, sku: null } : null;
  }
  if (parts.length !== 2) return null;
  // A slot: its own array (the SKU at index 5), then the decision that picked it.
  const slot = packedArray(parts[0], 6);
  const variations = slot && decisionOf(parts[1]);
  if (!slot || !variations) return null;
  const sku = slot[5];
  return {
    kind: 'slot',
    hash: hash53(token),
    decision: decisionHash(parts[1]),
    variations,
    sku: typeof sku === 'string' && sku ? sku.slice(0, 64) : typeof sku === 'number' ? String(sku) : null,
  };
}

/** Runs of base64 long enough to be a DY ID, with a slot's '*' and second half. */
const CANDIDATE = /[A-Za-z0-9+/_-]{40,}={0,2}(?:\*[A-Za-z0-9+/_-]{40,}={0,2})?/g;
/** Characters that can join an ID to the word before it in a path or a name: try after each. */
const JOINERS = /[/_-]/g;

/** A token found in text, or the same token once a path or name before it is dropped. */
function readToken(token: string): { id: string; found: DyId } | null {
  const whole = readDyId(token);
  if (whole) return { id: token, found: whole };
  JOINERS.lastIndex = 0;
  for (let m = JOINERS.exec(token); m && m.index < 80; m = JOINERS.exec(token)) {
    const rest = token.slice(m.index + 1);
    const found = readDyId(rest);
    if (found) return { id: rest, found };
  }
  return null;
}

/**
 * Every DY decision or slot ID in a text (HTML, JSON, a script, an attribute's value), once each,
 * up to `max`. JSON's escaped slashes and a URL's encoded characters are read as what they stand for.
 */
export function findDyIds(text: string, max = 200): DyId[] {
  return findDyIdTokens(text, max).map((x) => x.found);
}

/** As findDyIds, with each ID's own text: only for the one slot a click landed on, never kept for the page. */
export function findDyIdTokens(text: string, max = 200): Array<{ id: string; found: DyId }> {
  if (text.length < 40) return [];
  let t = text.includes('\\/') ? text.replace(/\\\//g, '/') : text;
  if (/%2[ABFabf]|%3[Dd]/.test(t)) t = t.replace(/%2B/gi, '+').replace(/%2F/gi, '/').replace(/%3D/gi, '=').replace(/%2A/gi, '*');
  const out: Array<{ id: string; found: DyId }> = [];
  const seen = new Set<string>();
  CANDIDATE.lastIndex = 0;
  for (let m = CANDIDATE.exec(t); m; m = CANDIDATE.exec(t)) {
    const got = readToken(m[0]);
    if (!got || seen.has(got.found.hash)) continue;
    seen.add(got.found.hash);
    out.push(got);
    if (out.length >= max) break;
  }
  return out;
}

/** Whether a text could hold a DY ID at all: a cheap test before the full search. */
export function mayHoldDyId(text: string): boolean {
  return text.length >= 40 && /[A-Za-z0-9+/_-]{40}/.test(text);
}
