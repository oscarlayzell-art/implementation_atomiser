// Bridge: carries the watcher's notes to the background worker, because code in the page's own
// context can't reach the extension. It runs in Chrome's separate content-script world, and also
// notes the TAM's own clicks so the panel can offer to repeat one as a scripted click.

import { EV_HELLO, EV_NOTE, EV_PING, type ClickTestResult, type ToBridge, type UserClick, type WatcherNote } from '../shared/messages.ts';
import { PageIdScanner } from './page-ids.ts';
import { clickTarget, isShown, labelOf, selectorFor } from './selector.ts';

(() => {
  // One ID per page document, so the background can tell this page's notes from another's.
  const doc = `${Math.round(performance.timeOrigin).toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let batch: WatcherNote[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  function flush(): void {
    timer = undefined;
    if (!batch.length) return;
    const notes = batch;
    batch = [];
    try {
      // The page's clock as the batch leaves: the background compares it with its own on arrival.
      chrome.runtime.sendMessage({ type: 'notes', notes, sentAt: performance.timeOrigin + performance.now(), doc }).catch(() => undefined);
    } catch {
      // The extension was reloaded or removed: this page's bridge has nobody left to talk to.
    }
  }

  function add(n: WatcherNote): void {
    batch.push(n);
    if (timer === undefined) timer = setTimeout(flush, 100);
  }

  document.addEventListener(EV_NOTE, (e) => {
    try {
      add(JSON.parse(String((e as CustomEvent).detail)) as WatcherNote);
    } catch {
      // ignore
    }
  });
  document.addEventListener(EV_PING, () => document.dispatchEvent(new CustomEvent(EV_HELLO)));

  // Tell the watcher we're listening, in case it started first.
  document.dispatchEvent(new CustomEvent(EV_HELLO));
  window.addEventListener('pagehide', flush);

  // DY decision and slot IDs in the page: content a Choose on the customer's server picked.
  const ids = new PageIdScanner((items, how) => {
    for (let i = 0; i < items.length; i += 100) {
      add({ kind: 'dy-ids', t: performance.timeOrigin + performance.now(), url: location.href, data: { source: 'page', how, items: items.slice(i, i + 100) } });
    }
  });
  const safely = (f: () => void) => () => {
    try {
      f();
    } catch {
      // never get in the way of the page
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', safely(() => ids.start('dom-ready')), { once: true });
  else safely(() => ids.start('dom-ready'))();
  // Attributes a page fills in after adding its elements: look once more after the load event.
  window.addEventListener('load', () => setTimeout(safely(() => ids.rescan('load')), 1000), { once: true });

  // The TAM's own clicks (trusted ones only, so a scripted click never records itself).
  window.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted) return;
      try {
        const el = clickTarget(e.target);
        if (!el) return;
        const click: UserClick = { selector: selectorFor(el), tag: el.tagName.toLowerCase(), text: labelOf(el) };
        const dy = ids.clickIds(e.target);
        if (dy) click.dy = dy;
        add({ kind: 'user-click', t: performance.timeOrigin + performance.now(), url: location.href, data: click });
      } catch {
        // never get in the way of the page
      }
    },
    true,
  );

  // The scripted click test: click the element the panel names, as a script would.
  chrome.runtime.onMessage.addListener((msg: ToBridge, _sender, sendResponse: (r: ClickTestResult) => void) => {
    if (msg.type !== 'click-test') return;
    try {
      const el = document.querySelector(msg.selector);
      if (!el) {
        sendResponse({ found: false });
        return;
      }
      const shown = isShown(el);
      (el as HTMLElement).click();
      sendResponse({ found: true, tag: el.tagName.toLowerCase(), text: labelOf(el), shown });
    } catch (e) {
      sendResponse({ found: false, error: String(e) });
    }
  });
})();
