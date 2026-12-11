// Messages between the parts of the extension.

/** A note from the page watcher, carried by the bridge. */
export interface WatcherNote {
  kind: string;
  /**
   * Milliseconds since the epoch on the page's own clock (performance.timeOrigin + performance.now()).
   * That clock can run seconds apart from the browser's: the background puts notes on the browser's.
   */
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
  /** sentAt: the page's clock as the batch left; doc: an ID for the page document that sent it. */
  | { type: 'notes'; notes: WatcherNote[]; sentAt?: number; doc?: string }
  | { type: 'sync' }
  | { type: 'clear'; tabId: number }
  | { type: 'click-test'; tabId: number; selector: string };

export type ToBridge = { type: 'click-test'; selector: string };

/** A click the TAM made on the page (a 'user-click' note), so the panel can offer to repeat it. */
export interface UserClick {
  /** A CSS selector that finds the clicked element again, or null if none was unique. */
  selector: string | null;
  tag: string;
  /** The element's visible label, cut short. Never what was typed into a field. */
  text: string;
  /** DY decision or slot IDs (fingerprints) of the content clicked, when it holds any. */
  dy?: { hashes: string[]; decisions: string[]; count: number; where: string };
}

export interface ClickTestResult {
  found: boolean;
  tag?: string;
  text?: string;
  /** Whether the element took up space on the page when it was clicked. */
  shown?: boolean;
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
