// Best-effort decoding of what a request carried. DY documents what each call is for, not how
// its data is encoded, so the spike keeps the raw text beside whatever it could parse.

/** Bodies are cut here so a long journey still fits Chrome's 10 MB session storage. */
export const MAX_TEXT = 16 * 1024;

export type Params = Record<string, unknown>;

export interface DecodedBody {
  format: 'json' | 'form' | 'text' | 'empty';
  /** Parsed value: an object for json and form, the text itself for text. */
  value: unknown;
  /** The text as sent, cut at MAX_TEXT. */
  text: string;
  bytes: number;
  truncated: boolean;
}

/** Parse a value that may itself be JSON, as DY sometimes packs JSON into one parameter. */
export function maybeJson(value: string): unknown {
  const v = value.trim();
  if ((v.startsWith('{') && v.endsWith('}')) || (v.startsWith('[') && v.endsWith(']'))) {
    try {
      return JSON.parse(v);
    } catch {
      return value;
    }
  }
  return value;
}

function addParam(out: Params, key: string, value: unknown): void {
  if (key in out) {
    const prev = out[key];
    out[key] = Array.isArray(prev) ? [...prev, value] : [prev, value];
  } else {
    out[key] = value;
  }
}

export function searchParamsToObject(sp: URLSearchParams): Params {
  const out: Params = {};
  sp.forEach((value, key) => addParam(out, key, maybeJson(value)));
  return out;
}

export function queryParams(rawUrl: string): Params {
  try {
    return searchParamsToObject(new URL(rawUrl).searchParams);
  } catch {
    return {};
  }
}

/** Form data as webRequest gives it: each key maps to a list of values. */
export function formDataToObject(formData: Record<string, string[]>): Params {
  const out: Params = {};
  for (const [key, values] of Object.entries(formData)) {
    for (const value of values) addParam(out, key, maybeJson(value));
  }
  return out;
}

function looksLikeForm(text: string): boolean {
  return /^[^\s=&]+=[^\s]*(&[^\s=&]+=[^\s]*)*$/.test(text);
}

export function decodeText(text: string, bytes = text.length): DecodedBody {
  const truncated = text.length > MAX_TEXT;
  const kept = truncated ? text.slice(0, MAX_TEXT) : text;
  const t = text.trim();
  if (!t) return { format: 'empty', value: null, text: '', bytes, truncated: false };
  if (!truncated && (t.startsWith('{') || t.startsWith('['))) {
    try {
      return { format: 'json', value: JSON.parse(t), text: kept, bytes, truncated };
    } catch {
      // fall through to the other formats
    }
  }
  if (!truncated && looksLikeForm(t)) {
    return { format: 'form', value: searchParamsToObject(new URLSearchParams(t)), text: kept, bytes, truncated };
  }
  return { format: 'text', value: kept, text: kept, bytes, truncated };
}

export function decodeBytes(chunks: ArrayBuffer[]): DecodedBody {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    joined.set(new Uint8Array(c), offset);
    offset += c.byteLength;
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(joined);
  return decodeText(text, total);
}

/** Shape of chrome.webRequest's requestBody, kept local so tests need no Chrome types. */
export interface WebRequestBody {
  error?: string;
  formData?: Record<string, string[]>;
  raw?: Array<{ bytes?: ArrayBuffer; file?: string }>;
}

/** A request body's whole text, uncut (for a fingerprint), or null when it has none to read. */
export function requestBodyText(body: WebRequestBody | undefined | null): string | null {
  if (!body?.raw?.length) return null;
  const chunks = body.raw.flatMap((r) => (r.bytes ? [new Uint8Array(r.bytes)] : []));
  if (!chunks.length) return null;
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    joined.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(joined);
}

export function decodeRequestBody(body: WebRequestBody | undefined | null): DecodedBody | null {
  if (!body) return null;
  if (body.formData) {
    const value = formDataToObject(body.formData);
    const text = new URLSearchParams(
      Object.entries(body.formData).flatMap(([k, vs]) => vs.map((v) => [k, v] as [string, string])),
    ).toString();
    return { format: 'form', value, text: text.slice(0, MAX_TEXT), bytes: text.length, truncated: text.length > MAX_TEXT };
  }
  if (body.raw && body.raw.length) {
    const chunks = body.raw.flatMap((r) => (r.bytes ? [r.bytes] : []));
    if (chunks.length) return decodeBytes(chunks);
  }
  if (body.error) return { format: 'text', value: `(${body.error})`, text: '', bytes: 0, truncated: false };
  return null;
}

/** Parse one Set-Cookie header value into its parts. */
export interface SetCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: string;
  maxAge?: number;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: string;
}

export function parseSetCookie(header: string): SetCookie | null {
  const parts = header.split(';');
  const first = parts.shift() ?? '';
  const eq = first.indexOf('=');
  if (eq <= 0) return null;
  const out: SetCookie = {
    name: first.slice(0, eq).trim(),
    value: first.slice(eq + 1).trim(),
    secure: false,
    httpOnly: false,
  };
  for (const part of parts) {
    const [rawKey, ...rest] = part.split('=');
    const key = rawKey.trim().toLowerCase();
    const val = rest.join('=').trim();
    if (key === 'domain') out.domain = val;
    else if (key === 'path') out.path = val;
    else if (key === 'expires') out.expires = val;
    else if (key === 'max-age') out.maxAge = Number(val);
    else if (key === 'secure') out.secure = true;
    else if (key === 'httponly') out.httpOnly = true;
    else if (key === 'samesite') out.sameSite = val;
  }
  return out;
}

/** Days until a cookie expires, from Max-Age (which wins) or Expires. */
export function daysToExpiry(c: SetCookie, nowMs: number): number | null {
  if (c.maxAge !== undefined && !Number.isNaN(c.maxAge)) return c.maxAge / 86400;
  if (c.expires) {
    const t = Date.parse(c.expires);
    if (!Number.isNaN(t)) return (t - nowMs) / 86400000;
  }
  return null;
}
