// Small helpers about sites and the permission patterns the TAM grants for them.

/** Second-level labels used under country codes, such as co.uk and com.au. */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'ac', 'gov', 'edu', 'ne', 'or', 'go']);

/**
 * Hosting suffixes where each customer has a subdomain of their own (cookies can't be shared
 * across them), so the site is one label longer: shop-a.myshopify.com, not myshopify.com.
 */
const SHARED_HOSTS = new Set([
  'myshopify.com',
  'shopifypreview.com',
  'mybigcommerce.com',
  'demandware.net',
  'commercecloud.salesforce.com',
  'my.site.com',
  'herokuapp.com',
  'azurewebsites.net',
  'cloudfront.net',
  'vercel.app',
  'netlify.app',
  'github.io',
  'pages.dev',
  'web.app',
  'firebaseapp.com',
  'appspot.com',
  'ngrok-free.app',
  'ngrok.io',
]);

function clean(host: string): string {
  return host.toLowerCase().replace(/\.$/, '');
}

/** IP addresses and single-label hosts such as localhost are their own site. */
export function isIpOrLocal(host: string): boolean {
  return host.includes(':') || host.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || !host.includes('.');
}

/**
 * The site a host belongs to, roughly its registrable domain: shop.example.co.uk -> example.co.uk.
 * Good enough for cookies and permissions on customer sites; not a full public suffix list.
 */
export function siteOf(host: string): string {
  const h = clean(host);
  if (isIpOrLocal(h)) return h;
  const labels = h.split('.');
  for (let n = 2; n < labels.length; n++) {
    if (SHARED_HOSTS.has(labels.slice(-n).join('.'))) return labels.slice(-(n + 1)).join('.');
  }
  if (labels.length <= 2) return labels.join('.');
  const tld = labels[labels.length - 1];
  const second = labels[labels.length - 2];
  const take = tld.length === 2 && SECOND_LEVEL.has(second) ? 3 : 2;
  return labels.slice(-take).join('.');
}

/**
 * The permissions to ask for on a site: every host on it, over https and http. The whole site,
 * because DY's cookies sit on the root domain and Chrome only shows an extension the cookies of
 * domains it may read; http too, or cookies set without Secure would stay hidden.
 */
export function sitePatterns(host: string): string[] {
  const site = siteOf(host);
  const hostPart = isIpOrLocal(site) ? site : `*.${site}`;
  return [`https://${hostPart}/*`, `http://${hostPart}/*`];
}

/** The site a granted pattern stands for, or null for patterns this tool doesn't ask for. */
export function patternSite(pattern: string): string | null {
  const m = /^https?:\/\/(?:\*\.)?([^/*]+)\/\*$/.exec(pattern);
  return m ? clean(m[1]) : null;
}

/** True when the host is the site itself or one of its subdomains. */
export function hostOnSite(host: string, site: string): boolean {
  const h = clean(host);
  return h === site || h.endsWith(`.${site}`);
}

export function hostOf(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.hostname;
  } catch {
    return null;
  }
}
