// DY decision and slot IDs in the page's own HTML and scripts. A Choose on the customer's server
// leaves no request in the browser, but the content it picked often carries its IDs, so the site
// can report clicks on it. Runs in the bridge, which sees the page's DOM but not its scripts. It
// only reads: it never marks or changes an element.

import { findDyIds, findDyIdTokens, mayHoldDyId, type DyId } from '../shared/dyids.ts';
import { placeOf } from './selector.ts';

/** An ID found in the page, with where it was: the element's place and the attribute, or 'script'. */
export interface PageIdItem extends DyId {
  where: string;
  attr: string;
}

/** What a click landed in: the DY IDs of the nearest element around it that holds any. */
export interface ClickIds {
  hashes: string[];
  decisions: string[];
  /** How many distinct IDs that element holds: 1 when the click is on one product or banner. */
  count: number;
  where: string;
  /** The slot clicked, when the content holds exactly one: its whole ID, for the TAM to find in DY's API logs. */
  slot?: { id: string; sku: string | null };
}

const MAX_ITEMS = 600;
const MAX_ELEMENTS = 30_000;
const MAX_SCRIPT = 3 * 1024 * 1024;
const NEW_NODES_MS = 400;
/** Elements whose IDs say nothing about where content sits: the page itself, its head, its scripts. */
const NOT_CONTENT = new Set(['HTML', 'HEAD', 'BODY', 'SCRIPT', 'STYLE', 'LINK', 'META', 'BASE', 'TITLE', 'NOSCRIPT', 'TEMPLATE']);
/** An element naming more decisions than this carries the page's data, not one piece of content. */
const MAX_DECISIONS = 3;
/** IDs beside the click, not around it, count only inside a block this small: a tile, not a page. */
const MAX_BLOCK = 300;

export class PageIdScanner {
  private seen = new Set<string>();
  private holders = new Map<Element, DyId[]>();
  /** Each slot ID's own text, by its fingerprint: read only when a click lands on that one slot. */
  private slotText = new Map<string, string>();
  private scripts = new WeakSet<Element>();
  private pending = new Set<Node>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private observer: MutationObserver | null = null;
  private readonly report: (items: PageIdItem[], how: string) => void;

  constructor(report: (items: PageIdItem[], how: string) => void) {
    this.report = report;
  }

  /** Look through the whole page, then watch what the page adds. */
  start(how: string): void {
    this.scanTree(document.documentElement, how);
    if (this.observer) return;
    this.observer = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n.nodeType === Node.ELEMENT_NODE) this.pending.add(n);
      if (this.pending.size && this.timer === undefined) this.timer = setTimeout(() => this.flush('added'), NEW_NODES_MS);
    });
    this.observer.observe(document, { childList: true, subtree: true });
  }

  /** Look through everything again (attributes the page set after adding its elements). */
  rescan(how: string): void {
    this.scanTree(document.documentElement, how);
  }

  /** The elements added since the last look, each only once even when nested in another. */
  private flush(how: string): void {
    this.timer = undefined;
    const nodes = [...this.pending];
    this.pending.clear();
    const set = new Set(nodes);
    const roots = nodes.filter((n) => {
      if (!n.isConnected) return false;
      for (let p = n.parentNode; p; p = p.parentNode) if (set.has(p)) return false;
      return true;
    });
    const items: PageIdItem[] = [];
    let budget = MAX_ELEMENTS;
    for (const root of roots) budget = this.collect(root as Element, items, budget);
    if (items.length) this.report(items, how);
  }

  private scanTree(root: Element | null, how: string): void {
    if (!root) return;
    const items: PageIdItem[] = [];
    this.collect(root, items, MAX_ELEMENTS);
    if (items.length) this.report(items, how);
  }

  /** Adds the new IDs under root to items; returns the element budget left. */
  private collect(root: Element, items: PageIdItem[], budget: number): number {
    const visit = (el: Element) => {
      for (const attr of Array.from(el.attributes)) {
        const v = attr.value;
        if (v.length < 40 || !mayHoldDyId(v)) continue;
        const tokens = findDyIdTokens(v, 50);
        const found = tokens.map((x) => x.found);
        if (!found.length) continue;
        for (const x of tokens) if (x.found.kind === 'slot' && this.slotText.size < MAX_ITEMS) this.slotText.set(x.found.hash, x.id);
        const had = this.holders.get(el) ?? [];
        const fresh = found.filter((x) => !had.some((y) => y.hash === x.hash));
        if (fresh.length) this.holders.set(el, [...had, ...fresh]);
        this.keep(found, el, attr.name, items);
      }
      if (el instanceof HTMLScriptElement && !el.src && !this.scripts.has(el)) {
        this.scripts.add(el);
        const text = el.textContent ?? '';
        if (text.length <= MAX_SCRIPT && mayHoldDyId(text)) this.keep(findDyIds(text, 200), el, 'script', items);
      }
    };
    visit(root);
    budget--;
    const all = root.getElementsByTagName('*');
    for (let i = 0; i < all.length && budget > 0; i++, budget--) visit(all[i]);
    return budget;
  }

  private keep(found: DyId[], el: Element, attr: string, items: PageIdItem[]): void {
    for (const id of found) {
      if (this.seen.has(id.hash) || this.seen.size >= MAX_ITEMS) continue;
      this.seen.add(id.hash);
      items.push({ ...id, where: placeOf(el), attr });
    }
  }

  /**
   * The DY IDs of the content a click landed in: an element holding them around the click, or
   * beside it in a small block such as a product tile. IDs in the page's data (scripts, the head,
   * an element naming many decisions) say nothing about where the click was, so they never count.
   */
  clickIds(target: EventTarget | null): ClickIds | null {
    if (this.pending.size) {
      clearTimeout(this.timer);
      this.flush('added');
    }
    let el = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    if (!el || !this.holders.size) return null;
    for (const h of [...this.holders.keys()]) if (!h.isConnected) this.holders.delete(h);
    const content = [...this.holders].filter(([h, ids]) => !NOT_CONTENT.has(h.tagName) && !h.closest('head') && new Set(ids.map((x) => x.decision)).size <= MAX_DECISIONS);
    if (!content.length) return null;
    for (let depth = 0; el && depth < 12 && !NOT_CONTENT.has(el.tagName); depth++, el = el.parentElement) {
      const around = el;
      const inside = content.filter(([h]) => around.contains(h));
      if (!inside.length) continue;
      // The nearest block holding IDs is too big to be the content clicked: the click was elsewhere.
      if (!inside.some(([h]) => h === around) && around.getElementsByTagName('*').length > MAX_BLOCK) return null;
      const ids = inside.flatMap(([, v]) => v);
      const hashes = [...new Set(ids.map((x) => x.hash))];
      const slots = [...new Map(ids.filter((x) => x.kind === 'slot').map((x) => [x.hash, x])).values()];
      const text = slots.length === 1 ? this.slotText.get(slots[0].hash) : undefined;
      return {
        hashes: hashes.slice(0, 8),
        decisions: [...new Set(ids.map((x) => x.decision))].slice(0, 8),
        count: hashes.length,
        where: placeOf(around),
        ...(text ? { slot: { id: text, sku: slots[0].sku } } : {}),
      };
    }
    return null;
  }
}
