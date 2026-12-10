// Which cookie writes are worth a row in the log. DY's script rewrites some cookies hundreds of
// times a page, which buried the events in the first real-site test.

import { IDENTITY_COOKIES } from './dy.ts';

export interface CookieWrite {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** The write removes the cookie: Max-Age of zero or less, or an Expires in the past. */
  deleted: boolean;
}

/** Read what a document.cookie assignment does. */
export function parseCookieWrite(raw: string, now = Date.now()): CookieWrite | null {
  const [first, ...attrs] = String(raw).split(';');
  const eq = first.indexOf('=');
  const name = (eq < 0 ? first : first.slice(0, eq)).trim();
  if (!name) return null;
  const value = eq < 0 ? '' : first.slice(eq + 1).trim();
  let domain = '';
  let path = '';
  let deleted = false;
  for (const part of attrs) {
    const [k, ...rest] = part.split('=');
    const key = k.trim().toLowerCase();
    const val = rest.join('=').trim();
    if (key === 'domain') domain = val.toLowerCase();
    else if (key === 'path') path = val;
    else if (key === 'max-age' && Number(val) <= 0) deleted = true;
    else if (key === 'expires') {
      const t = Date.parse(val);
      if (!Number.isNaN(t) && t <= now) deleted = true;
    }
  }
  return { name, value, domain, path, deleted };
}

/**
 * Keeps identity cookies whenever their value changes (or they are removed), and other DY cookies
 * once per page. One filter per page in the watcher, one per tab in the worker.
 */
export class CookieFilter {
  private last = new Map<string, string>();
  private once = new Set<string>();

  /** A new page started: other cookies may be logged once more. */
  newPage(): void {
    this.once.clear();
  }

  keep(name: string, domain: string, path: string, value: string, deleted: boolean): boolean {
    const key = `${name}|${domain.replace(/^\./, '')}|${path}`;
    const state = deleted ? '\u0000deleted' : value;
    if (this.last.get(key) === state) return false;
    this.last.set(key, state);
    if (IDENTITY_COOKIES.has(name)) return true;
    if (this.once.has(name)) return false;
    this.once.add(name);
    return true;
  }
}
