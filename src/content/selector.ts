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

/** Where a click really landed: inside an open shadow root (such as a consent tool's), not its host. */
export function eventTarget(e: Event): EventTarget | null {
  const path = e.composedPath();
  return path.length ? path[0] : e.target;
}

/** Between a shadow root's host and a selector inside it. */
export const SHADOW = ' >>> ';

/** Every element a selector finds, through open shadow roots where it names them. */
export function queryAllDeep(selector: string): Element[] {
  const parts = selector.split(SHADOW);
  let roots: Array<Document | ShadowRoot> = [document];
  for (let i = 0; i < parts.length; i++) {
    const found: Element[] = [];
    for (const root of roots) {
      try {
        found.push(...Array.from(root.querySelectorAll(parts[i])));
      } catch {
        return [];
      }
    }
    if (i === parts.length - 1) return found;
    roots = found.map((el) => el.shadowRoot).filter((r): r is ShadowRoot => !!r);
  }
  return [];
}

/** The role an element has, given or implied by its tag. */
export function roleOf(el: Element): string | null {
  const given = el.getAttribute('role');
  if (given) return given.split(/\s+/)[0];
  const tag = el.tagName.toLowerCase();
  if (tag === 'button' || tag === 'summary') return 'button';
  if (tag === 'a' && el.hasAttribute('href')) return 'link';
  if (tag === 'select') return 'combobox';
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type;
    if (type === 'radio' || type === 'checkbox') return type;
    if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return 'button';
    return 'textbox';
  }
  return null;
}

/** Attributes that name an element. A value only for buttons, boxes and radio buttons: never what was typed. */
export function attrsOf(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of [...NAMING_ATTRS, 'type', 'role']) {
    const v = el.getAttribute(a);
    if (v && v.length <= 100) out[a] = v;
  }
  if (stableId(el.id) && el.id.length <= 100) out.id = el.id;
  const tag = el.tagName.toLowerCase();
  const type = el.getAttribute('type') ?? '';
  if ((tag === 'button' || (tag === 'input' && ['radio', 'checkbox', 'submit', 'button'].includes(type))) && el.getAttribute('value')) {
    const v = el.getAttribute('value')!;
    if (v.length <= 60) out.value = v;
  }
  return out;
}

/** A link that leaves for another page, rather than a control dressed as a link. */
export function isLink(el: Element): boolean {
  if (el.tagName.toLowerCase() !== 'a') return false;
  const href = el.getAttribute('href') ?? '';
  if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return false;
  try {
    const u = new URL(href, location.href);
    return u.pathname !== location.pathname || u.search !== location.search;
  } catch {
    return false;
  }
}

/** IDs made up at runtime (React's :r1:, long numbers, UUIDs) change between page loads. */
export function stableId(id: string): boolean {
  return !!id && !/^:|\d{4,}|[0-9a-f]{8}-[0-9a-f]{4}/i.test(id);
}

function quote(value: string): string {
  return `"${value.replace(/["\\]/g, '\\$&')}"`;
}

function uniqueFor(selector: string, el: Element, root: Document | ShadowRoot = document): boolean {
  try {
    const found = root.querySelectorAll(selector);
    return found.length === 1 && found[0] === el;
  } catch {
    return false;
  }
}

/** A CSS selector that finds this element and nothing else, or null. Inside a shadow root: its host's, then >>>. */
export function selectorFor(el: Element): string | null {
  const root = el.getRootNode();
  if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot) {
    const host = selectorFor(root.host);
    const inner = selectorIn(el, root);
    return host && inner ? `${host}${SHADOW}${inner}` : null;
  }
  return selectorIn(el, document);
}

function selectorIn(el: Element, root: Document | ShadowRoot): string | null {
  const uniqueFor_ = (s: string, x: Element) => uniqueFor(s, x, root);
  const tag = el.tagName.toLowerCase();
  if (stableId(el.id)) {
    const s = `#${CSS.escape(el.id)}`;
    if (uniqueFor_(s, el)) return s;
  }
  for (const attr of NAMING_ATTRS) {
    const v = el.getAttribute(attr);
    if (!v || v.length > 100) continue;
    const s = `${tag}[${attr}=${quote(v)}]`;
    if (uniqueFor_(s, el)) return s;
  }
  // A path of nth-of-type steps, from the nearest ancestor with a stable ID (or the body).
  const steps: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement && steps.length < 25) {
    if (cur !== el && stableId(cur.id) && uniqueFor_(`#${CSS.escape(cur.id)}`, cur)) {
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
  return s && uniqueFor_(s, el) ? s : null;
}

/** The element's visible label, cut short. Never the text typed into a field. */
export function labelOf(el: Element): string {
  let text = '';
  if (el instanceof HTMLInputElement) {
    text = ['submit', 'button', 'reset'].includes(el.type) ? el.value : '';
  } else if (!(el instanceof HTMLTextAreaElement) && !(el instanceof HTMLSelectElement)) {
    text = textOutsideCode(el);
  }
  if (!text.trim()) text = el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.getAttribute('alt') ?? '';
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/** An element's text without what sits in its <style>, <script>, <noscript> or <template>. */
function textOutsideCode(el: Element): string {
  const skip = new Set(['STYLE', 'SCRIPT', 'NOSCRIPT', 'TEMPLATE']);
  let out = '';
  const walk = (node: Node) => {
    for (let n = node.firstChild; n && out.length < 400; n = n.nextSibling) {
      if (n.nodeType === 3) out += ` ${(n as Text).data}`;
      else if (n.nodeType === 1 && !skip.has((n as Element).tagName)) walk(n);
    }
  };
  walk(el);
  return out;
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
