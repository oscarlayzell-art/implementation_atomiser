// Page watcher. Runs in the page's own context, before any page script, only on sites the TAM
// allowed. It notes when the context, consent and each DY script arrive, and watches fetch, XHR,
// sendBeacon and cookie writes. It changes nothing the page sees: every hook passes straight
// through to the original, and nothing here may throw into the page.

import { keepForDy } from '../checks/csp.ts';
import { isApiUrl, MAX_API_RESPONSE } from '../shared/api.ts';
import type { CampaignsNote, PageCampaign } from '../shared/campaigns.ts';
import { CookieFilter, parseCookieWrite } from '../shared/cookies.ts';
import { activeConsentOf, DY_HOSTS, isDyHost, isDyName } from '../shared/dy.ts';
import { findDyIds, mayHoldDyId } from '../shared/dyids.ts';
import { hash53 } from '../shared/hash.ts';
import { CHANNEL, EV_HELLO, EV_NOTE, EV_PING, type WatcherNote } from '../shared/messages.ts';
import { siteOf } from '../shared/site.ts';

(() => {
  const w = window as unknown as Record<string, unknown>;
  if (w[CHANNEL]) return;
  try {
    Object.defineProperty(window, CHANNEL, { value: true });
  } catch {
    return;
  }

  const MAX_RESPONSE = 32 * 1024;
  const timeOrigin = performance.timeOrigin;
  const now = (): number => timeOrigin + performance.now();
  /** Which DY cookie writes get a note. A new page on a single-page site resets it. */
  const cookieFilter = new CookieFilter();

  // ---- Sending notes to the bridge, which may start after this script. ----------------------
  const queue: WatcherNote[] = [];
  let bridgeReady = false;

  function clone(value: unknown): unknown {
    try {
      return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    } catch {
      return String(value);
    }
  }

  // Keep our own references, in case the page replaces these later.
  const dispatch = EventTarget.prototype.dispatchEvent;
  const Custom = CustomEvent;
  const stringify = JSON.stringify;
  function send(note: WatcherNote): void {
    try {
      dispatch.call(document, new Custom(EV_NOTE, { detail: stringify(note) }));
    } catch {
      // never throw into the page
    }
  }

  function note(kind: string, data: unknown): void {
    const n: WatcherNote = { kind, t: now(), url: location.href, data: clone(data) };
    if (bridgeReady) send(n);
    else queue.push(n);
  }

  document.addEventListener(EV_HELLO, () => {
    bridgeReady = true;
    for (const n of queue.splice(0)) send(n);
  });
  dispatch.call(document, new Custom(EV_PING));

  // Chrome can load a page out of sight, ahead of a click (prerender): say so, and when it is shown.
  const ahead = (document as Document & { prerendering?: boolean }).prerendering === true;
  note('start', { timeOrigin, readyState: document.readyState, referrer: document.referrer, ...(ahead ? { prerendering: true } : {}) });
  if (ahead) document.addEventListener('prerenderingchange', () => note('shown', {}), { once: true });

  /** Where a write came from: the first script URLs on the stack that aren't this watcher. */
  function callers(): string[] {
    const stack = new Error().stack ?? '';
    const urls = stack.match(/(https?:\/\/[^\s)]+?):\d+:\d+/g) ?? [];
    return urls.filter((u) => !u.startsWith('chrome-extension://')).slice(0, 3);
  }

  // ---- DY object, context and consent ---------------------------------------------------------
  /** The script running now: inline (src null) or its URL, and whether it sits in <head>. */
  function runningScript(): { src: string | null; inHead: boolean } | null {
    const el = document.currentScript;
    if (!(el instanceof HTMLScriptElement)) return null;
    return { src: el.src || null, inHead: el.parentNode === document.head };
  }

  /** The page's own script that first set the context, and the consent, for the head map. */
  const firstSetBy: { context?: Element; consent?: Element } = {};
  function remember(kind: string): void {
    const el = document.currentScript;
    if (!el || (kind !== 'context' && kind !== 'consent')) return;
    if (el instanceof HTMLScriptElement && el.src && dyUrl(el.src)) return;
    firstSetBy[kind] ??= el;
  }

  /** The last value noted for the context and the consent, as JSON: the poll compares with it. */
  const lastSeen: Record<string, string> = {};
  function seen(kind: string, value: unknown): void {
    try {
      lastSeen[kind] = stringify(value ?? null);
    } catch {
      // Not comparable: the poll notes the next value it reads.
    }
  }

  function watchProp(obj: Record<string, unknown>, prop: string, kind: string): void {
    const d = Object.getOwnPropertyDescriptor(obj, prop);
    if (d && !d.configurable) return;
    let value: unknown = d ? (d.get ? d.get.call(obj) : d.value) : undefined;
    if (value !== undefined) {
      // Set together with the DY object: the script creating DY set this too.
      note(kind, { value, how: 'already set', by: callers(), script: runningScript() });
      seen(kind, value);
      remember(kind);
      if (kind === 'consent') watchAccepted(value);
    }
    try {
      Object.defineProperty(obj, prop, {
        configurable: true,
        enumerable: true,
        get: () => value,
        set: (v: unknown) => {
          value = v;
          note(kind, { value: v, by: callers(), script: runningScript() });
          seen(kind, v);
          remember(kind);
          if (kind === 'consent') watchAccepted(v);
        },
      });
    } catch {
      // Leave the object as it was.
    }
  }

  // A consent tool can change the value in place (DY.userActiveConsent.accepted = true) once it
  // has read the visitor's stored choice. Note that at once, with who did it.
  const watchedConsent = new WeakSet<object>();
  function watchAccepted(obj: unknown): void {
    if (!obj || typeof obj !== 'object' || watchedConsent.has(obj)) return;
    watchedConsent.add(obj);
    const o = obj as Record<string, unknown>;
    const d = Object.getOwnPropertyDescriptor(o, 'accepted');
    // Only a plain, writable value: leave locked objects and the page's own accessors alone.
    if (!d || !d.configurable || !d.writable || !('value' in d)) return;
    let value: unknown = d.value;
    try {
      Object.defineProperty(o, 'accepted', {
        configurable: true,
        enumerable: d.enumerable,
        get: () => value,
        set: (v: unknown) => {
          const before = value;
          value = v;
          if (v === before) return;
          const now = { ...o };
          note('consent-changed', { value: now, how: 'in place', by: callers(), script: runningScript() });
          seen('consent', now);
        },
      });
    } catch {
      // Leave the object as it was.
    }
  }

  // An older way to change consent after the page loads. If DY's script has it, note each call;
  // the call passes straight through.
  let dyoConsentFn: unknown = null;
  function wrapDyoConsent(): void {
    const ac = (w.DYO as Record<string, unknown> | undefined)?.ActiveConsent as Record<string, unknown> | undefined;
    const fn = ac?.updateConsentAcceptedStatus;
    if (!ac || typeof fn !== 'function' || fn === dyoConsentFn) return;
    const original = fn as (...args: unknown[]) => unknown;
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      note('consent-changed', { value: { accepted: args[0] }, how: 'DYO.ActiveConsent.updateConsentAcceptedStatus', by: callers(), script: runningScript() });
      return original.apply(this, args);
    };
    try {
      ac.updateConsentAcceptedStatus = wrapper;
    } catch {
      // Read-only: leave it.
    }
    dyoConsentFn = ac.updateConsentAcceptedStatus;
  }

  const instrumented = new WeakSet<object>();
  function instrumentDY(obj: unknown): void {
    if (!obj || typeof obj !== 'object' || instrumented.has(obj)) return;
    instrumented.add(obj);
    const o = obj as Record<string, unknown>;
    watchProp(o, 'recommendationContext', 'context');
    watchProp(o, 'userActiveConsent', 'consent');
  }

  try {
    const d = Object.getOwnPropertyDescriptor(window, 'DY');
    if (!d || d.configurable) {
      let dy: unknown = d ? (d.get ? d.get.call(window) : d.value) : undefined;
      if (dy !== undefined) {
        note('dy-object', { how: 'already set' });
        instrumentDY(dy);
      }
      Object.defineProperty(window, 'DY', {
        configurable: true,
        enumerable: true,
        get: () => dy,
        set: (v: unknown) => {
          // DY's script assigns the same object again hundreds of times a page: only a new
          // object is news.
          if (v === dy) return;
          const how = dy === undefined ? 'created' : 'replaced';
          dy = v;
          note('dy-object', { how, by: callers() });
          instrumentDY(v);
        },
      });
    }
  } catch {
    // Fall back to polling below.
  }

  // Values can also change where no setter sees them: in place, or after DY's script replaces the
  // property with its own. Compare often while the page loads, when consent tools and DY's script
  // set them, then every half second. A change found this way happened after the last look.
  const startInterval = window.setInterval.bind(window);
  const stopInterval = window.clearInterval.bind(window);
  let lastPollT = now();
  function poll(): void {
    try {
      const dy = w.DY as Record<string, unknown> | undefined;
      const values: Array<[string, unknown]> = [['context', dy?.recommendationContext], ['consent', dy?.userActiveConsent]];
      for (const [kind, value] of values) {
        const text = stringify(value ?? null);
        if (kind in lastSeen && text !== lastSeen[kind]) note(`${kind}-changed`, { value, how: 'seen', since: lastPollT });
        lastSeen[kind] = text;
        if (kind === 'consent') watchAccepted(value);
      }
      wrapDyoConsent();
    } catch {
      // ignore
    }
    lastPollT = now();
  }
  let fastPolls = 0;
  const fast = startInterval(() => {
    poll();
    if (++fastPolls >= 50) {
      stopInterval(fast);
      startInterval(poll, 500);
    }
  }, 100);

  // ---- Who adds DY's script tags ------------------------------------------------------------
  // Tags in the page's HTML are added by the parser. A tag manager adds them from script, through
  // one of these DOM methods: note who called it. Every call passes straight through.
  const insertedBy = new WeakMap<Node, string[]>();
  function wrapInsert(proto: object, name: string): void {
    const target = proto as Record<string, unknown>;
    const original = target[name];
    if (typeof original !== 'function') return;
    target[name] = function (this: unknown, ...args: unknown[]) {
      try {
        for (const n of args) {
          if (n instanceof HTMLScriptElement && n.src && dyUrl(n.src)) insertedBy.set(n, callers());
        }
      } catch {
        // never get in the page's way
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
  }
  wrapInsert(Node.prototype, 'appendChild');
  wrapInsert(Node.prototype, 'insertBefore');
  wrapInsert(Node.prototype, 'replaceChild');
  for (const name of ['append', 'prepend', 'before', 'after', 'replaceWith', 'insertAdjacentElement']) wrapInsert(Element.prototype, name);

  // document.write puts tags through the parser, so they look like the page's own: note who wrote
  // tags for DY's hosts, and match them to the tags by their path.
  const written: Array<{ html: string; by: string[] }> = [];
  for (const name of ['write', 'writeln']) {
    const proto = Document.prototype as unknown as Record<string, unknown>;
    const original = proto[name];
    if (typeof original !== 'function') continue;
    proto[name] = function (this: unknown, ...args: unknown[]) {
      try {
        const html = args.join('');
        if (/dynamicyield\.com|dy-api\./i.test(html) && written.length < 20) written.push({ html, by: callers() });
      } catch {
        // never get in the page's way
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
  }
  function writtenBy(src: string): string[] | null {
    try {
      const path = new URL(src).pathname;
      return written.find((w) => w.html.includes(path))?.by ?? null;
    } catch {
      return null;
    }
  }

  // ---- Script tags, preconnects and their timing ---------------------------------------------
  function dyUrl(url: string): boolean {
    try {
      return isDyHost(new URL(url, location.href).hostname);
    } catch {
      return false;
    }
  }

  /**
   * DY's objects as they stand: whether DY and DYO exist, DY's keys and DY's other globals (names
   * only); with them, for the validation ticket, whether the section has Active Cookie Consent on
   * (DYO.sectionFeatures.ACTIVE_CONSENT), the country DY placed the visit in, and DY's language.
   */
  function objectsNow(): { hasDY: boolean; hasDYO: boolean; dyKeys: string[]; globals: string[]; activeConsent?: boolean; geo?: string; userLang?: string } {
    const dy = w.DY as Record<string, unknown> | undefined;
    const out: ReturnType<typeof objectsNow> = { hasDY: !!dy, hasDYO: !!w.DYO, dyKeys: dy ? Object.keys(dy).slice(0, 40) : [], globals: globalNames() };
    try {
      const features = (w.DYO as { sectionFeatures?: Record<string, unknown> } | undefined)?.sectionFeatures;
      const on = features && typeof features === 'object' ? activeConsentOf(features.ACTIVE_CONSENT) : null;
      if (on !== null) out.activeConsent = on;
      // The country only, never the city or coordinates.
      if (dy && typeof dy.geoCode === 'string') out.geo = dy.geoCode.slice(0, 8);
      if (dy && typeof dy.userLang === 'string') out.userLang = dy.userLang.slice(0, 20);
    } catch {
      // nothing to add
    }
    return out;
  }
  // A tag manager can add DY's scripts after the page's load event, when the look at load comes too
  // early: look again shortly after each of DY's two scripts runs (soon, as a visitor can leave fast).
  let objectsTimer = 0;
  function objectsLater(): void {
    window.clearTimeout(objectsTimer);
    objectsTimer = window.setTimeout(() => note('objects', objectsNow()), 250);
  }

  function inspectNode(node: Node): void {
    if (node instanceof HTMLScriptElement) {
      if (!node.src || !dyUrl(node.src)) return;
      const head = document.head;
      note('script-tag', {
        src: node.src,
        async: node.async,
        defer: node.defer,
        asyncAttr: node.hasAttribute('async'),
        deferAttr: node.hasAttribute('defer'),
        type: node.type,
        inHead: !!head && node.parentNode === head,
        headIndex: head ? Array.prototype.indexOf.call(head.children, node) : -1,
        headCount: head ? head.children.length : 0,
        // Added by another script (such as a tag manager), or null when the page's HTML had it.
        insertedBy: insertedBy.get(node) ?? writtenBy(node.src),
      });
      node.addEventListener('load', () => {
        note('script-load', { src: node.src });
        if (/\/api_(dynamic|static)\.js(\?|#|$)/.test(node.src)) objectsLater();
      });
      node.addEventListener('error', () => note('script-error', { src: node.src }));
    } else if (node instanceof HTMLLinkElement) {
      const rel = (node.rel || '').toLowerCase();
      if ((rel.includes('preconnect') || rel.includes('dns-prefetch') || rel.includes('preload')) && dyUrl(node.href)) {
        note('link', { rel, href: node.href, inHead: node.parentNode === document.head });
      }
    }
  }

  new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) inspectNode(n);
  }).observe(document, { childList: true, subtree: true });

  /**
   * One letter for each child of <head>, so the Setup page can tell what comes before DY's scripts:
   * D DY script, P DY preconnect, C sets the context, K sets the consent, s blocking script,
   * a async or deferred script, i inline script, c stylesheet, l other link, y style, m meta,
   * t title, b base, o anything else.
   */
  function kindOf(el: Element): string {
    if (el === firstSetBy.context) return 'C';
    if (el === firstSetBy.consent) return 'K';
    if (el instanceof HTMLScriptElement) {
      const type = (el.type || '').toLowerCase();
      if (type && type !== 'module' && !/(java|ecma)script/.test(type)) return 'o';
      if (el.src) return dyUrl(el.src) ? 'D' : el.async || el.defer || type === 'module' ? 'a' : 's';
      return type === 'module' ? 'a' : 'i';
    }
    if (el instanceof HTMLLinkElement) {
      if (el.href && dyUrl(el.href)) return 'P';
      return /(^|\s)stylesheet(\s|$)/i.test(el.rel) ? 'c' : 'l';
    }
    if (el instanceof HTMLStyleElement) return 'y';
    if (el instanceof HTMLMetaElement) return 'm';
    if (el instanceof HTMLTitleElement) return 't';
    if (el instanceof HTMLBaseElement) return 'b';
    return 'o';
  }

  /** Where DY's tags, the preconnects and the context sit in the finished <head>. */
  function headMap(): unknown {
    const head = document.head;
    if (!head) return null;
    const kids = Array.prototype.slice.call(head.children) as Element[];
    const dy: Array<{ src: string; index: number }> = [];
    const links: Array<{ rel: string; href: string; index: number }> = [];
    kids.forEach((el, index) => {
      if (el instanceof HTMLScriptElement && el.src && dyUrl(el.src)) dy.push({ src: el.src, index });
      else if (el instanceof HTMLLinkElement && el.href && dyUrl(el.href)) links.push({ rel: (el.rel || '').toLowerCase(), href: el.href, index });
    });
    const at = (el?: Element): number | null => (el ? kids.indexOf(el) : null);
    const kinds = kids.length <= 400 ? kids.map(kindOf).join('') : undefined;
    return { count: kids.length, dy, links, context: at(firstSetBy.context), consent: at(firstSetBy.consent), kinds };
  }

  const KNOWN_HOSTS: ReadonlySet<string> = new Set(DY_HOSTS);
  function knownHost(url: string): boolean {
    try {
      return KNOWN_HOSTS.has(new URL(url, location.href).hostname);
    } catch {
      return false;
    }
  }

  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as PerformanceResourceTiming[]) {
        if (!dyUrl(e.name)) continue;
        // Chrome's request log already has every call to a known DY host, except scripts the
        // browser served from its memory cache. Timing is kept for those and for unknown hosts.
        if (knownHost(e.name) && e.initiatorType !== 'script') continue;
        note('resource', {
          url: e.name,
          initiatorType: e.initiatorType,
          startTime: Math.round(e.startTime),
          responseEnd: Math.round(e.responseEnd),
          duration: Math.round(e.duration * 10) / 10,
          transferSize: e.transferSize,
          encodedBodySize: e.encodedBodySize,
          decodedBodySize: e.decodedBodySize,
        });
      }
    }).observe({ type: 'resource', buffered: true });
  } catch {
    // Older Chrome: timings come from webRequest instead.
  }

  /** The breadcrumb's names from the page's structured data (BreadcrumbList), else its breadcrumb nav. */
  function breadcrumb(): string[] {
    const clean = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const fromLd = (v: unknown, depth: number): string[] | null => {
      if (!v || typeof v !== 'object' || depth > 4) return null;
      if (Array.isArray(v)) {
        for (const x of v) {
          const found = fromLd(x, depth + 1);
          if (found) return found;
        }
        return null;
      }
      const o = v as Record<string, unknown>;
      const type = o['@type'];
      if ((type === 'BreadcrumbList' || (Array.isArray(type) && type.includes('BreadcrumbList'))) && Array.isArray(o.itemListElement)) {
        const items = (o.itemListElement as Array<Record<string, unknown>>)
          .filter((x) => x && typeof x === 'object')
          .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
          .map((x) => clean(x.name ?? (x.item && typeof x.item === 'object' ? (x.item as Record<string, unknown>).name : '')))
          .filter(Boolean);
        return items.length ? items.slice(0, 12) : null;
      }
      return fromLd(o['@graph'], depth + 1);
    };
    try {
      const blocks = Array.prototype.slice.call(document.querySelectorAll('script[type="application/ld+json"]'), 0, 20) as HTMLScriptElement[];
      for (const el of blocks) {
        try {
          const found = fromLd(JSON.parse(el.textContent || ''), 0);
          if (found) return found;
        } catch {
          // Not valid JSON: try the next block.
        }
      }
      const nav = document.querySelector('nav[aria-label*="breadcrumb" i], [class*="breadcrumb" i], [id*="breadcrumb" i]');
      if (!nav) return [];
      const parts = Array.prototype.slice.call(nav.querySelectorAll('li'), 0, 12) as Element[];
      const nodes = parts.length ? parts : (Array.prototype.slice.call(nav.querySelectorAll('a'), 0, 12) as Element[]);
      return nodes.map((el) => clean(el.textContent)).filter((x) => x && !/^[>/›»|]+$/.test(x));
    } catch {
      return [];
    }
  }

  /** The page's own facts, shown for reference only: <html lang>, the breadcrumb, the other languages it lists. */
  function pageFacts(): { lang: string; breadcrumb: string[]; csp?: string[]; hreflang?: string[] } {
    let lang = '';
    let csp: string[] = [];
    let hreflang: string[] = [];
    try {
      lang = (document.documentElement.getAttribute('lang') || '').slice(0, 20);
      hreflang = [...new Set([...document.querySelectorAll('link[rel="alternate"][hreflang]')].map((l) => (l.getAttribute('hreflang') || '').slice(0, 20)).filter(Boolean))].slice(0, 40);
      // A policy can also come in a <meta> tag, which the headers don't show.
      csp = [...document.querySelectorAll('meta[http-equiv]')]
        .filter((m) => (m.getAttribute('http-equiv') || '').toLowerCase() === 'content-security-policy')
        .flatMap((m) => keepForDy(m.getAttribute('content') || ''))
        .slice(0, 4);
    } catch {
      // nothing to add
    }
    return { lang, breadcrumb: breadcrumb(), ...(csp.length ? { csp } : {}), ...(hreflang.length ? { hreflang } : {}) };
  }

  document.addEventListener('DOMContentLoaded', () => note('dom-ready', { head: headMap(), page: pageFacts() }), { once: true });

  /** DY's IDs kept in local storage as well as in cookies, to compare with them. */
  function localIds(): Record<string, string> {
    const out: Record<string, string> = {};
    try {
      for (const name of ['_dyid', '_dyid_server']) {
        const v = localStorage.getItem(name);
        if (v !== null) out[name] = v.slice(0, 200);
      }
    } catch {
      // Storage blocked: nothing to add.
    }
    return out;
  }

  /** The page's own globals whose names start with DY or dy, such as DYO. */
  function globalNames(): string[] {
    try {
      return Object.keys(window).filter((k) => /^_?dy/i.test(k) && k !== 'DY').slice(0, 30);
    } catch {
      return [];
    }
  }

  /** DY's keys in the page's storage (names only). */
  function storageKeys(get: () => Storage): string[] {
    try {
      return Object.keys(get()).filter(isDyName).slice(0, 50);
    } catch {
      return [];
    }
  }
  /**
   * What DY keeps of the visitor's experiment selections and attribution (dy.dev: Cookies and Local
   * Storage). Its format isn't documented, so it is kept as stored, cut at 8 KB.
   */
  const EXPS_KEYS = ['_dyexps', '_dy_att_exps', 'dyexps', 'dy_att_exps'];
  function expsValues(): Record<string, string> {
    const out: Record<string, string> = {};
    try {
      for (const name of EXPS_KEYS) {
        const v = localStorage.getItem(name);
        if (v !== null) out[name] = v.slice(0, 8192);
      }
    } catch {
      // Storage blocked: nothing to add.
    }
    return out;
  }
  /**
   * What DY keeps to send again after a request failed (_dyrc, _dybatch): its size, and how many
   * items when it is JSON. The values hold the visitor's engagements, so only their size is kept.
   */
  function retryKept(): Record<string, { bytes: number; items: number | null }> {
    const out: Record<string, { bytes: number; items: number | null }> = {};
    try {
      for (const name of ['_dyrc', '_dybatch']) {
        const v = localStorage.getItem(name);
        if (v === null) continue;
        let items: number | null = null;
        try {
          const p: unknown = JSON.parse(v);
          items = Array.isArray(p) ? p.length : p && typeof p === 'object' ? Object.keys(p).length : null;
        } catch {
          // Not JSON: its size is enough.
        }
        out[name] = { bytes: v.length, items };
      }
    } catch {
      // Storage blocked: nothing to add.
    }
    return out;
  }
  const storageNow = () => ({ local: storageKeys(() => localStorage), session: storageKeys(() => sessionStorage), ids: localIds(), exps: expsValues(), retry: retryKept() });
  // ---- The campaigns DY's script ran, by name ------------------------------------------------
  // DY's own debugging calls (its troubleshooting article runs them in the console): which campaigns
  // ran, with their names, and which DY put on the page. Read only, once the page has settled.
  const dec = (v: unknown): string | null => {
    if (typeof v === 'number') return String(v);
    if (typeof v !== 'string' || !v) return null;
    try {
      return decodeURIComponent(v).slice(0, 300);
    } catch {
      return v.slice(0, 300);
    }
  };
  const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' ? (v as Record<string, unknown>) : null);
  function campaignsNow(): CampaignsNote | null {
    try {
      const dyo = rec(w.DYO);
      if (!dyo || typeof dyo.getUserObjectsAndVariations !== 'function') return null;
      const ran: unknown = (dyo.getUserObjectsAndVariations as () => unknown).call(dyo);
      if (!Array.isArray(ran)) return null;
      let shown: Record<string, unknown> = {};
      try {
        if (typeof dyo.getRenderedObjectsOnPage === 'function') shown = rec((dyo.getRenderedObjectsOnPage as () => unknown).call(dyo)) ?? {};
      } catch {
        // Older scripts: nothing known of what was put on the page.
      }
      const exps = rec(w.DYExps);
      const otags = rec(exps?.otags) ?? {};
      const oexps = rec(exps?.oexps) ?? {};
      // DY names each experiment _dy_smart_object_<experience ID>: the link from an experience to
      // the experiment ID its impression beacons report.
      const byExperience = new Map<string, string>();
      for (const [k, v] of Object.entries(oexps)) {
        const m = /^_dy_smart_object_(\d+)$/.exec(String(rec(v)?.name ?? ''));
        if (m) byExperience.set(m[1], k);
      }
      const out: PageCampaign[] = [];
      const seenIds = new Set<string>();
      const add = (id: string, c: Record<string, unknown> | null): void => {
        if (seenIds.has(id) || out.length >= 60) return;
        seenIds.add(id);
        const so = rec(rec(shown[id])?.so);
        const experienceId = dec(c?.conditionId) ?? dec(so?.id);
        const experiment = dec(so?.experiment) ?? (experienceId ? byExperience.get(experienceId) ?? null : null);
        const variationIds = (Array.isArray(c?.variationIds) ? c.variationIds : []).map((x) => dec(x)).filter((x): x is string => !!x).slice(0, 20);
        // The beacons report each variation by its ID in DY's configuration, which names it by DYO's ID.
        const configured = Object.values(rec(rec(experiment ? oexps[experiment] : null)?.variations) ?? {}).map(rec);
        const served = variationIds.map((v) => configured.find((x) => String(x?.name) === v) ?? null);
        const weights = served.map((x) => x?.weight).filter((x): x is number => typeof x === 'number');
        const embed = rec(rec(otags[id])?.embedOptions);
        const selector = embed && embed.enabled !== false ? dec(embed.selector) : null;
        let found: boolean | null = null;
        if (selector) {
          try {
            found = document.querySelector(selector) !== null;
          } catch {
            found = null;
          }
        }
        out.push({
          id,
          name: dec(c?.objectName) ?? dec(rec(shown[id])?.name) ?? dec(rec(otags[id])?.name) ?? `Campaign ${id}`,
          experience: dec(c?.conditionName) ?? dec(so?.name),
          experienceId,
          type: dec(c?.objectType),
          variations: (Array.isArray(c?.variations) ? c.variations : []).map((x) => dec(x)).filter((x): x is string => !!x).slice(0, 20),
          variationIds,
          experiment,
          beaconVariations: served.map((x) => dec(x?.id)).filter((x): x is string => !!x),
          weight: weights.length ? weights.reduce((a, b) => a + b, 0) : null,
          selector,
          place: embed ? dec(embed.replaceOption) : null,
          found,
          rendered: id in shown,
        });
      };
      for (const c of ran) {
        const r = rec(c);
        const id = dec(r?.objectId);
        if (id) add(id, r);
      }
      for (const id of Object.keys(shown)) add(id, null);
      return { campaigns: out };
    } catch {
      return null;
    }
  }
  let lastCampaigns = '';
  const campaignTimers: number[] = [];
  /** Note the campaigns soon after the page settles, and again for ones that wait for a trigger. */
  function campaignsLater(): void {
    for (const t of campaignTimers.splice(0)) window.clearTimeout(t);
    for (const ms of [1500, 6000]) {
      campaignTimers.push(window.setTimeout(() => {
        const c = campaignsNow();
        if (!c) return;
        const text = stringify(c);
        if (text === lastCampaigns) return;
        lastCampaigns = text;
        note('campaigns', c);
      }, ms));
    }
  }

  window.addEventListener('load', () => {
    poll();
    // DY and DYO as they stand at load, with DY's other globals by name only (such as DYO).
    note('load', { ...objectsNow(), storage: storageNow() });
    // DY's script may store more once the page has loaded: look again a little later.
    window.setTimeout(() => note('storage', { storage: storageNow() }), 2000);
    campaignsLater();
  }, { once: true });

  // ---- URL changes on single-page sites ------------------------------------------------------
  let lastPath = location.pathname;
  function urlChanged(how: string): void {
    note('url-change', { how, url: location.href });
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      cookieFilter.newPage();
      // A new page on a single-page site: note its campaigns even when they match the last page's.
      lastCampaigns = '';
      campaignsLater();
    }
  }
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = history[method];
    history[method] = function (this: History, ...args: Parameters<History['pushState']>) {
      const result = original.apply(this, args);
      urlChanged(method);
      return result;
    };
  }
  window.addEventListener('popstate', () => urlChanged('popstate'));

  // ---- fetch, XHR and sendBeacon to DY hosts ------------------------------------------------
  function bodyText(body: unknown): string | null {
    if (body == null) return null;
    if (typeof body === 'string') return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (body instanceof FormData) {
      const parts: string[] = [];
      body.forEach((v, k) => parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(typeof v === 'string' ? v : '[file]')}`));
      return parts.join('&');
    }
    if (body instanceof Blob) return `[Blob ${body.type || 'no type'}, ${body.size} bytes]`;
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return `[binary, ${(body as ArrayBuffer).byteLength} bytes]`;
    return String(body);
  }

  function cut(text: string, max = MAX_RESPONSE): string {
    return text.length > max ? `${text.slice(0, max)}… (cut)` : text;
  }

  /**
   * An Experience API answer is kept whole (up to MAX_API_RESPONSE) for the background to read, with
   * a fingerprint of the request body, so it pairs with the request Chrome logged even when several
   * calls run at once.
   */
  function responseNote(kind: string, base: Record<string, unknown>, text: string, api: boolean, reqText: string | null): void {
    const max = api ? MAX_API_RESPONSE : MAX_RESPONSE;
    const extra: Record<string, unknown> = {};
    if (api) {
      extra.bytes = text.length;
      if (text.length > max) extra.cut = true;
      if (reqText !== null) {
        extra.reqHash = hash53(reqText);
        extra.reqBytes = reqText.length;
      }
    }
    note(kind, { ...base, body: cut(text, max), ...extra });
  }

  /** An answer from a known DY host is worth a note when it says something or went wrong. */
  function worthNoting(known: boolean, status: number, text: string): boolean {
    return !known || !!text || status < 200 || status >= 300;
  }

  // ---- DY IDs in the site's own answers ------------------------------------------------------
  // Content a Choose on the customer's server picked can reach the page in the site's own JSON or
  // HTML: note the DY decision and slot IDs those answers hold (fingerprints only, never the text).
  const MAX_SCANNED = 2 * 1024 * 1024;
  const MAX_ANSWERS = 300;
  const pageSite = siteOf(location.hostname);
  const idsSeen = new Set<string>();
  let answersScanned = 0;
  function ownSite(url: string): boolean {
    try {
      const u = new URL(url, location.href);
      return (u.protocol === 'https:' || u.protocol === 'http:') && !isDyHost(u.hostname) && siteOf(u.hostname) === pageSite;
    } catch {
      return false;
    }
  }
  const scannable = (type: string | null) => !type || /json|html|text|javascript/i.test(type);
  function scanAnswer(url: string, text: string): void {
    if (answersScanned++ >= MAX_ANSWERS || !mayHoldDyId(text)) return;
    const found = findDyIds(text.length > MAX_SCANNED ? text.slice(0, MAX_SCANNED) : text, 200).filter((x) => !idsSeen.has(x.hash));
    if (!found.length) return;
    for (const x of found) idsSeen.add(x.hash);
    let where = url;
    try {
      const u = new URL(url, location.href);
      where = u.origin + u.pathname;
    } catch {
      // keep it as it was
    }
    note('dy-ids', { source: 'response', url: where, items: found.slice(0, 100) });
  }

  const originalFetch = window.fetch;
  window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    // An API call's body is read before the call starts: a Request's body can be read only once.
    let reqText: Promise<string | null> | null = null;
    try {
      const url = input instanceof Request ? input.url : String(input);
      if (isApiUrl(new URL(url, location.href).href)) {
        const t = bodyText(init?.body);
        reqText = t !== null ? Promise.resolve(t) : input instanceof Request && !input.bodyUsed ? input.clone().text() : Promise.resolve(null);
      }
    } catch {
      reqText = null;
    }
    const promise = originalFetch.call(this, input, init);
    try {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href).href;
      if (dyUrl(url)) {
        const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
        const started = now();
        const known = knownHost(url);
        const api = reqText !== null;
        if (!known) note('fetch', { url, method, body: bodyText(init?.body) });
        promise.then(
          (res) => {
            const copy = res.clone();
            Promise.all([copy.text(), (reqText ?? Promise.resolve(null)).catch(() => null)]).then(
              ([text, sent]) => {
                if (worthNoting(known, res.status, text)) responseNote('fetch-response', { url, method, status: res.status, ms: Math.round(now() - started) }, text, api, sent);
              },
              () => note('fetch-response', { url, method, status: res.status }),
            );
          },
          (err: unknown) => note('fetch-error', { url, method, error: String(err) }),
        );
      } else if (ownSite(url) && answersScanned < MAX_ANSWERS) {
        promise.then(
          (res) => {
            const len = Number(res.headers.get('content-length') ?? 0);
            if (!scannable(res.headers.get('content-type')) || len > MAX_SCANNED || res.type === 'opaque') return;
            res.clone().text().then((text) => scanAnswer(url, text), () => undefined);
          },
          () => undefined,
        );
      }
    } catch {
      // never break the page's fetch
    }
    return promise;
  } as typeof window.fetch;

  const xhrInfo = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    try {
      xhrInfo.set(this, { method: String(method).toUpperCase(), url: new URL(String(url), location.href).href });
    } catch {
      // ignore
    }
    return (originalOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    try {
      const info = xhrInfo.get(this);
      if (info && dyUrl(info.url)) {
        const started = now();
        const known = knownHost(info.url);
        const api = isApiUrl(info.url);
        const sent = api ? bodyText(body) : null;
        if (!known) note('xhr', { ...info, body: bodyText(body) });
        // A network error, or blocked before it went out: aborts are left out.
        this.addEventListener('error', () => note('xhr-error', { url: info.url, method: info.method, error: 'error' }));
        this.addEventListener('loadend', () => {
          let text = '';
          try {
            text =
              this.responseType === '' || this.responseType === 'text' ? this.responseText
              : this.responseType === 'json' && api ? JSON.stringify(this.response)
              : `[${this.responseType}]`;
          } catch {
            text = '';
          }
          if (worthNoting(known, this.status, text)) responseNote('xhr-response', { ...info, status: this.status, ms: Math.round(now() - started) }, text, api, sent);
        });
      } else if (info && ownSite(info.url) && answersScanned < MAX_ANSWERS) {
        this.addEventListener('loadend', () => {
          try {
            if (!scannable(this.getResponseHeader('content-type'))) return;
            const text =
              this.responseType === '' || this.responseType === 'text' ? this.responseText
              : this.responseType === 'json' && this.response != null ? JSON.stringify(this.response)
              : '';
            if (text) scanAnswer(info.url, text);
          } catch {
            // never break the page's XHR
          }
        });
      }
    } catch {
      // ignore
    }
    return originalSend.call(this, body);
  };

  if (navigator.sendBeacon) {
    const originalBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url: string | URL, data?: BodyInit | null): boolean => {
      const ok = originalBeacon(url, data);
      try {
        const href = new URL(String(url), location.href).href;
        if (dyUrl(href) && (!ok || !knownHost(href))) note('beacon', { url: href, queued: ok, body: bodyText(data) });
      } catch {
        // ignore
      }
      return ok;
    };
  }

  // ---- Cookie writes by page scripts ----------------------------------------------------------
  // DY's script rewrites some cookies (such as _dy_soct) hundreds of times a page. Identity
  // cookies are noted on every change of value; other DY cookies once per page (cookieFilter).
  try {
    const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    if (desc?.get && desc.set) {
      const get = desc.get;
      const set = desc.set;
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        enumerable: true,
        get() {
          return get.call(document);
        },
        set(v: string) {
          try {
            const w = parseCookieWrite(String(v));
            if (w && isDyName(w.name) && cookieFilter.keep(w.name, w.domain, w.path, w.value, w.deleted)) {
              note('cookie-write', { raw: String(v), by: callers() });
            }
          } catch {
            // ignore
          }
          set.call(document, v);
        },
      });
    }
  } catch {
    // ignore
  }

  // ---- Errors from DY code, and DY requests the page's security policy blocked ---------------
  // Only errors that DY's code raised or logged are noted: a DY script on the stack or as the
  // file, or DY named in a console message. Chrome hides the details of errors in scripts from
  // other hosts loaded without crossorigin (DY's usually are), so those are only counted.
  const ERROR_NOTES_MAX = 50;
  let errorNotes = 0;
  let hiddenNotes = 0;
  const isDyText = (text: string): boolean => /\bDYO?\b/.test(text) || /dynamic ?yield/i.test(text);

  function stackUrls(stack: unknown): string[] {
    const urls = String(stack ?? '').match(/(https?:\/\/[^\s)]+?):\d+:\d+/g) ?? [];
    return urls.filter((u) => !u.startsWith('chrome-extension://'));
  }
  function argText(a: unknown): string {
    if (a instanceof Error) return `${a.name}: ${a.message}`;
    if (typeof a === 'string') return a;
    try {
      return stringify(a) ?? String(a);
    } catch {
      return String(a);
    }
  }
  function errorNote(kind: string, data: Record<string, unknown>): void {
    if (errorNotes >= ERROR_NOTES_MAX) return;
    errorNotes++;
    note(kind, data);
  }

  function wrapConsole(level: 'error' | 'warn'): void {
    const c = console as unknown as Record<string, unknown>;
    const original = c[level];
    if (typeof original !== 'function') return;
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      try {
        if (errorNotes < ERROR_NOTES_MAX) {
          // The caller's stack, and the stack of any error passed in (a page can log DY's error).
          const urls = [...stackUrls(new Error().stack), ...args.flatMap((a) => (a instanceof Error ? stackUrls(a.stack) : []))];
          const frame = urls.find(dyUrl);
          // Objects are only written out for DY's own messages: a page can log large ones.
          const plain = args.map((a) => (typeof a === 'string' || a instanceof Error ? argText(a) : '')).join(' ');
          if (frame || isDyText(plain)) {
            errorNote('console', { level, message: args.map(argText).join(' ').slice(0, 400), frames: urls.slice(0, 4), by: frame ? 'stack' : 'text' });
          }
        }
      } catch {
        // never get in the page's way
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
    try {
      c[level] = wrapper;
    } catch {
      // ignore
    }
  }
  wrapConsole('error');
  wrapConsole('warn');

  window.addEventListener('error', (ev) => {
    try {
      if (!(ev instanceof ErrorEvent)) return;
      const file = ev.filename || '';
      const urls = ev.error instanceof Error ? stackUrls(ev.error.stack) : [];
      if ((file && dyUrl(file)) || urls.some(dyUrl)) {
        errorNote('page-error', { message: String(ev.message).slice(0, 400), file: file.split('?')[0], line: ev.lineno, col: ev.colno, frames: urls.slice(0, 4) });
      } else if (!file && ev.message === 'Script error.' && hiddenNotes < 20) {
        hiddenNotes++;
        note('page-error', { hidden: true });
      }
    } catch {
      // ignore
    }
  });
  window.addEventListener('unhandledrejection', (ev) => {
    try {
      const r: unknown = ev.reason;
      const urls = r instanceof Error ? stackUrls(r.stack) : [];
      if (urls.some(dyUrl)) errorNote('page-error', { message: argText(r).slice(0, 400), frames: urls.slice(0, 4), rejection: true });
    } catch {
      // ignore
    }
  });
  document.addEventListener(
    'securitypolicyviolation',
    (ev) => {
      try {
        const blocked = ev.blockedURI || '';
        const source = ev.sourceFile || '';
        if (!dyUrl(blocked) && !(source && dyUrl(source))) return;
        errorNote('csp', {
          blocked: blocked.split('?')[0].slice(0, 300),
          directive: ev.effectiveDirective || ev.violatedDirective,
          disposition: ev.disposition,
          source: source.split('?')[0].slice(0, 300),
          line: ev.lineNumber,
        });
      } catch {
        // ignore
      }
    },
    true,
  );
})();
