// Finds where each API campaign sits on the page, from what its Choose answer will show (see
// src/shared/placement.ts), and outlines it when the TAM presses Show on page. Runs in the bridge,
// which sees the DOM. It only reads the page; the outline is a box of the extension's own, drawn
// over the page for 3 seconds and then removed.

import { placementGroups, type PlaceGroup, type PlaceItem, type Placed, imageKey, normText, pathForms, pathKey } from '../shared/placement.ts';
import type { ShowOnPageResult } from '../shared/messages.ts';
import { isShown, placeOf, queryAllDeep } from './selector.ts';

/** How long after an answer the page may take to show its campaigns. */
const LOOK_MS = 10_000;
const LOOK_AT = [0, 300, 1000, 2000, 3500, 5500, 8000, LOOK_MS];
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'svg']);
const MAX_NODES = 20_000;
const OUTLINE_MS = 3000;
const OVERLAY_ID = '__atomiser_outline__';

interface Index {
  links: Map<string, Element[]>;
  images: Map<string, Element[]>;
  texts: Array<[Element, string]>;
}

function indexPage(): Index {
  const links = new Map<string, Element[]>();
  const images = new Map<string, Element[]>();
  const texts: Array<[Element, string]> = [];
  const add = (m: Map<string, Element[]>, k: string | null, el: Element) => {
    if (!k) return;
    const list = m.get(k);
    if (list) list.push(el);
    else m.set(k, [el]);
  };
  for (const a of Array.from(document.querySelectorAll('a[href]')).slice(0, 5000)) {
    const path = pathKey(a.getAttribute('href') ?? '', location.href);
    if (path) for (const p of pathForms(path)) add(links, p, a);
  }
  for (const img of Array.from(document.querySelectorAll('img, source')).slice(0, 5000)) {
    const srcs = [img.getAttribute('src'), img.getAttribute('data-src'), (img as HTMLImageElement).currentSrc, ...(img.getAttribute('srcset') ?? '').split(',').map((s) => s.trim().split(/\s+/)[0])];
    const keys = new Set(srcs.filter((s): s is string => !!s).map(imageKey));
    const el = img.tagName === 'SOURCE' ? img.parentElement?.querySelector('img') ?? img : img;
    for (const k of keys) add(images, k, el);
    const alt = img.getAttribute('alt');
    if (alt && alt.trim().length >= 4) texts.push([el, normText(alt)]);
  }
  if (document.body) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        const p = n.parentElement;
        if (!p || SKIP.has(p.tagName) || p.closest(`#${OVERLAY_ID}`)) return NodeFilter.FILTER_REJECT;
        return (n.nodeValue ?? '').trim().length >= 4 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    for (let n = walker.nextNode(); n && texts.length < MAX_NODES; n = walker.nextNode()) texts.push([n.parentElement!, normText(n.nodeValue ?? '')]);
  }
  return { links, images, texts };
}

/** The first element that shows this item, and how it matched. */
function findItem(item: PlaceItem, ix: Index): { el: Element; how: string; text?: string } | null {
  const visible = (els: Element[] | undefined) => els?.find(isShown) ?? els?.[0];
  const link = item.path ? pathForms(item.path).map((p) => visible(ix.links.get(p))).find(Boolean) : undefined;
  if (link) return { el: link, how: 'link' };
  const image = item.image ? visible(ix.images.get(item.image)) : undefined;
  if (image) return { el: image, how: 'image' };
  if (item.text) {
    // A name cut short on the page ("Away shirt 26/27, pla…") still starts the same.
    const needle = item.text.slice(0, 40);
    const hits = ix.texts.filter(([, t]) => t.includes(needle)).map(([el]) => el);
    const el = hits.find(isShown) ?? hits[0];
    if (el) {
      // The page's own wording, as it shows it, when the element holds little else.
      const own = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      return { el, how: 'text', text: own.length <= 80 && normText(own).includes(needle) ? own : item.text };
    }
  }
  return null;
}

/** The smallest element holding them all. */
function commonAncestor(els: Element[]): Element | null {
  if (!els.length) return null;
  let anc: Element | null = els[0];
  for (const el of els.slice(1)) {
    while (anc && !anc.contains(el)) anc = anc.parentElement;
  }
  return anc;
}

interface Found {
  els: Element[];
  region: Element | null;
  placed: Placed;
}

