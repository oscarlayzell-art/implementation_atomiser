// Live updates that hold still (0.7.40). New events from one page load land together, once the
// burst settles (250 ms, at most 600 ms). They land in place only while the top of the list is in
// view; once the reader has scrolled past it they wait behind a pill, and land when the list's top
// is back in view and scrolling has stopped for 140 ms. When they land, everything already on the
// page glides to its new place (FLIP: read every position first, then write), cards grow with
// their rows, and only then do the new rows fade in, tinted for a moment.

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

const SETTLE = 250;
const SETTLE_MAX = 600;
const STILL = 140;
/** The slim bar shown once a page has scrolled (see useCondensedFrame). */
const BAR = 44;

type Before = Map<string, { top: number; height: number }>;

const reduced = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Where every [data-flip] element sits now, by its key. */
function measure(root: Element | null): Before {
  const out: Before = new Map();
  if (!root) return out;
  for (const el of root.querySelectorAll<HTMLElement>('[data-flip]')) {
    const r = el.getBoundingClientRect();
    out.set(el.dataset.flip!, { top: r.top, height: r.height });
  }
  return out;
}

/** True while the list's first item is in view, below the slim bar when it shows. */
export function topInView(list: Element | null): boolean {
  if (!list || !list.isConnected) return true;
  const first = list.firstElementChild ?? list;
  const r = first.getBoundingClientRect();
  if (r.height === 0 && r.top === 0) return true; // hidden (a kept tab's panel)
  const cover = document.documentElement.classList.contains('ia-condensed') ? BAR : 0;
  return r.top >= cover - 1;
}

/** Moves what was already on the page from where it was to where it is, then fades in what's new. */
export function glide(root: Element | null, before: Before): void {
  if (!root || !before.size) return;
  const els = [...root.querySelectorAll<HTMLElement>('[data-flip]')];
  const after = new Map(els.map((el) => [el, el.getBoundingClientRect()]));
  const keyOf = (el: HTMLElement): string => el.dataset.flip!;
  const up = (el: HTMLElement): HTMLElement | null => el.parentElement?.closest<HTMLElement>('[data-flip]') ?? null;
  const shift = (el: HTMLElement | null): number => {
    if (!el) return 0;
    const b = before.get(keyOf(el));
    return b ? b.top - after.get(el)!.top : 0;
  };
  const moved: HTMLElement[] = [];
  const added: HTMLElement[] = [];
  const fresh: HTMLElement[] = [];
  for (const el of els) {
    const b = before.get(keyOf(el));
    const parent = up(el);
    if (!b) {
      // Only the outermost new element fades; rows inside a new card come with it.
      if (!parent || before.has(keyOf(parent))) added.push(el);
      if (el.dataset.fresh !== undefined) fresh.push(el);
      continue;
    }
    const d = shift(el) - (parent && before.has(keyOf(parent)) ? shift(parent) : 0);
    const grow = el.classList.contains('flip-card') ? after.get(el)!.height - b.height : 0;
    if (Math.abs(d) > 0.5) {
      el.style.transition = 'none';
      el.style.transform = `translateY(${d}px)`;
    }
    if (grow > 0.5) {
      el.classList.add('flip-hold');
      el.style.setProperty('--gb', `${grow}px`);
    }
    if (Math.abs(d) > 0.5 || grow > 0.5) moved.push(el);
  }
  for (const el of added) {
    el.style.transition = 'none';
    el.style.opacity = '0';
  }
  for (const el of fresh) el.classList.add('ev-fresh');
  void (root as HTMLElement).offsetHeight;
  requestAnimationFrame(() => {
    // 1. The list makes room: cards and rows glide down together, cards grow with them.
    for (const el of moved) {
      el.style.transition = 'transform var(--t-row) var(--glide)';
      el.style.transform = '';
      el.classList.remove('flip-hold');
      el.style.removeProperty('--gb');
    }
    // 2. Then the new rows fade into the room, nothing sliding over them.
    for (const el of added) {
      el.style.transition = 'opacity var(--t-fade) var(--out) var(--t-wait)';
      el.style.opacity = '';
    }
    setTimeout(() => {
      for (const el of [...moved, ...added]) el.style.transition = '';
    }, 460);
    // 3. A faint tint says what's new, then fades.
    setTimeout(() => {
      for (const el of fresh) el.classList.remove('ev-fresh');
    }, 1600);
  });
}

/**
 * Holds a live value (such as the Events report) so it changes only when that won't move what the
 * reader is looking at. Returns the value to show, how many new items wait, and showNew() for the
 * pill. `count` says how many items a value holds; `live` is false for an opened file.
 */
export function useLiveHold<T>(value: T, count: (v: T) => number, live: boolean) {
  const [shown, setShown] = useState(value);
  const [waiting, setWaiting] = useState(0);
  const list = useRef<HTMLElement>(null);
  const latest = useRef(value);
  const shownRef = useRef(shown);
  const burst = useRef<{ first: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const before = useRef<Before | null>(null);
  latest.current = value;
  shownRef.current = shown;

  const land = (animate: boolean): void => {
    const next = latest.current;
    if (next === shownRef.current) return setWaiting(0);
    before.current = animate && !reduced() ? measure(list.current?.closest('.page-fade') ?? null) : null;
    setShown(next);
    setWaiting(0);
  };

  const settle = (): void => {
    burst.current = null;
    const added = count(latest.current) - count(shownRef.current);
    if (added > 0 && !topInView(list.current)) return setWaiting(added);
    land(true);
  };

  useEffect(() => {
    if (value === shownRef.current) return;
    // A file, or the log cleared: show it at once.
    if (!live || count(value) < count(shownRef.current)) {
      if (burst.current) clearTimeout(burst.current.timer);
      burst.current = null;
      land(false);
      return;
    }
    const now = performance.now();
    const first = burst.current?.first ?? now;
    if (burst.current) clearTimeout(burst.current.timer);
    burst.current = { first, timer: setTimeout(settle, Math.max(0, Math.min(SETTLE, first + SETTLE_MAX - now))) };
  }, [value, live]);

  useEffect(() => () => burst.current && clearTimeout(burst.current.timer), []);

  // While events wait, land them once the list's top is back in view and scrolling has stopped.
  useEffect(() => {
    if (!waiting) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const on = (): void => {
      clearTimeout(t);
      t = setTimeout(() => topInView(list.current) && land(true), STILL);
    };
    window.addEventListener('scroll', on, { passive: true });
    return () => {
      clearTimeout(t);
      window.removeEventListener('scroll', on);
    };
  }, [waiting]);

  useLayoutEffect(() => {
    if (!before.current) return;
    const b = before.current;
    before.current = null;
    glide(list.current?.closest('.page-fade') ?? null, b);
  }, [shown]);

  /** The pill: back to the top of the list; the events land once scrolling stops there. */
  const showNew = (): void => {
    const el = list.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY - (BAR + 8);
    window.scrollTo({ top: Math.max(0, top), behavior: reduced() ? 'instant' as ScrollBehavior : 'smooth' });
  };

  return { shown, waiting, list, showNew };
}
