// Finding a clicked element again: the TAM clicks something on the page, and the panel offers
// to repeat that click as a scripted one. Runs in the bridge, which sees the page's DOM.

/** What counts as the thing clicked, when the click lands on an icon or a span inside it. */
const INTERACTIVE = [
  'a[href]', 'button', 'input', 'select', 'textarea', 'label', 'summary',
  '[role="button"]', '[role="link"]', '[role="tab"]', '[role="menuitem"]', '[role="option"]',
  '[role="checkbox"]', '[role="radio"]', '[onclick]',
  '[data-testid]', '[data-test]', '[data-test-id]', '[data-qa]', '[data-cy]',
].join(', ');

/** Attributes that usually name an element on purpose, tried in this order. */
const NAMING_ATTRS = ['data-testid', 'data-test', 'data-test-id', 'data-qa', 'data-cy', 'name', 'aria-label', 'title'];

export function clickTarget(target: EventTarget | null): Element | null {
  const el = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  if (!el) return null;
  return el.closest(INTERACTIVE) ?? el;
}

/** IDs made up at runtime (React's :r1:, long numbers, UUIDs) change between page loads. */
export function stableId(id: string): boolean {
  return !!id && !/^:|\d{4,}|[0-9a-f]{8}-[0-9a-f]{4}/i.test(id);
}

function quote(value: string): string {
  return `"${value.replace(/["\\]/g, '\\$&')}"`;
}

function uniqueFor(selector: string, el: Element): boolean {
  try {
    const found = document.querySelectorAll(selector);
    return found.length === 1 && found[0] === el;
  } catch {
    return false;
  }
}

/** A CSS selector that finds this element and nothing else, or null. */
export function selectorFor(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  if (stableId(el.id)) {
    const s = `#${CSS.escape(el.id)}`;
    if (uniqueFor(s, el)) return s;
  }
  for (const attr of NAMING_ATTRS) {
    const v = el.getAttribute(attr);
    if (!v || v.length > 100) continue;
    const s = `${tag}[${attr}=${quote(v)}]`;
    if (uniqueFor(s, el)) return s;
  }
  // A path of nth-of-type steps, from the nearest ancestor with a stable ID (or the body).
  const steps: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement && steps.length < 25) {
    if (cur !== el && stableId(cur.id) && uniqueFor(`#${CSS.escape(cur.id)}`, cur)) {
      steps.unshift(`#${CSS.escape(cur.id)}`);
      break;
    }
    const t = cur.tagName.toLowerCase();
    const parent: Element | null = cur.parentElement;
    if (!parent) {
      steps.unshift(t);
      break;
    }
    const name = cur.tagName;
    const same = Array.from(parent.children).filter((c) => c.tagName === name);
    steps.unshift(same.length > 1 ? `${t}:nth-of-type(${same.indexOf(cur) + 1})` : t);
    cur = parent;
  }
  const s = steps.join(' > ');
  return s && uniqueFor(s, el) ? s : null;
}

/** The element's visible label, cut short. Never the text typed into a field. */
export function labelOf(el: Element): string {
  let text = '';
  if (el instanceof HTMLInputElement) {
    text = ['submit', 'button', 'reset'].includes(el.type) ? el.value : '';
  } else if (!(el instanceof HTMLTextAreaElement) && !(el instanceof HTMLSelectElement)) {
    text = el.textContent ?? '';
  }
  if (!text.trim()) text = el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.getAttribute('alt') ?? '';
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/** Whether the element takes up space on the page; a hidden one may ignore a scripted click. */
export function isShown(el: Element): boolean {
  return el.getClientRects().length > 0;
}

/** An element in a few words: its tag and first class, such as div.product-card. */
function brief(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] ?? '' : '';
  return cls ? `${tag}.${cls.slice(0, 40)}` : tag;
}

/** Where an element sits, for reading rather than finding again: "#recs … div.product-card". */
export function placeOf(el: Element): string {
  if (stableId(el.id)) return `#${el.id.slice(0, 60)}`;
  let cur = el.parentElement;
  for (let depth = 0; cur && depth < 40; depth++, cur = cur.parentElement) {
    if (stableId(cur.id)) return `#${cur.id.slice(0, 60)} … ${brief(el)}`;
  }
  return brief(el);
}
