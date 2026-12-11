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

/**
 * Clear the site's cookies and storage. With a tab, its session storage too (Chrome's reset
 * doesn't reach it, and it is kept per tab), ready for that tab to reload.
 */
export async function clearSite(site: string, origins: string[], tabId?: number): Promise<void> {
  const [one, ...rest] = siteOrigins(site, origins);
  if (!one) throw new Error(`no address on ${site} to clear`);
  await chrome.browsingData.remove({ origins: [one, ...rest] }, CLEARED);
  if (tabId !== undefined) {
    await chrome.scripting
      .executeScript({ target: { tabId, allFrames: true }, func: () => sessionStorage.clear() })
      .catch(() => undefined);
  }
}
