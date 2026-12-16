// Small wording helpers shared by the panel and the checks. Pure, so they're tested in Node.

/** The last part of a URL's path, such as api_dynamic.js. */
export function fileOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.split('/').filter(Boolean).pop() ?? u.hostname;
  } catch {
    return url;
  }
}

/** A URL's host, or the text itself when it isn't a URL. */
export function hostText(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/**
 * Who made a change, from a stack URL such as https://cdn.example.com/app.js:12:5.
 * The page's own inline scripts show up as the page URL.
 */
export function callerLabel(stackUrl: string, pageUrl: string): string {
  const m = /^(.*?):(\d+):\d+$/.exec(stackUrl);
  const url = m ? m[1] : stackUrl;
  const line = m ? m[2] : null;
  const strip = (u: string) => u.split('#')[0];
  if (strip(url) === strip(pageUrl)) return `by an inline script${line ? ` (line ${line})` : ''}`;
  const file = fileOf(url);
  const host = hostText(url);
  const pageHost = hostText(pageUrl);
  return `by ${file}${host !== pageHost ? ` from ${host}` : ''}${line ? ` (line ${line})` : ''}`;
}

/** A cookie's remaining life in words: 30 min, 5 h, 365 days. */
export function lifeLabel(ms: number): string {
  if (ms <= 0) return 'expired';
  const min = ms / 60000;
  if (min < 90) return `${Math.max(1, Math.round(min))} min`;
  const hours = min / 60;
  if (hours < 48) return `${Math.round(hours)} h`;
  return `${Math.round(hours / 24)} days`;
}

/** Time since the page load started: +85 ms, +1.24 s. */
export function formatOffset(ms: number): string {
  const sign = ms < 0 ? '−' : '+';
  const abs = Math.abs(ms);
  return abs < 1000 ? `${sign}${Math.round(abs)} ms` : `${sign}${(abs / 1000).toFixed(2)} s`;
}

/** A gap between two moments: 43 ms, 1.2 s. */
export function formatGap(ms: number): string {
  const abs = Math.abs(ms);
  return abs < 1000 ? `${Math.round(abs)} ms` : `${(abs / 1000).toFixed(1)} s`;
}

/** Time since the page load started, to the millisecond: +36 ms, +1,260 ms. */
export function formatMs(ms: number): string {
  const sign = ms < 0 ? '−' : '+';
  return `${sign}${Math.round(Math.abs(ms)).toLocaleString('en-GB')} ms`;
}

/** A size in bytes, as 38 KB or 512 B. */
export function sizeLabel(bytes: number): string {
  return bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;
}

/** An ID with all but its last four characters hidden, for screen sharing. */
export function maskId(value: string): string {
  return value.length <= 4 ? '••••' : `${'•'.repeat(Math.min(value.length - 4, 12))}${value.slice(-4)}`;
}

/** A value as it was sent: a string in quotes ("10828800"), a number or anything else bare (75). */
export function asSent(v: unknown): string {
  return typeof v === 'string' ? `"${v}"` : String(v);
}

/**
 * A path cut in the middle to at most `max` characters, keeping its start and its last part
 * (0.7.40): "/de/damen/bekleidung/…/jacke-1234.html" rather than "/de/damen/bekleidung/jac…".
 * The last segment is kept whole when it fits in two thirds of the room; a query keeps its start.
 */
export function midCut(text: string, max: number): string {
  if (max < 5 || text.length <= max) return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`;
  const slash = text.lastIndexOf('/', text.length - 2);
  const lastPart = slash > 0 ? text.slice(slash) : '';
  const tail = lastPart && lastPart.length <= Math.floor((max * 2) / 3) ? lastPart : text.slice(text.length - Math.floor((max - 1) / 2));
  const head = text.slice(0, max - 1 - tail.length);
  return `${head}…${tail}`;
}
