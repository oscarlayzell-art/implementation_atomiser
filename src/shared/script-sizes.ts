// The size of each DY script the last time Chrome downloaded it, kept per script address in
// chrome.storage.local, so the Setup page can still give a size when the script came from the
// browser's cache and nothing was transferred.

/** chrome.storage.local: last downloaded size per script address. */
export const SCRIPT_SIZES_KEY = 'scriptSizes';
/** Addresses kept; the oldest go first. */
export const MAX_SCRIPT_SIZES = 200;

export interface KnownSize {
  bytes: number;
  /** When it was seen downloaded (ms since epoch). */
  at: number;
}
export type ScriptSizes = Record<string, KnownSize>;

/** The address a size is kept under: host and path, without the query or the scheme. */
export function scriptSizeKey(src: string): string {
  try {
    const u = new URL(src, 'https://x.invalid/');
    return u.hostname + u.pathname;
  } catch {
    return src.split(/[?#]/)[0];
  }
}

/** The sizes with these downloads added; null when nothing changed. */
export function withSizes(sizes: ScriptSizes, seen: Array<{ src: string; bytes: number | null }>, now: number): ScriptSizes | null {
  let next: ScriptSizes | null = null;
  for (const s of seen) {
    if (!s.bytes || s.bytes <= 0) continue;
    const k = scriptSizeKey(s.src);
    if (sizes[k]?.bytes === s.bytes) continue;
    next ??= { ...sizes };
    next[k] = { bytes: s.bytes, at: now };
  }
  if (!next) return null;
  const keys = Object.keys(next);
  if (keys.length > MAX_SCRIPT_SIZES) {
    keys.sort((a, b) => next![a].at - next![b].at);
    for (const k of keys.slice(0, keys.length - MAX_SCRIPT_SIZES)) delete next[k];
  }
  return next;
}
