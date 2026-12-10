// Bridge: carries the watcher's notes to the background worker, because code in the page's own
// context can't reach the extension. It runs in Chrome's separate content-script world.

import { EV_HELLO, EV_NOTE, EV_PING, type ClickTestResult, type ToBridge, type WatcherNote } from '../shared/messages.ts';

(() => {
  let batch: WatcherNote[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  function flush(): void {
    timer = undefined;
    if (!batch.length) return;
    const notes = batch;
    batch = [];
    try {
      chrome.runtime.sendMessage({ type: 'notes', notes }).catch(() => undefined);
    } catch {
      // The extension was reloaded or removed: this page's bridge has nobody left to talk to.
    }
  }

  document.addEventListener(EV_NOTE, (e) => {
    try {
      batch.push(JSON.parse(String((e as CustomEvent).detail)) as WatcherNote);
    } catch {
      return;
    }
    if (timer === undefined) timer = setTimeout(flush, 100);
  });
  document.addEventListener(EV_PING, () => document.dispatchEvent(new CustomEvent(EV_HELLO)));

  // Tell the watcher we're listening, in case it started first.
  document.dispatchEvent(new CustomEvent(EV_HELLO));
  window.addEventListener('pagehide', flush);

  // Spike only: a scripted click on an element the TAM names, to learn whether sites accept it.
  chrome.runtime.onMessage.addListener((msg: ToBridge, _sender, sendResponse: (r: ClickTestResult) => void) => {
    if (msg.type !== 'click-test') return;
    try {
      const el = document.querySelector(msg.selector);
      if (!el) {
        sendResponse({ found: false });
        return;
      }
      (el as HTMLElement).click();
      sendResponse({ found: true, tag: el.tagName.toLowerCase(), text: (el.textContent ?? '').trim().slice(0, 80) });
    } catch (e) {
      sendResponse({ found: false, error: String(e) });
    }
  });
})();
