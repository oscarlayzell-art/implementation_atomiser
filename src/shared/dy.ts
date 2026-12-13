// What each DY request is, from DY's Network Calls Summary (dy.dev/docs/network-call-summary)
// and Experience API basics. All knowledge of DY's hosts and paths lives here, so a change
// on DY's side is a one-file fix.

export type Region = 'US' | 'EU';

export type RequestKind =
  | 'script-dynamic' // api_dynamic.js
  | 'script-static' // api_static.js
  | 'cdn' // other files from DY's CDN
  | 'script-data' // st(-eu): context and user data the script needs
  | 'pageview' // /uia
  | 'event' // /dpx
  | 'engagement' // /var: engagement with DY content
  | 'monitored' // /imp, /rimp, /ac: engagement with monitored content
  | 'batch' // /batch: impressions and engagement sent together (script 2.105 and later)
  | 'px-other'
  | 'recommend' // rcom(-eu) /recommend
  | 'choose' // Experience API Choose from the browser
  | 'engagement-api' // Experience API engagement from the browser
  | 'collect-api' // other Experience API collect calls
  | 'api-other'
  | 'dy-other'; // a DY host this table doesn't know yet

export interface DyRequestInfo {
  kind: RequestKind;
  host: string;
  path: string;
  region: Region;
}

/** Hosts the extension may see at install. Customer sites are added per site, on request. */
export const DY_HOSTS = [
  'cdn.dynamicyield.com',
  'cdn-eu.dynamicyield.com',
  'st.dynamicyield.com',
  'st-eu.dynamicyield.com',
  'async-px.dynamicyield.com',
  'async-px-eu.dynamicyield.com',
  'rcom.dynamicyield.com',
  'rcom-eu.dynamicyield.com',
  'direct.dy-api.com',
  'direct.dy-api.eu',
  'direct-collect.dy-api.com',
  'direct-collect.dy-api.eu',
] as const;

/** Match patterns for the manifest's host_permissions. */
export const DY_HOST_PATTERNS: string[] = DY_HOSTS.map((h) => `https://${h}/*`);

export function isDyHostPattern(pattern: string): boolean {
  return DY_HOST_PATTERNS.includes(pattern);
}

/** True for any host that belongs to DY, known to the table or not. Never the admin site. */
export function isDyHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === 'adm.dynamicyield.com' || h === 'adm.dynamicyield.eu') return false;
  return h.endsWith('.dynamicyield.com') || h.endsWith('.dy-api.com') || h.endsWith('.dy-api.eu');
}

export function regionOfHost(host: string): Region {
  const h = host.toLowerCase();
  return h.includes('-eu.') || h.endsWith('.eu') ? 'EU' : 'US';
}

/** Classify a URL. Returns null when the URL is not on a DY host. */
export function classifyDyUrl(rawUrl: string): DyRequestInfo | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!isDyHost(host)) return null;
  const path = url.pathname;
  const region = regionOfHost(host);
  const base = host.split('.')[0];
  let kind: RequestKind = 'dy-other';

  if (base === 'cdn' || base === 'cdn-eu') {
    if (/\/api_dynamic\.js$/.test(path)) kind = 'script-dynamic';
    else if (/\/api_static\.js$/.test(path)) kind = 'script-static';
    else kind = 'cdn';
  } else if (base === 'st' || base === 'st-eu') {
    kind = 'script-data';
  } else if (base === 'async-px' || base === 'async-px-eu') {
    const first = path.split('/').filter(Boolean)[0] ?? '';
    kind =
      first === 'uia' ? 'pageview'
      : first === 'dpx' ? 'event'
      : first === 'var' ? 'engagement'
      : first === 'imp' || first === 'rimp' || first === 'ac' ? 'monitored'
      : first === 'batch' ? 'batch'
      : 'px-other';
  } else if (base === 'rcom' || base === 'rcom-eu') {
    // Seen as /recommend/... and /v3/recommend/...: match the word wherever it sits.
    kind = /\/recommend(\/|$)/.test(path) ? 'recommend' : 'dy-other';
  } else if (host.startsWith('direct.dy-api.')) {
    kind = /\/serve\/user\/choose\/?$/.test(path) ? 'choose' : 'api-other';
  } else if (host.startsWith('direct-collect.dy-api.')) {
    kind = /\/collect\/user\/engagement\/?$/.test(path) ? 'engagement-api' : 'collect-api';
  }
  return { kind, host, path, region };
}

