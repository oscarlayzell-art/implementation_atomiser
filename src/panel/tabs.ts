// Switching tabs. The panel follows the active tab in its window, and each tab gets a panel of its
// own. A few are kept, hidden, after you leave their tab, so going back shows it as you left it: the
// same page, the same scroll, the same rows open. A tab you switch to is shown only once its panel
// has read what it shows, so the panel goes from one tab's view straight to the next tab's, never
// through an empty screen, a "Reload" card or the last site's data under the new site's name.

export interface TabRef {
  tabId: number;
  url: string | null;
}

/** Panels kept at most: the tab in view and the last few you left. Older ones read again when you go back. */
export const KEEP_TABS = 4;

/**
 * The tabs whose panels are kept, newest first: the followed tab (with its latest address), then
 * the others. Never drops the panel on screen (it stays until the next one is ready), and drops
 * closed tabs once they're off screen. The same array when nothing changed.
 */
export function keepTabs<T extends TabRef>(kept: readonly T[], followed: T | null, shown: number | null, closed: ReadonlySet<number>, max = KEEP_TABS): readonly T[] {
  const stays = (t: T) => !closed.has(t.tabId) || t.tabId === shown;
  const others = kept.filter((t) => t.tabId !== followed?.tabId && stays(t));
  let next = followed && stays(followed) ? [followed, ...others] : others;
  if (next.length > max) {
    const onScreen = next.slice(max).find((t) => t.tabId === shown);
    next = onScreen ? [...next.slice(0, max - 1), onScreen] : next.slice(0, max);
  }
  const same = next.length === kept.length && next.every((t, i) => t.tabId === kept[i].tabId && t.url === kept[i].url);
  return same ? kept : next;
}

/**
 * The tab whose panel is on screen: the followed tab once its panel is ready, else the one shown
 * last (while the next reads), as long as its panel is still kept.
 */
export function shownTab(target: number | null, ready: ReadonlySet<number>, last: number | null, kept: readonly TabRef[]): number | null {
  const has = (id: number | null) => id !== null && kept.some((t) => t.tabId === id);
  if (target !== null && ready.has(target) && has(target)) return target;
  return has(last) ? last : null;
}

/** A panel that hasn't read its tab after this long is shown anyway, with what it has. */
export const READY_WAIT_MS = 600;
