// Re-check, in the page: finding a recorded element again by several cues, clicking it or picking
// the option a choice recorded, filling the site's test login, and a look at the page for bot
// checks, payment fields and sold-out wording. Runs in the bridge, only when a run the TAM started
// asks. It never clicks a button that places an order, nor anything on a page that takes card details.

import type { ActResult, FindResult, LoginResult, ProbeResult } from '../shared/messages.ts';
import { placesOrder, type Target } from '../shared/recheck.ts';
import { attrsOf, isShown, labelOf, queryAllDeep, roleOf, selectorFor } from './selector.ts';

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** On screen and not hidden by style, so a click can reach it. */
export function visible(el: Element): boolean {
  if (!isShown(el)) return false;
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
}

function disabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true' || el.classList.contains('disabled');
}

/** A selector built on an ID or a naming attribute names the same element even when its label changed. */
function strongSelector(selector: string): boolean {
  const last = selector.split(' >>> ').pop() ?? selector;
  return /^#[^\s>]+$/.test(last) || /^\w*\[(data-testid|data-test|data-test-id|data-qa|data-cy|name|aria-label|title)=/.test(last);
}

function agrees(el: Element, t: Target, strong: boolean): boolean {
  if (el.tagName.toLowerCase() !== t.tag) return false;
  if (!t.text || norm(labelOf(el)) === norm(t.text)) return true;
  return strong;
}

function escapeAttr(v: string): string {
  return v.replace(/["\\]/g, '\\$&');
}

/** Elements that could be the target: its tag, its role, and controls in general. */
function pool(t: Target): Element[] {
  const sel = [t.tag, t.role ? `[role="${escapeAttr(t.role)}"]` : null, 'button', 'a[href]', '[role="button"]', 'label', 'input[type="submit"]', 'input[type="button"]']
    .filter(Boolean)
    .join(', ');
  try {
    return Array.from(document.querySelectorAll(sel));
  } catch {
    return [];
  }
}

export interface Found {
  el: Element | null;
  sure: boolean;
  how: string | null;
  count: number;
}

/**
 * Find a recorded element: by its selector when that finds one element that agrees with its cues;
 * else by a naming attribute; else by its label among elements of its kind. Not sure when only the
 * selector matched and the label changed, or when several elements carry the label.
 */
export function findTarget(t: Target): Found {
  const bySelector = t.selector ? queryAllDeep(t.selector).filter(visible) : [];
  if (bySelector.length === 1 && agrees(bySelector[0], t, strongSelector(t.selector!))) return { el: bySelector[0], sure: true, how: 'selector', count: 1 };
  for (const a of ['data-testid', 'data-test', 'data-test-id', 'data-qa', 'data-cy', 'id', 'name', 'aria-label']) {
    const v = t.attrs?.[a];
    if (!v) continue;
    const sel = a === 'id' ? `#${CSS.escape(v)}` : `${t.tag}[${a}="${escapeAttr(v)}"]`;
    const list = queryAllDeep(sel).filter(visible);
    if (list.length === 1) return { el: list[0], sure: true, how: a, count: 1 };
  }
  if (t.text) {
    const same = pool(t).filter((el) => visible(el) && norm(labelOf(el)) === norm(t.text) && (el.tagName.toLowerCase() === t.tag || roleOf(el) === (t.role ?? null)));
    const unique = [...new Set(same)];
    if (unique.length === 1) return { el: unique[0], sure: true, how: 'label', count: 1 };
    if (unique.length > 1) {
      const named = unique.find((el) => bySelector.includes(el));
      if (named) return { el: named, sure: true, how: 'selector and label', count: unique.length };
      return { el: null, sure: false, how: 'label', count: unique.length };
    }
  }
  if (bySelector.length === 1) return { el: bySelector[0], sure: false, how: 'selector', count: 1 };
  return { el: null, sure: false, how: null, count: bySelector.length };
}

export function findResult(t: Target): FindResult {
  const f = findTarget(t);
  return { found: !!f.el, sure: f.sure, how: f.how, count: f.count, disabled: f.el ? disabled(f.el) : false, label: f.el ? labelOf(f.el) : '' };
}

/** Card number, expiry or security code fields: a page that takes payment. */
export function paymentOnPage(): boolean {
  const sel = [
    'input[autocomplete^="cc-"]',
    'iframe[name^="__privateStripeFrame"][title*="card" i]',
    'iframe[title*="card number" i]',
    'iframe[title*="security code" i]',
    'iframe[src*="securedFields"]',
    'iframe[id^="braintree-hosted-field"]',
    'iframe[name="checkout-frames"]',
  ].join(', ');
  try {
    return Array.from(document.querySelectorAll(sel)).some(isShown);
  } catch {
    return false;
  }
}

/** A scripted press: pointer and mouse events where the element is, then a click. */
function press(el: HTMLElement): void {
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window };
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mousedown', at));
    el.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerType: 'mouse', isPrimary: true }));
    el.dispatchEvent(new MouseEvent('mouseup', at));
  } catch {
    // Older pages may refuse a PointerEvent: the click alone still goes.
  }
  if (typeof el.focus === 'function') el.focus({ preventScroll: true });
  el.click();
}

