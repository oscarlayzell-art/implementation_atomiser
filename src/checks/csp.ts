// The page's Content Security Policy against what DY's docs list ("Configuring CSP with Dynamic
// Yield", dy.dev): connect-src, script-src with 'unsafe-inline' and 'unsafe-eval', style-src with
// 'unsafe-inline' and img-src with data:, each allowing https://*.dynamicyield.com, and connect-src
// allowing https://*.dy-api.com (.eu for the EU data centre) when Choose runs from the browser.
//
// Chrome raises no violation event for requests that pass through the page watcher's own code (its
// fetch, XHR and sendBeacon wrappers), so a blocked beacon leaves no trace: reading the policy is
// the only way to see it. Matching follows CSP Level 3, simplified: nonces, hashes and
// 'strict-dynamic' can't be judged from the policy alone.

export type Policy = Map<string, string[]>;

/** The directives that matter to DY, kept from each policy so the log stays small. */
export const DY_DIRECTIVES = ['default-src', 'script-src', 'script-src-elem', 'connect-src', 'style-src', 'style-src-elem', 'img-src'];

export function parsePolicy(text: string): Policy {
  const out: Policy = new Map();
  for (const part of text.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const name = tokens[0].toLowerCase();
    // A repeated directive is ignored: the first one counts.
    if (!out.has(name)) out.set(name, tokens.slice(1));
  }
  return out;
}

/** One header's value: policies are comma-separated, and only DY's directives are kept. */
export function keepForDy(header: string): string[] {
  return header
    .split(',')
    .map((policy) => [...parsePolicy(policy)].filter(([name]) => DY_DIRECTIVES.includes(name)).map(([name, sources]) => [name, ...sources].join(' ').slice(0, 1500)).join('; '))
    .filter(Boolean);
}

const CHAIN: Record<string, string[]> = {
  'script-src-elem': ['script-src-elem', 'script-src', 'default-src'],
  'script-src': ['script-src', 'default-src'],
  'style-src-elem': ['style-src-elem', 'style-src', 'default-src'],
  'style-src': ['style-src', 'default-src'],
  'connect-src': ['connect-src', 'default-src'],
  'img-src': ['img-src', 'default-src'],
};

/** The directive whose source list rules, or null when none does (anything goes). */
export function governing(p: Policy, directive: string): { name: string; sources: string[] } | null {
  for (const name of CHAIN[directive] ?? [directive, 'default-src']) {
    const sources = p.get(name);
    if (sources) return { name, sources };
  }
  return null;
}

const DEFAULT_PORT: Record<string, string> = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443' };

function schemeOk(sourceScheme: string, url: URL): boolean {
  const s = `${sourceScheme}:`;
  return url.protocol === s || (s === 'http:' && url.protocol === 'https:') || (s === 'ws:' && url.protocol === 'wss:');
}

