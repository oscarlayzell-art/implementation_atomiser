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
 * Per page: the first write of each DY cookie, then identity cookies again whenever their value
 * changes (or they are removed). Other DY cookies, such as _dy_soct, only that first time.
 * One filter per page in the watcher, one per tab in the worker.
 */
export class CookieFilter {
  private last = new Map<string, string>();
  private once = new Set<string>();

  /** A new page started: every cookie may be logged once more, so a refresh on each load shows. */
  newPage(): void {
    this.once.clear();
    this.last.clear();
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