/** Click a recorded element, or pick the option or box a choice recorded. */
export function act(t: Target): ActResult {
  if (paymentOnPage()) return { done: false, error: 'payment' };
  const f = findTarget(t);
  if (!f.el) return { done: false, error: f.count > 1 ? 'several' : 'missing' };
  if (!f.sure) return { done: false, error: f.count > 1 ? 'several' : 'unsure', label: labelOf(f.el) };
  const label = labelOf(f.el);
  if (placesOrder(label) || placesOrder(t.text)) return { done: false, error: 'order', label };
  if (disabled(f.el)) return { done: false, error: 'disabled', label };
  const el = f.el as HTMLElement;
  if (t.option && el instanceof HTMLSelectElement) {
    const opt = Array.from(el.options).find((o) => o.value === t.option!.value) ?? Array.from(el.options).find((o) => norm(o.text) === norm(t.option!.label));
    if (!opt) return { done: false, error: 'missing', label };
    el.value = opt.value;
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { done: true, label: opt.text.trim() };
  }
  if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox') && t.checked !== undefined && el.checked === t.checked) {
    return { done: true, label };
  }
  press(el);
  return { done: true, label };
}

/** Accept buttons of the consent tools seen most on DY's customers' sites. */
const CONSENT_TOOLS: Array<[string, string]> = [
  ['OneTrust', '#onetrust-accept-btn-handler'],
  ['Cookiebot', '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll'],
  ['Cookiebot', '#CybotCookiebotDialogBodyButtonAccept'],
  ['Didomi', '#didomi-notice-agree-button'],
  ['Usercentrics', '#usercentrics-root >>> [data-testid="uc-accept-all-button"]'],
  ['Usercentrics', '#usercentrics-cmp-ui >>> #accept'],
  ['TrustArc', '#truste-consent-button'],
  ['Quantcast', '.qc-cmp2-summary-buttons button[mode="primary"]'],
  ['CookieYes', '.cky-btn-accept'],
  ['Osano', '.osano-cm-accept-all'],
  ['Axeptio', '#axeptio_btn_acceptAll'],
  ['iubenda', '.iubenda-cs-accept-btn'],
  ['Cookie Script', '#cookiescript_accept'],
  ['CookieFirst', '[data-cookiefirst-action="accept"]'],
  ['Complianz', '.cmplz-accept'],
  ['Shopify', '#shopify-pc__banner__btn-accept'],
];

export function consentButton(): { el: HTMLElement; which: string } | null {
  for (const [which, sel] of CONSENT_TOOLS) {
    const el = queryAllDeep(sel).find(visible);
    if (el) return { el: el as HTMLElement, which };
  }
  return null;
}

export function acceptConsent(): ActResult {
  const b = consentButton();
  if (!b) return { done: false, error: 'missing' };
  press(b.el);
  return { done: true, label: b.which };
}

/** A bot check or CAPTCHA that only a person can get past, or null. */
export function captchaOnPage(): string | null {
  const shownLarge = (sel: string) => {
    try {
      return Array.from(document.querySelectorAll(sel)).some((el) => visible(el) && el.getBoundingClientRect().width > 60 && el.getBoundingClientRect().height > 60);
    } catch {
      return false;
    }
  };
  if (shownLarge('iframe[src*="recaptcha/api2/bframe"], iframe[src*="recaptcha/enterprise/bframe"]')) return 'a reCAPTCHA challenge';
  if (shownLarge('iframe[src*="hcaptcha.com"][src*="challenge"]')) return 'an hCaptcha challenge';
  if (shownLarge('iframe[src*="challenges.cloudflare.com"]') || document.getElementById('challenge-form') || /^(just a moment|attention required)/i.test(document.title)) return 'Cloudflare’s check';
  if (document.getElementById('px-captcha')) return 'a PerimeterX check';
  if (shownLarge('iframe[src*="captcha-delivery.com"]')) return 'a DataDome check';
  if (/are you a (human|robot)|verify you are (a )?human|bot (check|protection)|pardon our interruption|access denied/i.test(document.title)) return 'a bot check';
  return null;
}

/** Wording that says the product can't be bought now, in the languages DY's customers use most. */
const SOLD_OUT =
  /\b(sold out|out of stock|currently unavailable|no longer available|ausverkauft|nicht (mehr )?verfügbar|épuisé|en rupture de stock|agotado|sin stock|esaurito|non disponibile|uitverkocht|niet op voorraad|slutsåld|udsolgt|utsolgt)\b/i;

