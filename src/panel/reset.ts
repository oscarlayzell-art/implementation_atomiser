// "Start as a new visitor": clears the site's cookies and storage so DY sees a first visit. Only
// when the TAM clicks it, or starts a run that asks for it. Chrome clears cookies for the whole
// registrable domain; storage is kept per address, so it is cleared on the site, its www, and every
// address the recording opened. DY's own domains are left alone (the TAM's DY admin sign-in lives
// there).

import { hostOnSite, isIpOrLocal } from '../shared/site.ts';

/** What the reset clears. Not the HTTP cache or history: neither holds who the visitor is. */
export const CLEARED: chrome.browsingData.DataTypeSet = {
  cookies: true,
  localStorage: true,
  indexedDB: true,
  cacheStorage: true,
  serviceWorkers: true,
  fileSystems: true,
};

/** Every address on the site to clear: the site and its www over https and http, and those given that are on the site. */
export function siteOrigins(site: string, extra: string[] = []): string[] {
  const out = new Set<string>();
  const hosts = isIpOrLocal(site) ? [] : [site, `www.${site}`];
  for (const h of hosts) for (const scheme of ['https', 'http']) out.add(`${scheme}://${h}`);
  for (const x of extra) {
    try {
      const u = new URL(x);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && hostOnSite(u.hostname, site)) out.add(u.origin);
    } catch {
      // not an address
    }
  }
  return [...out];
}

/** Other tabs open on the site: their pages still hold the old visitor and can write it back. */
export async function otherTabsOn(site: string, except: number | null): Promise<number> {
  const tabs = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
  return tabs.filter((t) => {
    if (t.id === except || !t.url) return false;
    try {
      return hostOnSite(new URL(t.url).hostname, site);
    } catch {
      return false;
    }
  }).length;
}

/** The cookie store a window's tabs use: an incognito window's cookies live in a store of their own. */
export async function storeOfWindow(windowId: number): Promise<string | undefined> {
  const tabs = await chrome.tabs.query({ windowId }).catch(() => [] as chrome.tabs.Tab[]);
  const ids = new Set(tabs.map((t) => t.id));
  const stores = await chrome.cookies.getAllCookieStores().catch(() => [] as chrome.cookies.CookieStore[]);
  return stores.find((s) => s.tabIds.some((id) => ids.has(id)))?.id;
}

/** The cookie store a tab uses. */
export async function storeOfTab(tabId: number): Promise<string | undefined> {
  const stores = await chrome.cookies.getAllCookieStores().catch(() => [] as chrome.cookies.CookieStore[]);
  return stores.find((s) => s.tabIds.includes(tabId))?.id;
}

/** The address Chrome needs to remove a cookie. */
export function cookieUrl(c: Pick<chrome.cookies.Cookie, 'domain' | 'path' | 'secure'>): string {
  return `${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path || '/'}`;
}

/**
 * Remove the site's cookies (and its subdomains') from one cookie store. Chrome's reset reaches the
 * normal profile's store; an incognito window's cookies are removed here, one by one.
 */
export async function clearCookies(site: string, storeId: string): Promise<number> {
  const all = await chrome.cookies.getAll({ domain: site, storeId }).catch(() => [] as chrome.cookies.Cookie[]);
  let n = 0;
  for (const c of all) {
    const gone = await chrome.cookies.remove({ url: cookieUrl(c), name: c.name, storeId }).catch(() => null);
    if (gone) n++;
  }
  return n;
}

/**
 * Clear what the page keeps in the browser, from inside it: session storage always (Chrome's reset
 * doesn't reach it, and it is kept per tab); with all, local storage, IndexedDB and caches too, for an
 * incognito window, whose storage Chrome's reset may not reach.
 */
export async function clearPageStorage(tabId: number, all: boolean): Promise<void> {
  await chrome.scripting
    .executeScript({
      target: { tabId, allFrames: true },
      args: [all],
      func: async (everything: boolean) => {
        try {
          sessionStorage.clear();
          if (!everything) return;
          localStorage.clear();
          const dbs = (await indexedDB.databases?.()) ?? [];
          for (const db of dbs) if (db.name) indexedDB.deleteDatabase(db.name);
          if ('caches' in self) for (const k of await caches.keys()) await caches.delete(k);
        } catch {
          // A frame that keeps no storage, or forbids it.
        }
      },
    })
    .catch(() => undefined);
}

/**
 * Clear the site's cookies and storage. With a cookie store, its cookies are also removed directly,
 * so an incognito window's visitor goes as well.
 */
export async function clearSite(site: string, origins: string[], storeId?: string): Promise<void> {
  const [one, ...rest] = siteOrigins(site, origins);
  if (!one) throw new Error(`no address on ${site} to clear`);
  await chrome.browsingData.remove({ origins: [one, ...rest] }, CLEARED);
  if (storeId !== undefined) await clearCookies(site, storeId);
}