/** The section ID in a script URL such as https://cdn-eu.dynamicyield.com/api/9876543/api_dynamic.js */
export function sectionIdFromScriptUrl(rawUrl: string): string | null {
  const m = /\/api\/(\d{5,})\/api_(?:dynamic|static)\.js/.exec(rawUrl);
  return m ? m[1] : null;
}

/** A section ID starting with 9 is in the EU data centre, 8 in the US (the TAM team's rule). */
export function regionOfSection(sectionId: string): Region | null {
  if (sectionId.startsWith('9')) return 'EU';
  if (sectionId.startsWith('8')) return 'US';
  return null;
}

/**
 * Whether a section has Active Cookie Consent on, from DYO.sectionFeatures.ACTIVE_CONSENT. DY's
 * script gives an object, { enabled: true } (seen on a live site, 13 Dec 2026); a bare boolean is
 * read too. Anything else, missing included, is unknown: null.
 */
export function activeConsentOf(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (v === 'true' || v === 'false') return v === 'true';
  if (v && typeof v === 'object') {
    const enabled = (v as { enabled?: unknown }).enabled;
    if (typeof enabled === 'boolean') return enabled;
    if (enabled === 'true' || enabled === 'false') return enabled === 'true';
  }
  return null;
}

export function adminUrl(sectionId: string): string {
  const domain = regionOfSection(sectionId) === 'EU' ? 'adm.dynamicyield.eu' : 'adm.dynamicyield.com';
  return `https://${domain}/bridge#/sites/${sectionId}/features`;
}

/** DY's API logs for a section, where its Experience API calls show (Oscar, 2026-12-13). */
export function apiLogsUrl(sectionId: string): string {
  const domain = regionOfSection(sectionId) === 'EU' ? 'adm.dynamicyield.eu' : 'adm.dynamicyield.com';
  return `https://${domain}/r?redirectToSectionId=${sectionId}#/r/api/logs`;
}

/** A campaign in DY's admin, by its campaign ID (Oscar, 2026-12-12 and 2026-12-13). */
export function campaignAdminUrl(sectionId: string, campaignId: string): string {
  const domain = regionOfSection(sectionId) === 'EU' ? 'adm.dynamicyield.eu' : 'adm.dynamicyield.com';
  return `https://${domain}/r?redirectToSectionId=${sectionId}#/r/smarts/edit/${campaignId}`;
}

/**
 * The cookies that identify the visitor and the session. The log keeps every change to these;
 * other DY cookies (such as _dy_soct, rewritten hundreds of times a page) once per page.
 */
export const IDENTITY_COOKIES: ReadonlySet<string> = new Set(['_dyid', '_dyid_server', '_dyjsession', '_dycnst', '_dycst']);

/** DY's own cookies and storage keys start with _dy or dy. */
export function isDyName(name: string): boolean {
  return /^_?dy/i.test(name.trim());
}

/** Short tag shown in the log for each kind. */
export function tagOf(kind: RequestKind): string {
  switch (kind) {
    case 'pageview': return 'uia';
    case 'event': return 'dpx';
    case 'engagement': return 'var';
    case 'monitored': return 'imp';
    case 'batch': return 'batch';
    case 'choose': return 'choose';
    case 'engagement-api': return 'engagement';
    case 'collect-api': return 'collect';
    case 'recommend': return 'rcom';
    case 'script-dynamic':
    case 'script-static':
    case 'cdn': return 'cdn';
    case 'script-data': return 'st';
    default: return 'dy';
  }
}
