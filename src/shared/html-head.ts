// What a page's HTML says about DY's snippet, for a page read from a HAR file: the tags in <head>
// as the browser's parser would place them, DY's script tags and preconnects, and the inline scripts
// that set the context and consent. Only the HTML the server sent: tags a script adds later (a tag
// manager, say) aren't in it. Written for the shapes real pages use, not as a full HTML parser.

import { isDyHost } from './dy.ts';

export interface HtmlTag {
  name: string;
  attrs: Record<string, string>;
  /** The text inside a script, style or title. */
  text: string;
  inHead: boolean;
  /** Its place among <head>'s children, or -1 in the body. */
  headIndex: number;
}

export interface HtmlHead {
  /** Children of <head>, one letter each, as the watcher's head map writes them. */
  kinds: string;
  count: number;
  dy: Array<{ src: string; index: number }>;
  links: Array<{ rel: string; href: string; index: number }>;
  context: number | null;
  consent: number | null;
  /** DY's script tags anywhere in the page, in order. */
  scripts: Array<{ src: string; async: boolean; defer: boolean; type: string; inHead: boolean; headIndex: number; headCount: number }>;
  /** DY's preconnects, prefetches and preloads anywhere in the page. */
  dyLinks: Array<{ rel: string; href: string; inHead: boolean }>;
  lang: string | null;
  /** Content Security Policies the page sets in <meta> tags. */
  csp: string[];
}

/** Elements the parser keeps in <head>; anything else ends it, and later tags go in the body. */
const HEAD_TAGS = new Set(['base', 'basefont', 'bgsound', 'link', 'meta', 'noframes', 'script', 'style', 'template', 'title', 'noscript']);
/** Elements whose text runs to their own end tag, whatever it holds. */
const RAW = new Set(['script', 'style', 'title', 'textarea', 'noscript', 'template', 'noframes', 'xmp', 'iframe', 'noembed']);

function attrsOf(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const name = m[1].toLowerCase();
    if (!(name in out)) out[name] = (m[2] ?? m[3] ?? m[4] ?? '').replace(/&amp;/g, '&');
  }
  return out;
}

/** Every tag in the HTML, in order, with whether the parser would put it in <head>. */
export function tagsOf(html: string): HtmlTag[] {
  const text = html.replace(/<!--[\s\S]*?-->/g, '');
  const lower = text.toLowerCase();
  const out: HtmlTag[] = [];
  const re = /<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let inHead: boolean | null = null; // null: before <head> or <body> started
  let headIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const name = m[1].toLowerCase();
    const attrs = attrsOf(m[2].replace(/\/$/, ''));
    let inner = '';
    if (RAW.has(name)) {
      const close = lower.indexOf(`</${name}`, re.lastIndex);
      const end = close < 0 ? text.length : close;
      inner = text.slice(re.lastIndex, end);
      re.lastIndex = end;
    }
    if (name === 'html') continue;
    if (name === 'head') {
      if (inHead === null) inHead = true;
      continue;
    }
    if (name === 'body') {
      inHead = false;
      continue;
    }
    // Head tags before <head> or <body> still go in the head; anything else starts the body.
    if (inHead !== false && HEAD_TAGS.has(name)) {
      inHead = true;
      out.push({ name, attrs, text: inner, inHead: true, headIndex: headIndex++ });
    } else {
      inHead = false;
      out.push({ name, attrs, text: inner, inHead: false, headIndex: -1 });
    }
  }
  return out;
}

function absolute(url: string, base: string): string | null {
  try {
    return new URL(url, base).href;
  } catch {
    return null;
  }
}

function dyUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    return isDyHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

const SETS_CONTEXT = /recommendationContext\s*=|recommendationContext\s*:/;
const SETS_CONSENT = /userActiveConsent\s*=|userActiveConsent\s*:/;

/** The page's <head> and DY's tags, from the HTML the server sent. */
export function headOf(html: string, pageUrl: string): HtmlHead {
  const tags = tagsOf(html);
  const head = tags.filter((t) => t.inHead);
  const base = absolute(head.find((t) => t.name === 'base' && t.attrs.href)?.attrs.href ?? '', pageUrl) ?? pageUrl;
  let context: number | null = null;
  let consent: number | null = null;
  const kinds: string[] = [];
  const dy: HtmlHead['dy'] = [];
  const links: HtmlHead['links'] = [];
  for (const t of head) {
    let k = 'o';
    if (t.name === 'script') {
      const type = (t.attrs.type ?? '').toLowerCase();
      const src = t.attrs.src ? absolute(t.attrs.src, base) : null;
      if (type && type !== 'module' && !/(java|ecma)script/.test(type)) k = 'o';
      else if (src) k = dyUrl(src) ? 'D' : 'async' in t.attrs || 'defer' in t.attrs || type === 'module' ? 'a' : 's';
      else if (context === null && SETS_CONTEXT.test(t.text)) {
        k = 'C';
        context = t.headIndex;
      } else if (consent === null && SETS_CONSENT.test(t.text)) {
        k = 'K';
        consent = t.headIndex;
      } else k = type === 'module' ? 'a' : 'i';
      if (src && dyUrl(src) && k === 'D') dy.push({ src, index: t.headIndex });
    } else if (t.name === 'link') {
      const href = t.attrs.href ? absolute(t.attrs.href, base) : null;
      const rel = (t.attrs.rel ?? '').toLowerCase();
      if (dyUrl(href)) {
        k = 'P';
        links.push({ rel, href: href!, index: t.headIndex });
      } else k = /(^|\s)stylesheet(\s|$)/.test(rel) ? 'c' : 'l';
    } else if (t.name === 'style') k = 'y';
    else if (t.name === 'meta') k = 'm';
    else if (t.name === 'title') k = 't';
    else if (t.name === 'base') k = 'b';
    kinds.push(k);
  }
  const scripts: HtmlHead['scripts'] = [];
  const dyLinks: HtmlHead['dyLinks'] = [];
  for (const t of tags) {
    if (t.name === 'script' && t.attrs.src) {
      const src = absolute(t.attrs.src, base);
      if (src && dyUrl(src)) {
        scripts.push({ src, async: 'async' in t.attrs, defer: 'defer' in t.attrs, type: t.attrs.type ?? '', inHead: t.inHead, headIndex: t.headIndex, headCount: head.length });
      }
    } else if (t.name === 'link' && t.attrs.href) {
      const href = absolute(t.attrs.href, base);
      const rel = (t.attrs.rel ?? '').toLowerCase();
      if (href && dyUrl(href) && /preconnect|dns-prefetch|preload/.test(rel)) dyLinks.push({ rel, href, inHead: t.inHead });
    }
  }
  const lang = /<html\b[^>]*\blang\s*=\s*["']?([^"'\s>]+)/i.exec(html)?.[1] ?? null;
  const csp = head.filter((t) => t.name === 'meta' && (t.attrs['http-equiv'] ?? '').toLowerCase() === 'content-security-policy' && t.attrs.content).map((t) => t.attrs.content);
  return { kinds: kinds.join(''), count: head.length, dy, links, context, consent, scripts, dyLinks, lang, csp };
}
