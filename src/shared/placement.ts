// Where an API campaign sits on the page: what to look for, read from a Choose answer. A recs answer
// names each product's page, image and name (productData); a custom code answer holds the text and
// links it will show. The bridge looks for them in the page's DOM; this part is pure, for tests.

import { classifyDyUrl } from './dy.ts';

export interface PlaceItem {
  /** A link's path, lowercased, without a trailing slash. */
  path?: string;
  /** An image's file name, lowercased. */
  image?: string;
  /** Text as the page would show it, normalised (normText). */
  text?: string;
}

export interface PlaceGroup {
  /** The decision ID, else the selector name: how the panel finds its Choose card again. */
  key: string;
  name: string;
  kind: 'products' | 'content';
  items: PlaceItem[];
}

/** What the bridge reports for one campaign: an 'api-placed' note's data. */
export interface Placed {
  key: string;
  name: string;
  kind: 'products' | 'content';
  /** Products (or pieces of content) found, of `total`. */
  found: number;
  total: number;
  /** Where they sit, as placeOf reads it; null when nothing was found. */
  where: string | null;
  /** What matched: link, image, name or text. */
  how: string[];
  /** The text that matched, for content: the first one. */
  matched: string | null;
  /** The place takes up room on the page now (not hidden). */
  shown: boolean;
  /** The bridge stopped looking (10 s after the answer, or every item found). */
  done: boolean;
}

/** A recs answer lists this many products at most here: enough to place the widget. */
const MAX_PRODUCTS = 24;
/** Pieces of custom content looked for. */
const MAX_PIECES = 12;
/** Text shorter than this could be anywhere on a page. */
export const MIN_TEXT = 12;
/** Keys whose values are IDs, never shown text. */
const ID_KEYS = /^(id|.*Id|sku|slotId|decisionId|type|groups|variations|analyticsMetadata|cookies|warnings)$/;
const IMAGE_FILE = /\.(jpe?g|png|webp|gif|avif|svg)$/i;

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function isChooseUrl(url: string): boolean {
  return classifyDyUrl(url)?.kind === 'choose';
}

/** Text as compared: lower case, one space between words, curly quotes and dashes made plain. */
export function normText(s: string): string {
  return s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** A link's path, as compared: "/products/away-shirt". Null for the home page or no path. */
export function pathKey(url: string, base = 'https://x.invalid/'): string | null {
  try {
    const u = new URL(url, base);
    const p = decodeURIComponent(u.pathname).replace(/\/+$/, '').toLowerCase();
    return p.length > 1 ? p : null;
  } catch {
    return null;
  }
}

/**
 * The other forms a link's path can take on the page: without a language prefix ("/en-gb/…"), and
 * from "/products/" on, as shops link products from inside a collection.
 */
export function pathForms(path: string): string[] {
  const out = [path];
  const bare = path.replace(/^\/[a-z]{2}([-_][a-z]{2})?(?=\/)/, '');
  if (bare !== path && bare.length > 1) out.push(bare);
  const at = bare.indexOf('/products/');
  if (at > 0) out.push(bare.slice(at));
  return out;
}

/** An image's file name, as compared: "40021877-front.jpg". Null when too short to mean anything. */
export function imageKey(url: string): string | null {
  try {
    const u = new URL(url, 'https://x.invalid/');
    const file = decodeURIComponent(u.pathname.split('/').pop() ?? '').toLowerCase();
    return file.length >= 6 ? file : null;
  } catch {
    return null;
  }
}

/** Text worth looking for: long enough, with letters, not an ID or a colour. */
function textPiece(s: string): string | null {
  const t = normText(s);
  if (t.length < MIN_TEXT || !/[a-z]/.test(t) || !/\s/.test(t)) return null;
  return t.slice(0, 80);
}

/** The pieces a custom code payload will show: its text, links and images. */
function contentItems(data: unknown): PlaceItem[] {
  const out: PlaceItem[] = [];
  const seen = new Set<string>();
  const push = (item: PlaceItem) => {
    const k = JSON.stringify(item);
    if (seen.has(k) || out.length >= MAX_PIECES) return;
    seen.add(k);
    out.push(item);
  };
  const walk = (v: unknown, key: string, depth: number): void => {
    if (out.length >= MAX_PIECES || depth > 6 || ID_KEYS.test(key)) return;
    if (typeof v === 'string') {
      const s = v.trim();
      if (/^(https?:)?\/\//.test(s) || (s.startsWith('/') && !/\s/.test(s))) {
        const img = IMAGE_FILE.test(s.split(/[?#]/)[0]) ? imageKey(s) : null;
        if (img) push({ image: img });
        else {
          const path = pathKey(s);
          if (path) push({ path });
        }
        return;
      }
      if (s.includes('<')) {
        // HTML: the text between its tags, and the links and images it names.
        for (const m of s.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)) walk(m[1], 'url', depth + 1);
        for (const part of s.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').split(/<[^>]*>/)) {
          const t = textPiece(part.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&'));
          if (t) push({ text: t });
        }
        return;
      }
      const t = textPiece(s);
      if (t) push({ text: t });
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) walk(x, key, depth + 1);
      return;
    }
    const o = obj(v);
    if (o) for (const [k, x] of Object.entries(o)) walk(x, k, depth + 1);
  };
  walk(data, '', 0);
  return out;
}

/** The products a recs payload lists: each one's page, image and name. */
function productItems(slots: unknown[]): PlaceItem[] {
  const out: PlaceItem[] = [];
  for (const s of slots.slice(0, MAX_PRODUCTS)) {
    const p = obj(obj(s)?.productData);
    if (!p) continue;
    const item: PlaceItem = {};
    if (typeof p.url === 'string') item.path = pathKey(p.url) ?? undefined;
    if (typeof p.image_url === 'string') item.image = imageKey(p.image_url) ?? undefined;
    if (typeof p.name === 'string') {
      const t = normText(p.name);
      if (t.length >= 4) item.text = t.slice(0, 80);
    }
    for (const k of Object.keys(item) as Array<keyof PlaceItem>) if (item[k] === undefined) delete item[k];
    if (Object.keys(item).length) out.push(item);
  }
  return out;
}

/** What to look for on the page for each campaign a Choose answer returned. */
export function placementGroups(body: unknown): PlaceGroup[] {
  const v = obj(body);
  if (!v || !Array.isArray(v.choices)) return [];
  const out: PlaceGroup[] = [];
  for (const c of v.choices) {
    const x = obj(c);
    if (!x || x.type === 'NO_DECISION') continue;
    const name = typeof x.name === 'string' ? x.name : '';
    const key = typeof x.decisionId === 'string' && x.decisionId ? x.decisionId : name;
    if (!key) continue;
    const variations = Array.isArray(x.variations) ? x.variations : [];
    const payloads = variations.map((y) => obj(obj(y)?.payload)).filter((p): p is Record<string, unknown> => !!p);
    const slots = payloads.flatMap((p) => {
      const s = obj(p.data)?.slots;
      return Array.isArray(s) ? s : [];
    });
    if (slots.length) {
      const items = productItems(slots);
      if (items.length) out.push({ key, name, kind: 'products', items });
      continue;
    }
    const items = payloads.flatMap((p) => contentItems(p.data));
    if (items.length) out.push({ key, name, kind: 'content', items: items.slice(0, MAX_PIECES) });
  }
  return out;
}

/** The panel's key for a choice, the same as the bridge's. */
export function placeKey(c: { decisionId: string | null; name: string }): string {
  return c.decisionId || c.name;
}
