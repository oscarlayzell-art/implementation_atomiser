// The panel keeps other tabs' panels in the page, hidden, for when you go back to their tabs, and
// keeps the tab's own panel behind an opened file (0.7.14). The smoke tests look at what's on
// screen: every CSS locator on the panel leaves out what's inside a panel kept hidden (class
// tab-view--kept). It stays a plain CSS selector, so it also works inside filter({ has }).
// From 0.7.40 the slim bar shown once a page scrolls (frame-mini) repeats the title's chip; it is
// left out too, so each locator finds the page's own copy.
const KEPT = ':not(.tab-view--kept *):not(.frame-mini *)';

/** Each selector of a comma list, with the kept panels left out. */
export function notKept(selector) {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(selector.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(selector.slice(from));
  return parts.map((p) => `${p.trim()}${KEPT}`).join(', ');
}

export function onScreen(panel) {
  const locate = panel.locator.bind(panel);
  panel.locator = (selector, options) =>
    typeof selector === 'string' && !/^(html|body)\b|^[a-z-]+=|>>/.test(selector) ? locate(notKept(selector), options) : locate(selector, options);
  return panel;
}
