// Bridge: carries the watcher's notes to the background worker, because code in the page's own
// context can't reach the extension. It runs in Chrome's separate content-script world, and also
// notes the TAM's own clicks so the panel can offer to repeat one as a scripted click.

import { EV_HELLO, EV_NOTE, EV_PING, type ClickTestResult, type ShowOnPageResult, type ToBridge, type UserClick, type WatcherNote } from '../shared/messages.ts';
import type { Target } from '../shared/recheck.ts';
import { isChooseUrl } from '../shared/placement.ts';
import { PageIdScanner } from './page-ids.ts';
import { Placer, showSelector } from './placer.ts';
import { acceptConsent, act, fillLogin, findResult, findTarget, loginNoteFor, probe, SIGN_IN_WORDS } from './replay.ts';
import { attrsOf, clickTarget, eventTarget, isLink, isShown, labelOf, queryAllDeep, roleOf, selectorFor } from './selector.ts';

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

  // Where each API campaign shows on the page, from its Choose answer.
  const placer = new Placer((placed) => add({ kind: 'api-placed', t: performance.timeOrigin + performance.now(), url: location.href, data: placed }));

  document.addEventListener(EV_NOTE, (e) => {
    try {
      const n = JSON.parse(String((e as CustomEvent).detail)) as WatcherNote;
      add(n);
      if (n.kind === 'fetch-response' || n.kind === 'xhr-response') {
        const d = n.data as { url?: unknown; body?: unknown; cut?: unknown; status?: unknown } | null;
        if (d && typeof d.url === 'string' && typeof d.body === 'string' && d.cut !== true && isChooseUrl(d.url)) placer.answer(d.body);
      }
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

  const now = () => performance.timeOrigin + performance.now();
  const targetOf = (el: Element): Target => ({ selector: selectorFor(el), tag: el.tagName.toLowerCase(), text: labelOf(el), role: roleOf(el), attrs: attrsOf(el) });

  // A sign-in the TAM sends: the fields to fill next time, never what was typed in them.
  let lastLogin = 0;
  function noteLogin(form: HTMLFormElement | null, button: Element | null): void {
    if (now() - lastLogin < 2000) return;
    const data = loginNoteFor(form, button);
    if (!data) return;
    lastLogin = now();
    add({ kind: 'user-login', t: lastLogin, url: location.href, data });
  }

  /** A click as a 'user-click' note keeps it: what the element is and the DY content it holds. */
  function clickOf(where: EventTarget | null): UserClick | null {
    const el = clickTarget(where);
    if (!el) return null;
    const click: UserClick = { selector: selectorFor(el), tag: el.tagName.toLowerCase(), text: labelOf(el), role: roleOf(el) ?? undefined, attrs: attrsOf(el), link: isLink(el) };
    if (!click.role) delete click.role;
    const dy = ids.clickIds(where);
    if (dy) click.dy = dy;
    return click;
  }

  // The TAM's own clicks (trusted ones only, so a scripted click never records itself).
  window.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted) return;
      try {
        const where = eventTarget(e);
        const el = clickTarget(where);
        const click = clickOf(where);
        if (!el || !click) return;
        add({ kind: 'user-click', t: now(), url: location.href, data: click });
        // A sign-in button on a page with no form: its form submit never fires.
        const form = (el as HTMLButtonElement).form ?? el.closest('form');
        if (!form && SIGN_IN_WORDS.test(click.text) && click.role === 'button') noteLogin(null, el);
      } catch {
        // never get in the way of the page
      }
    },
    true,
  );

  // Choices the TAM makes in a list or a box (a size, a colour): kept with the action they lead to.
  window.addEventListener(
    'change',
    (e) => {
      if (!e.isTrusted) return;
      try {
        const el = eventTarget(e);
        if (el instanceof HTMLSelectElement) {
          const opt = el.selectedOptions[0];
          if (!opt) return;
          add({ kind: 'user-choice', t: now(), url: location.href, data: { target: { ...targetOf(el), option: { value: opt.value.slice(0, 100), label: opt.text.trim().slice(0, 60) } } } });
        } else if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) {
          add({ kind: 'user-choice', t: now(), url: location.href, data: { target: { ...targetOf(el), checked: el.checked } } });
        }
      } catch {
        // never get in the way of the page
      }
    },
    true,
  );

  window.addEventListener(
    'submit',
    (e) => {
      if (!e.isTrusted) return;
      try {
        const form = eventTarget(e);
        if (form instanceof HTMLFormElement) noteLogin(form, (e as SubmitEvent).submitter ?? null);
      } catch {
        // never get in the way of the page
      }
    },
    true,
  );

  // The scripted click test, and a re-check run's steps: only ever when the TAM started them.
  chrome.runtime.onMessage.addListener((msg: ToBridge, _sender, sendResponse: (r: unknown) => void) => {
    if (msg.type === 'rc-find' || msg.type === 'rc-act' || msg.type === 'rc-consent' || msg.type === 'rc-login' || msg.type === 'rc-probe') {
      try {
        if (msg.type === 'rc-find') sendResponse(findResult(msg.target));
        else if (msg.type === 'rc-act') {
          // A QA replay's click stands in for the visitor's: noted as theirs (replayed), so the QA steps
          // and the API page count it. Noted before the click, as a trusted one would be.
          const found = msg.asVisitor ? findTarget(msg.target).el : null;
          const click = found ? clickOf(found) : null;
          const t = now();
          const r = act(msg.target);
          if (r.done && click) add({ kind: 'user-click', t, url: location.href, data: { ...click, replayed: true } });
          sendResponse(r);
        } else if (msg.type === 'rc-consent') sendResponse(acceptConsent());
        else if (msg.type === 'rc-login') {
          // The replay's sign-in, noted as the visitor's: Go-live QA's Login step then knows one was tried.
          if (msg.asVisitor && msg.login.password && msg.submit !== false) {
            const pw = findTarget(msg.login.password).el;
            const form = pw instanceof HTMLInputElement ? pw.form : null;
            noteLogin(form, msg.login.submit ? findTarget(msg.login.submit).el : null);
          }
          // The test login's email as SHA-256 only (never the email), so the identify event's hashed
          // email can be checked against it. Lowercased and trimmed, as DY's own example hashes it.
          if (msg.asVisitor && msg.user.includes('@')) {
            const t = now();
            void crypto.subtle.digest('SHA-256', new TextEncoder().encode(msg.user.trim().toLowerCase())).then((d) => {
              const emailHash = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
              add({ kind: 'test-login', t, url: location.href, data: { emailHash } });
            }).catch(() => undefined);
          }
          sendResponse(fillLogin(msg.login, msg.user, msg.password, msg.submit !== false));
        }
        else sendResponse(probe(msg.consent));
      } catch (e) {
        sendResponse({ error: String(e) });
      }
      return;
    }
    if (msg.type === 'show-on-page') {
      try {
        sendResponse('key' in msg ? placer.show(msg.key, msg.label) : showSelector(msg.selector, msg.label));
      } catch (e) {
        sendResponse({ found: false, error: String(e) } satisfies ShowOnPageResult);
      }
      return;
    }
    if (msg.type !== 'click-test') return;
    try {
      const el = queryAllDeep(msg.selector)[0] ?? null;
      if (!el) {
        sendResponse({ found: false } satisfies ClickTestResult);
        return;
      }
      const shown = isShown(el);
      (el as HTMLElement).click();
      sendResponse({ found: true, tag: el.tagName.toLowerCase(), text: labelOf(el), shown } satisfies ClickTestResult);
    } catch (e) {
      sendResponse({ found: false, error: String(e) } satisfies ClickTestResult);
    }
  });
})();
