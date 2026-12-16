// Records the usage trail (src/shared/usage.ts) from the panel: pages opened and how long they
// stayed, going back and forth, clicks on parts that do nothing, Go-live QA left without progress,
// and content that moved by itself. Events wait in memory and are written every 5 seconds.

import { useEffect, useRef, useState } from 'preact/hooks';
import { addUsage, readUsage, siteHash, siteNumber, USAGE_KEY, type UsageEvent } from '../shared/usage.ts';

type Pending = UsageEvent & { site?: string | null };

const buffer: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
/** The page the shown panel is on, for clicks. */
let current = 'home';

const usageOn = (): boolean => typeof chrome !== 'undefined' && !!chrome.storage?.local;

export function noteUsage(e: Omit<Pending, 't'> & { t?: number }): void {
  if (!usageOn()) return;
  buffer.push({ t: Date.now(), ...e } as Pending);
  timer ??= setTimeout(() => void flushUsage(), 5000);
}

/** Writes what's waiting. Also called when the panel closes. */
export async function flushUsage(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  if (!buffer.length || !usageOn()) return;
  const batch = buffer.splice(0);
  try {
    const got = await chrome.storage.local.get(USAGE_KEY);
    const store = readUsage(got[USAGE_KEY]);
    const events = batch.map(({ site, ...e }) => (site === undefined ? e : { ...e, s: siteNumber(store, site) }));
    await chrome.storage.local.set({ [USAGE_KEY]: addUsage(store, events, Date.now()) });
  } catch {
    // The trail is a nice-to-have: never let it get in the way.
  }
}

/** A part of the panel by its own markup: tag and first class, never its text. */
export function partName(el: Element): string {
  const cls = [...el.classList].find((c) => /^[a-z][a-z0-9_-]{1,40}$/i.test(c) && !c.startsWith('dsi-led'));
  return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`;
}

const INTERACTIVE = 'button, a, summary, input, select, textarea, label, [role="button"], [role="tab"], [role="switch"], [tabindex]:not([tabindex="-1"])';

/** Once, in App: clicks anywhere in the panel. */
export function useUsageClicks(): void {
  useEffect(() => {
    if (!usageOn()) return;
    noteUsage({ k: 'open', p: current });
    const click = (ev: MouseEvent): void => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target || !target.closest('main, nav.rail')) return;
      // Selecting text to copy is not a dead click.
      if (String(window.getSelection?.() ?? '').length > 0) return;
      const control = target.closest(INTERACTIVE);
      noteUsage(control ? { k: 'act', p: current, what: partName(control) } : { k: 'dead', p: current, what: partName(target) });
    };
    const leave = (): void => void flushUsage();
    document.addEventListener('click', click, true);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('click', click, true);
      window.removeEventListener('pagehide', leave);
    };
  }, []);
}

const BACK_MS = 10_000;
const STALL_MS = 3 * 60_000;

/**
 * In each panel (a tab's, or an opened file's) while it's shown: its page changes, the time on
 * each, back and forth, the jump score per page, and Go-live QA without progress.
 */
export function useUsageTrail(page: string, site: string | null, active: boolean, opts: { file?: boolean; qaDone?: number | null } = {}): void {
  const [hash, setHash] = useState<string | null>(null);
  const at = useRef({ page, since: Date.now(), before: null as string | null, switched: 0 });
  const jump = useRef(0);

  useEffect(() => {
    let alive = true;
    if (!site || typeof crypto === 'undefined' || !crypto.subtle) return setHash(null);
    void siteHash(site).then((h) => alive && setHash(h)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [site]);

  // Content that moves with no click or key press, summed per page as Chrome scores it.
  useEffect(() => {
    if (!active || typeof PerformanceObserver === 'undefined') return;
    let po: PerformanceObserver | undefined;
    try {
      po = new PerformanceObserver((list) => {
        for (const e of list.getEntries() as Array<PerformanceEntry & { value?: number; hadRecentInput?: boolean }>) if (!e.hadRecentInput) jump.current += e.value ?? 0;
      });
      po.observe({ type: 'layout-shift' });
    } catch {
      return;
    }
    return () => po?.disconnect();
  }, [active]);

  useEffect(() => {
    if (!active) return;
    current = page;
    const now = Date.now();
    const a = at.current;
    if (a.page !== page) {
      const site = opts.file ? null : hash;
      noteUsage({ k: 'page', p: a.page, to: page, ms: now - a.since, site, ...(opts.file ? { file: true as const } : {}) });
      if (a.before === page && now - a.switched < BACK_MS) noteUsage({ k: 'back', p: a.page, to: page });
      if (jump.current > 0.001) noteUsage({ k: 'jump', p: a.page, v: Math.round(jump.current * 10000) / 10000 });
      jump.current = 0;
      at.current = { page, since: now, before: a.page, switched: now };
    }
  }, [page, active]);

  // Go-live QA open for 3 minutes with no step done: once per stall.
  useEffect(() => {
    if (!active || page !== 'qa' || opts.qaDone === undefined || opts.qaDone === null) return;
    const t = setTimeout(() => noteUsage({ k: 'stall', p: 'qa', v: opts.qaDone ?? 0 }), STALL_MS);
    return () => clearTimeout(t);
  }, [active, page, opts.qaDone]);
}