/** Does one source expression allow this URL? */
export function sourceAllows(source: string, url: URL, self: URL): boolean {
  const s = source.toLowerCase();
  if (s === '*') return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) || url.protocol === self.protocol;
  if (s === "'self'") return url.origin === self.origin || (self.protocol === 'http:' && url.protocol === 'https:' && url.host === self.host);
  // Keywords, nonces and hashes allow no URL.
  if (s.startsWith("'")) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):$/.exec(s);
  if (scheme) return schemeOk(scheme[1], url);
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*|\*\.[^:/]+|[^:/*]+)(?::(\d+|\*))?(\/[^?#]*)?$/.exec(s);
  if (!m) return false;
  const [, sch, host, port, path] = m;
  if (sch ? !schemeOk(sch, url) : !(url.protocol === self.protocol || (self.protocol === 'http:' && url.protocol === 'https:'))) return false;
  const h = url.hostname.toLowerCase();
  if (host !== '*' && (host.startsWith('*.') ? !h.endsWith(host.slice(1)) : h !== host)) return false;
  if (port === undefined) {
    // No port: the URL's scheme's default port (which URL leaves out).
    if (url.port !== '') return false;
  } else if (port !== '*') {
    const urlPort = url.port || DEFAULT_PORT[url.protocol] || '';
    if (urlPort !== port && !(port === '80' && urlPort === '443')) return false;
  }
  if (path && path !== '/') {
    let p = url.pathname;
    try {
      p = decodeURIComponent(p);
    } catch {
      // keep it as sent
    }
    if (path.endsWith('/') ? !p.startsWith(path) : p !== path) return false;
  }
  return true;
}

export function listAllows(sources: string[], url: URL, self: URL): boolean {
  return sources.some((s) => sourceAllows(s, url, self));
}

/** 'unsafe-inline' counts only when the list holds no nonce, hash or 'strict-dynamic'. */
export function listHas(sources: string[], keyword: string): boolean {
  const lower = sources.map((s) => s.toLowerCase());
  if (keyword === "'unsafe-inline'" && lower.some((s) => s.startsWith("'nonce-") || /^'sha(256|384|512)-/.test(s) || s === "'strict-dynamic'")) return false;
  return lower.includes(keyword);
}

/** Why the enforced policies block a URL for a directive, or null when every one allows it. */
export function blockedBy(policies: string[], directive: string, url: string, pageUrl: string): { directive: string; host: string } | null {
  let u: URL;
  let self: URL;
  try {
    u = new URL(url);
    self = new URL(pageUrl);
  } catch {
    return null;
  }
  for (const text of policies) {
    const g = governing(parsePolicy(text), directive);
    if (g && !listAllows(g.sources, u, self)) return { directive: g.name, host: u.hostname };
  }
  return null;
}

export interface CspMiss {
  /** The directive that rules, as the policy names it. */
  directive: string;
  /** A host it doesn't allow, or a keyword it lacks, such as 'unsafe-eval'. */
  missing: string;
  /** What DY needs it for. */
  why: string;
}

export interface CspVerdict {
  /** Nothing to judge: no policy on the page. */
  none: boolean;
  misses: CspMiss[];
  /** Parts that can't be judged from the policy, such as 'strict-dynamic'. */
  open: string[];
}

/** DY's hosts for a data centre, by what the page does with them. */
export function dyHosts(region: 'US' | 'EU' | null): { scripts: string[]; connect: string[]; api: string[] } {
  const eu = region === 'EU';
  const d = (name: string) => `${name}${eu ? '-eu' : ''}.dynamicyield.com`;
  return {
    scripts: [d('cdn')],
    connect: [d('async-px'), d('st'), d('rcom')],
    api: eu ? ['direct.dy-api.eu', 'direct-collect.dy-api.eu'] : ['direct.dy-api.com', 'direct-collect.dy-api.com'],
  };
}

/** Every enforced policy against what DY lists, for a page on that data centre. */
export function dyCspVerdict(policies: string[], pageUrl: string, region: 'US' | 'EU' | null, api: boolean): CspVerdict {
  const misses: CspMiss[] = [];
  const open: string[] = [];
  let self: URL;
  try {
    self = new URL(pageUrl);
  } catch {
    return { none: true, misses, open };
  }
  const hosts = dyHosts(region);
  const add = (m: CspMiss) => {
    if (!misses.some((x) => x.directive === m.directive && x.missing === m.missing)) misses.push(m);
  };
  for (const text of policies) {
    const p = parsePolicy(text);
    const hostsFor = (directive: string, list: string[], why: string) => {
      const g = governing(p, directive);
      if (!g) return;
      if (directive.startsWith('script') && g.sources.some((s) => s.toLowerCase() === "'strict-dynamic'")) {
        open.push(`${g.name} uses 'strict-dynamic': DY’s script needs the page’s nonce, or to be added by a script that has it`);
        return;
      }
      for (const h of list) if (!listAllows(g.sources, new URL(`https://${h}/`), self)) add({ directive: g.name, missing: h, why });
    };
    const keyword = (directive: string, word: string, why: string) => {
      const g = governing(p, directive);
      if (!g || listHas(g.sources, word)) return;
      if (g.sources.some((s) => s.toLowerCase() === word)) {
        // 'unsafe-inline' beside a nonce, a hash or 'strict-dynamic', which turn it off.
        open.push(`${g.name} has ${word}, but its nonce, hash or 'strict-dynamic' turns that off: DY needs the page’s nonce for ${why}`);
        return;
      }
      add({ directive: g.name, missing: word, why });
    };
    hostsFor('script-src-elem', hosts.scripts, 'loading DY’s scripts');
    keyword('script-src', "'unsafe-eval'", 'running variation code');
    keyword('script-src', "'unsafe-inline'", 'running variation code');
    hostsFor('connect-src', hosts.connect, 'sending page views and events, and serving experiences');
    if (api) hostsFor('connect-src', hosts.api, 'Choose and Engagement calls from the browser');
    hostsFor('style-src-elem', hosts.scripts, 'styles from variations');
    keyword('style-src', "'unsafe-inline'", 'styles from variations');
    hostsFor('img-src', hosts.scripts, 'images from DY’s CDN');
    const img = governing(p, 'img-src');
    if (img && !img.sources.some((s) => s.toLowerCase() === 'data:')) add({ directive: img.name, missing: 'data:', why: 'images in variations' });
  }
  return { none: policies.length === 0, misses, open: [...new Set(open)] };
}

/** "connect-src doesn’t allow async-px.dynamicyield.com or rcom.dynamicyield.com; script-src lacks 'unsafe-eval'" */
export function missText(misses: CspMiss[]): string {
  const byDirective = new Map<string, CspMiss[]>();
  for (const m of misses) byDirective.set(m.directive, [...(byDirective.get(m.directive) ?? []), m]);
  return [...byDirective]
    .map(([directive, list]) => {
      const hosts = list.filter((m) => !m.missing.startsWith("'") && m.missing !== 'data:').map((m) => m.missing);
      const words = list.filter((m) => m.missing.startsWith("'") || m.missing === 'data:').map((m) => m.missing);
      const bits = [hosts.length ? `doesn’t allow ${orList(hosts)}` : null, words.length ? `lacks ${andList(words)}` : null].filter(Boolean);
      return `${directive} ${bits.join(' and ')}`;
    })
    .join('; ');
}

function orList(xs: string[]): string {
  return xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}`;
}

function andList(xs: string[]): string {
  return xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
}
