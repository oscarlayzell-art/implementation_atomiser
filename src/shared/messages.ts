// Messages between the parts of the extension.

/** A note from the page watcher, carried by the bridge. */
export interface WatcherNote {
  kind: string;
  /** Milliseconds since the epoch (performance.timeOrigin + performance.now()). */
  t: number;
  url: string;
  data: unknown;
}

/** Marker for the watcher's own global, so it never runs twice in a page. */
export const CHANNEL = '__atomiser__';

/**
 * Event names between the watcher and the bridge. Custom events on the document, with JSON text
 * as the detail, never reach the page's own message listeners.
 */
export const EV_NOTE = '__atomiser__:note';
export const EV_PING = '__atomiser__:ping';
export const EV_HELLO = '__atomiser__:hello';

export type ToBackground =
  | { type: 'notes'; notes: WatcherNote[] }
  | { type: 'sync' }
  | { type: 'clear'; tabId: number }
  | { type: 'click-test'; tabId: number; selector: string };

export type ToBridge = { type: 'click-test'; selector: string };

export interface ClickTestResult {
  found: boolean;
  tag?: string;
  text?: string;
  error?: string;
}

/** What the toolbar click tells the panel: which tab the TAM wants to inspect. */
export interface ActiveTarget {
  tabId: number;
  url: string;
  at: number;
}

export function targetKey(windowId: number): string {
  return `target:${windowId}`;
}
