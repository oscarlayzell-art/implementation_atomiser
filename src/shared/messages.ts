// Messages between the parts of the extension.

import type { Target } from './recheck.ts';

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
  /** Clear the tab's log. Its journey so far is kept as an earlier visit, ended by New visitor or Clear log. */
  | { type: 'clear'; tabId: number; reason?: 'new-visitor' }
  | { type: 'click-test'; tabId: number; selector: string }
  /** Show on page: scroll the tab to a campaign and outline it for 3 seconds (see ShowOnPage). */
  | ({ type: 'show-on-page'; tabId: number } & ShowOnPage)
  /** A QA replay opened this tab (on) or ended (off): it makes no visit of its own. */
  | { type: 'run-tab'; tabId: number; on: boolean }
  /** A replay is waiting for the TAM in this tab: the toolbar shows it. Null when it carries on. */
  | { type: 'run-pause'; tabId: number; text: string | null }
  /** Delete an earlier visit on the site, or every one that has ended (id null). */
  | { type: 'visit-delete'; site: string; id: string | null };

/** From any panel to the panel running a QA replay. */
export interface RunControl {
  type: 'run-control';
  action: 'stop' | 'skip' | 'continue';
}

export type ToBridge =
  | { type: 'click-test'; selector: string }
  | ({ type: 'show-on-page' } & ShowOnPage)
  /** QA replay: find an element by its target's cues. */
  | { type: 'rc-find'; target: Target }
  /** QA replay: click it, or pick the option or box a choice recorded. Never a button that places an order.
   * asVisitor: note the click as the visitor's (replayed: true), so the QA steps and the API page count it. */
  | { type: 'rc-act'; target: Target; asVisitor?: boolean }
  /** QA replay: accept the cookie banner of a consent tool this build knows. */
  | { type: 'rc-consent' }
  /** QA replay: fill the site's test login and send the form (noted as the visitor's sign-in when asVisitor). */
  /** submit false: fill the fields only, and the TAM sends the form (Go-live QA's Fill the sign-in form). */
  | { type: 'rc-login'; login: { user: Target | null; password: Target | null; submit: Target | null }; user: string; password: string; submit?: boolean; asVisitor?: boolean }
  /** QA replay: a look at the page: bot checks, payment fields, sold-out wording, sign-in fields, a cookie banner. */
  | { type: 'rc-probe'; consent: Target | null };

/**
 * What Show on page outlines: an API campaign the bridge placed from its Choose answer (by its
 * decision ID, else its selector name), or any element a CSS selector finds (a script campaign's
 * spot from DY's own config). The label names it on the outline.
 */
export type ShowOnPage = { key: string; label?: string } | { selector: string; label: string };

/** Show on page's answer: whether it found something to outline, how many, and where. */
export interface ShowOnPageResult {
  found: boolean;
  count?: number;
  where?: string | null;
  error?: string;
}

export interface FindResult {
  found: boolean;
  /** Found by cues that agree; not sure when only a changed element or several matched. */
  sure: boolean;
  how: string | null;
  count: number;
  disabled: boolean;
  label: string;
}

export interface ActResult {
  done: boolean;
  /** missing, several, disabled, order (it would place an order) or payment (the page takes card details). */
  error?: string;
  label?: string;
}

export interface LoginResult {
  filled: boolean;
  submitted: boolean;
  error?: string;
}

export interface ProbeResult {
  /** The bot check or CAPTCHA showing, in a few words, or null. */
  captcha: string | null;
  /** The page asks for card details: a run never clicks on it. */
  payment: boolean;
  soldOut: boolean;
  passwords: number;
  consent: { found: boolean; which: string | null };
}

/** A click the TAM made on the page (a 'user-click' note), so the panel can offer to repeat it. */
export interface UserClick {
  /** A CSS selector that finds the clicked element again, or null if none was unique. */
  selector: string | null;
  tag: string;
  /** The element's visible label, cut short. Never what was typed into a field. */
  text: string;
  /** Its role, given or implied (button, link, radio), from 0.5.0. */
  role?: string;
  /** Attributes that name it (data-testid, name, aria-label, type), from 0.5.0. Never a typed value. */
  attrs?: Record<string, string>;
  /** A link to another page: a click that moves on rather than picks something. */
  link?: boolean;
  /** DY decision or slot IDs (fingerprints) of the content clicked, when it holds any. */
  dy?: { hashes: string[]; decisions: string[]; count: number; where: string; slot?: { id: string; sku: string | null } };
  /** A QA replay's scripted click, noted for the visitor it stands in for (from 0.7.8). */
  replayed?: boolean;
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