function search(g: PlaceGroup, done: boolean, ix: Index = indexPage()): Found {
  const els: Element[] = [];
  const how = new Set<string>();
  let matched: string | null = null;
  for (const item of g.items) {
    const f = findItem(item, ix);
    if (!f) continue;
    els.push(f.el);
    how.add(f.how === 'text' && g.kind === 'products' ? 'name' : f.how);
    if (f.text && !matched) matched = f.text;
  }
  let region = els.length > 1 ? commonAncestor(els) : els[0] ?? null;
  if (region === document.body || region === document.documentElement) region = null;
  const where = region ? placeOf(region) : els.length ? 'spread over the page' : null;
  return {
    els,
    region,
    placed: { key: g.key, name: g.name, kind: g.kind, found: els.length, total: g.items.length, where, how: [...how], matched: g.kind === 'content' ? matched : null, shown: (region ? [region] : els).some(isShown), done: done || els.length === g.items.length },
  };
}

export class Placer {
  private groups = new Map<string, PlaceGroup>();
  private emit: (p: Placed) => void;

  constructor(emit: (p: Placed) => void) {
    this.emit = emit;
  }

  /** A Choose answer arrived: look for each campaign for the next 10 seconds, reading the page once a look. */
  answer(body: string): void {
    let groups: PlaceGroup[];
    try {
      groups = placementGroups(JSON.parse(body));
    } catch {
      return;
    }
    if (!groups.length) return;
    const looking = groups.map((g) => ({ g, last: '', stopped: false }));
    for (const g of groups) this.groups.set(g.key, g);
    for (const at of LOOK_AT) {
      setTimeout(() => {
        const open = looking.filter((x) => !x.stopped);
        if (!open.length) return;
        try {
          const ix = indexPage();
          for (const x of open) {
            const { placed } = search(x.g, at === LOOK_MS, ix);
            const sig = `${placed.found}|${placed.where}|${placed.shown}|${placed.done}`;
            if (sig !== x.last && (placed.found > 0 || placed.done)) {
              x.last = sig;
              this.emit(placed);
            }
            if (placed.done) x.stopped = true;
          }
        } catch {
          // never get in the way of the page
        }
      }, at);
    }
  }

  /** Show on page: scroll to the campaign and outline it for 3 seconds. */
  show(key: string, label?: string): ShowOnPageResult {
    const g = this.groups.get(key);
    if (!g) return { found: false };
    const f = search(g, true);
    const boxes = f.region ? [f.region] : f.els;
    if (!boxes.length) return { found: false };
    outlineAll(boxes, label ?? g.name);
    return { found: true, count: boxes.length, where: f.placed.where };
  }
}

/** Show on page for any element a selector finds, such as a script campaign's spot. */
export function showSelector(selector: string, label: string): ShowOnPageResult {
  const els = queryAllDeep(selector);
  if (!els.length) return { found: false, count: 0 };
  const shown = els.filter(isShown);
  outlineAll(shown.length ? shown : els, label);
  return { found: true, count: els.length, where: placeOf(els[0]) };
}

/** Scroll the first one into view and outline them all (24 at most). */
function outlineAll(els: Element[], label: string): void {
  els[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
  outline(els.slice(0, 24), label);
}

/** Boxes of the extension's own over the page, following it as it scrolls, gone after 3 seconds. */
function outline(els: Element[], label: string): void {
  document.getElementById(OVERLAY_ID)?.remove();
  const layer = document.createElement('div');
  layer.id = OVERLAY_ID;
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  const boxes = els.map((_, i) => {
    const b = document.createElement('div');
    b.style.cssText = 'position:fixed;box-sizing:border-box;border:2px solid #7c79ff;border-radius:6px;background:rgba(124,121,255,0.10);box-shadow:0 0 0 4px rgba(124,121,255,0.25);transition:opacity .3s;';
    if (i === 0) {
      const tag = document.createElement('span');
      tag.textContent = `DY · ${label || 'campaign'}`;
      tag.style.cssText = 'position:absolute;left:-2px;top:-22px;padding:2px 8px;border-radius:4px 4px 0 0;background:#7c79ff;color:#fff;font:600 11px/16px system-ui,sans-serif;white-space:nowrap;';
      b.appendChild(tag);
    }
    layer.appendChild(b);
    return b;
  });
  (document.body ?? document.documentElement).appendChild(layer);
  const end = Date.now() + OUTLINE_MS;
  const place = () => {
    if (!layer.isConnected) return;
    if (Date.now() > end) {
      layer.remove();
      return;
    }
    els.forEach((el, i) => {
      const r = el.getBoundingClientRect();
      Object.assign(boxes[i].style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
    });
    requestAnimationFrame(place);
  };
  place();
}