export function probe(consent: Target | null): ProbeResult {
  let soldOut = false;
  try {
    const main = document.querySelector('main') ?? document.body;
    soldOut = SOLD_OUT.test((main?.innerText ?? '').slice(0, 30_000));
  } catch {
    soldOut = false;
  }
  let banner: { found: boolean; which: string | null } = { found: false, which: null };
  if (consent) {
    const f = findTarget(consent);
    if (f.el && f.sure) banner = { found: true, which: 'recorded' };
  }
  if (!banner.found) {
    const b = consentButton();
    if (b) banner = { found: true, which: b.which };
  }
  return {
    captcha: captchaOnPage(),
    payment: paymentOnPage(),
    soldOut,
    passwords: Array.from(document.querySelectorAll('input[type="password"]')).filter(visible).length,
    consent: banner,
  };
}

// ---- The test login -----------------------------------------------------------------------------------

/** Set a field's value as typing would, so the page's own code (React's too) sees it. */
function fill(el: HTMLInputElement, value: string): void {
  el.focus();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText' }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.blur();
}

const USER_FIELD = [
  'input[autocomplete="username"]',
  'input[autocomplete="email"]',
  'input[type="email"]',
  'input[name*="email" i]',
  'input[name*="user" i]',
  'input[name*="login" i]',
  'input[id*="email" i]',
  'input[id*="user" i]',
  'input[type="text"]',
  'input[type="tel"]',
].join(', ');

function field(t: Target | null, fallback: () => Element | null): HTMLInputElement | null {
  const f = t ? findTarget(t) : null;
  const el = f?.el && f.sure ? f.el : fallback();
  return el instanceof HTMLInputElement ? el : null;
}

export function fillLogin(login: { user: Target | null; password: Target | null; submit: Target | null }, user: string, password: string, submit = true): LoginResult {
  if (paymentOnPage()) return { filled: false, submitted: false, error: 'payment' };
  const pw = field(login.password, () => Array.from(document.querySelectorAll('input[type="password"]')).find(visible) ?? null);
  if (!pw) return { filled: false, submitted: false, error: 'no password field' };
  const scope: ParentNode = pw.form ?? document;
  const name = field(login.user, () => Array.from(scope.querySelectorAll(USER_FIELD)).find((el) => visible(el) && el !== pw) ?? null);
  if (!name) return { filled: false, submitted: false, error: 'no user field' };
  fill(name, user);
  fill(pw, password);
  // Go-live QA fills only: the TAM clicks the site's own button, as a visitor would.
  if (!submit) return { filled: true, submitted: false };
  const button = login.submit ? findTarget(login.submit) : null;
  if (button?.el && button.sure && !placesOrder(labelOf(button.el))) {
    press(button.el as HTMLElement);
    return { filled: true, submitted: true };
  }
  if (pw.form) {
    pw.form.requestSubmit();
    return { filled: true, submitted: true };
  }
  return { filled: true, submitted: false, error: 'no way to send the form' };
}

// ---- Recording the TAM's sign-in -----------------------------------------------------------------------

/** What the bridge notes when the TAM sends a form with a password field: the fields, never their values. */
export function loginNoteFor(form: HTMLFormElement | null, button: Element | null): Record<string, unknown> | null {
  const scope: ParentNode = form ?? document;
  const passwords = Array.from(scope.querySelectorAll('input[type="password"]')).filter(visible) as HTMLInputElement[];
  if (!passwords.length || !passwords.some((p) => p.value)) return null;
  const inputs = Array.from(scope.querySelectorAll('input, select, textarea')).filter(
    (el) => visible(el) && !['hidden', 'submit', 'button', 'checkbox', 'radio', 'image', 'reset'].includes((el as HTMLInputElement).type),
  );
  const user = Array.from(scope.querySelectorAll(USER_FIELD)).find((el) => visible(el) && !passwords.includes(el as HTMLInputElement)) ?? null;
  const target = (el: Element | null): Target | null =>
    el ? { selector: selectorFor(el), tag: el.tagName.toLowerCase(), text: labelOf(el), role: roleOf(el), attrs: attrsOf(el) } : null;
  return {
    user: target(user),
    password: target(passwords[0]),
    submit: target(button),
    passwords: passwords.length,
    fields: inputs.length,
  };
}

/** Words on a button that sends a sign-in form, for pages that sign in without a form element. */
export const SIGN_IN_WORDS = /\b(sign ?in|log ?in|continue|submit|anmelden|einloggen|connexion|se connecter|iniciar sesi[oó]n|entrar|accedi|inloggen|aanmelden)\b/i;
