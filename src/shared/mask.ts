// Masking for screen sharing on customer calls: the visitor's IDs, DY cookie values, customer IDs
// (CUID, hashed email) and order numbers are hidden wherever the panel shows them, and in copied notes. The
// exported log is never masked: it is the evidence. Pure, so it's tested in Node.

import { isDyName } from './dy.ts';
import type { LogEntry } from './log.ts';
import { maskId } from './text.ts';

/** Cookies whose values identify the visitor or the session. */
const ID_COOKIES = new Set(['_dyid', '_dyid_server', '_dyjsession']);

/** Keys whose values are IDs wherever they appear. Visitor IDs under other keys (uid, id, jsession)
 * are caught by their value, which the cookies and Choose calls give. */
const ID_KEYS = new Set(['dyid', 'dyid_server', '_dyid', '_dyid_server', '_dyjsession', 'dyjsession', 'cuid', 'hashedEmail', 'uniqueTransactionId', 'decisionId', 'slotId']);

/** Shorter values are too likely to appear by chance in other text. */
const MIN_SECRET = 6;

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function parsedProps(v: unknown): Record<string, unknown> | null {
  if (typeof v === 'string') {
    try {
      return obj(JSON.parse(v));
    } catch {
      return null;
    }
  }
  return obj(v);
}

/** The IDs in a log that masking must hide wherever they appear, longest first. */
export function secretsOf(log: LogEntry[]): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v === 'string' && v.length >= MIN_SECRET) out.add(v);
    else if (typeof v === 'number' && String(v).length >= MIN_SECRET) out.add(String(v));
  };
  const cookie = (c: unknown) => {
    const o = obj(c);
    if (o && typeof o.name === 'string' && ID_COOKIES.has(o.name)) add(o.value);
  };
  for (const e of log) {
    if (e.k === 'cookies' || e.k === 'site-set-cookie') e.cookies.forEach(cookie);
    else if (e.k === 'cookie-change') cookie(e.cookie);
    else if (e.k === 'dy') {
      e.setCookies?.forEach(cookie);
      const body = obj(e.body?.value);
      if (body) {
        const user = obj(body.user);
        add(user?.dyid);
        add(user?.dyid_server);
        add(obj(body.session)?.dy);
        // Customer IDs and order numbers in dpx events.
        const props = parsedProps(body.props ?? e.params.props);
        add(props?.cuid);
        add(props?.hashedEmail);
        add(props?.uniqueTransactionId);
      }
    } else if (e.k === 'note' && (e.kind === 'load' || e.kind === 'storage')) {
      const ids = obj(obj(obj(e.data)?.storage)?.ids);
      for (const v of Object.values(ids ?? {})) add(v);
    }
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** Text with every secret replaced by its masked form. */
export function maskText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (out.includes(s)) out = out.split(s).join(maskId(s));
  return out;
}

/** A cookie line such as "_dy_soct=…; expires=…" with its value masked, for DY's cookies. */
function maskCookieLine(raw: string): string {
  const m = /^\s*([^=;]+)=([^;]*)/.exec(raw);
  if (!m || !isDyName(m[1]) || !m[2]) return raw;
  return raw.replace(m[0], `${m[1]}=${maskId(m[2])}`);
}

/** A copy of a value, for showing, with IDs and DY cookie values masked. */
export function maskJson<T>(value: T, secrets: readonly string[]): T {
  const walk = (v: unknown, key: string | null, parent: Record<string, unknown> | null): unknown => {
    if (typeof v === 'string') {
      if (key && ID_KEYS.has(key)) return maskId(v);
      // { name: "_dy_soct", value: "…" }: a DY cookie, as Chrome or a Set-Cookie header gives it.
      if (key === 'value' && parent && typeof parent.name === 'string' && isDyName(parent.name)) return maskId(v);
      if (key === 'raw') return maskText(maskCookieLine(v), secrets);
      return maskText(v, secrets);
    }
    if (typeof v === 'number' && key && ID_KEYS.has(key)) return maskId(String(v));
    if (Array.isArray(v)) return v.map((x) => walk(x, null, null));
    const o = obj(v);
    if (!o) return v;
    const copy: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(o)) copy[k] = walk(x, k, o);
    return copy;
  };
  return walk(value, null, null) as T;
}

/** What a panel component needs to mask: on or off, and how. */
export interface Masker {
  on: boolean;
  /** An ID or cookie value on its own. */
  id: (value: string) => string;
  /** Free text that may hold IDs. */
  text: (value: string) => string;
  /** Any value, for showing as JSON. */
  json: <T>(value: T) => T;
}

export function masker(on: boolean, secrets: readonly string[]): Masker {
  if (!on) return { on, id: (v) => v, text: (v) => v, json: (v) => v };
  return { on, id: (v) => maskId(v), text: (v) => maskText(v, secrets), json: (v) => maskJson(v, secrets) };
}

export const NO_MASK: Masker = masker(false, []);
