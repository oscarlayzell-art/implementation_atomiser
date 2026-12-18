// Small pieces shared by the panel's pages, in the approved design: status icons, LED capsules,
// check rows and page headers.

import { createContext, type ComponentChildren } from 'preact';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { noteText, type Evidence, type NoteContext } from '../checks/notes.ts';
import { fixForCheck, type FixList } from '../checks/fixes.ts';
import { ticketMarkdown } from '../checks/share.ts';
import type { Check, CheckStatus } from '../checks/types.ts';
import { newTestOf, newTestTitle } from '../checks/new-tests.ts';
import type { FileSummary } from '../shared/har.ts';
import type { VisitMeta } from '../shared/visits.ts';
import type { ReportPack } from '../checks/report-pack.ts';
import type { LogEntry } from '../shared/log.ts';
import { NO_MASK, type Masker } from '../shared/mask.ts';
import { midCut } from '../shared/text.ts';
import { drawAtomise, LOOP_MS, SPIN_ENTER_MS, type AtomiseKind, type LogoLook } from './atomise.ts';

export type PageId = 'accounts' | 'home' | 'qa' | 'setup' | 'context' | 'events' | 'api' | 'experiences' | 'identity' | 'errors' | 'log' | 'usage';

type StorageListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;

/**
 * A tab's panel is shown only once what it reads has arrived: each read from storage under a
 * LoadGate counts as pending until it answers, so a tab you switch to appears whole, in one frame.
 */
export interface LoadGate {
  /** A read starts; call what it returns when it has answered (or is no longer needed). */
  begin(): () => void;
}
export const LoadGateContext = createContext<LoadGate | null>(null);

/**
 * False in a tab's panel that is kept, hidden, for when you come back to its tab: what it shows
 * holds still, and the costlier reads wait until it is in view again.
 */
export const LiveContext = createContext(true);

/** A read from storage, counted by the panel's LoadGate (if any) until it answers. */
export function useLoadGate(): LoadGate | null {
  return useContext(LoadGateContext);
}

/** A value in extension storage, live. */
export function useStored<T>(area: 'local' | 'session', key: string | null): T | null {
  const [value, setValue] = useState<T | null>(null);
  const gate = useLoadGate();
  useEffect(() => {
    setValue(null);
    if (!key) return;
    let alive = true;
    const done = gate?.begin();
    void chrome.storage[area]
      .get(key)
      .then((r) => alive && setValue((r[key] ?? null) as T | null))
      .catch(() => undefined)
      .finally(() => done?.());
    const on: StorageListener = (changes, a) => {
      if (a === area && changes[key]) setValue((changes[key].newValue ?? null) as T | null);
    };
    chrome.storage.onChanged.addListener(on);
    return () => {
      alive = false;
      done?.();
      chrome.storage.onChanged.removeListener(on);
    };
  }, [area, key]);
  return value;
}

/** Masking for screen sharing, set once for the whole panel. */
export const MaskContext = createContext<Masker>(NO_MASK);
export const useMask = (): Masker => useContext(MaskContext);

/** What every copied note says about where it came from: the section, the build and the page load. */
export const NoteBase = createContext<NoteContext>({ sectionId: null, version: '', page: null });

/** A HAR or a saved log the TAM opened: every page reads it instead of the tab. */
export interface OpenedFile {
  name: string;
  bytes: number;
  summary: FileSummary;
  /** As read from the file (a saved log as it was exported). */
  log: LogEntry[];
  /** An earlier visit the Atomiser kept, opened from Home, rather than a file. */
  visit?: VisitMeta;
  /** A report pack ("Spot something wrong", 0.8): its log is the file, and this is what was reported. */
  report?: ReportPack;
}

/** The file open in the panel, or null while it follows the tab. */
export const FileContext = createContext<OpenedFile | null>(null);

/** The fix list for Share and a finding's Copy as ticket, built on the click. */
export const ShareContext = createContext<(() => FixList) | null>(null);
export const useFile = (): OpenedFile | null => useContext(FileContext);

/** Where the pages' counts come from, in a few words: "watched", or "in this HAR". */
export function loadsWord(file: OpenedFile | null): string {
  return !file ? 'watched' : file.summary.kind === 'har' ? 'in this HAR' : 'in this log';
}

export function FileIcon({ size = 16 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

export function OpenIcon({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1" />
      <path d="M3 7v11a2 2 0 0 0 2 2h13.5a2 2 0 0 0 1.9-1.4L22 12H7.5a2 2 0 0 0-1.9 1.4L3.5 19" />
    </svg>
  );
}

const ICONS: Record<PageId, preact.JSX.Element> = {
  accounts: (
    <>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 12h18" />
    </>
  ),
  home: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  qa: <path d="M9 6h11M9 12h11M9 18h11M3.5 6l1.5 1.5L7.5 5M3.5 12l1.5 1.5 2.5-2.5M3.5 18l1.5 1.5 2.5-2.5" />,
  errors: (
    <>
      <path d="M12 3l10 18H2L12 3z" />
      <path d="M12 10v4M12 17.5v.5" />
    </>
  ),
  setup: <path d="M8 7l-5 5 5 5M16 7l5 5-5 5" />,
  context: (
    <>
      <path d="M3.5 12.5V4.5a1 1 0 0 1 1-1h8l8 8-9 9-8-8z" />
      <circle cx="8" cy="8" r="1.4" />
    </>
  ),
  events: <path d="M3 12h4l2.5-6 5 12 2.5-6h4" />,
  api: <path d="M4 8h15l-3-3M20 16H5l3 3" />,
  experiences: (
    <>
      <path d="M12 3l9 5-9 5-9-5 9-5z" />
      <path d="M3 13l9 5 9-5" />
    </>
  ),
  identity: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="9" cy="12" r="2.5" />
      <path d="M14 10h4M14 14h4" />
    </>
  ),
  log: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  usage: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
};

export function RailIcon({ id }: { id: PageId }) {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      {ICONS[id]}
    </svg>
  );
}

/** A loop with a play mark: replay a saved QA run. */
export function ReplayIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style={{ flex: 'none' }}>
      <path d="M4 12a8 8 0 1 0 2.3-5.7" />
      <path d="M4 4v4h4" />
      <path d="M10.5 9.5l4 2.5-4 2.5z" />
    </svg>
  );
}

/** An eye, struck through while IDs are masked. */
export function MaskIcon({ on, size = 16 }: { on: boolean; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      {on ? (
        <>
          <path d="M3 3l18 18" />
          <path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c5 0 9 4.5 10 7a13 13 0 0 1-3 4.1M6.6 6.6C4.4 8 2.8 10.1 2 12c1 2.5 5 7 10 7 1.7 0 3.2-.5 4.6-1.3" />
          <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
        </>
      ) : (
        <>
          <path d="M2 12c1-2.5 5-7 10-7s9 4.5 10 7c-1 2.5-5 7-10 7S3 14.5 2 12z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
    </svg>
  );
}

/** One click hides IDs and cookie values everywhere, for screen sharing; the choice is remembered. */
export function MaskButton(props: { on: boolean; onToggle: (on: boolean) => void; withText?: boolean; class?: string }) {
  const label = props.on ? 'Show IDs and cookie values' : 'Mask IDs and cookie values for screen sharing';
  return (
    <button
      type="button"
      class={props.class ?? (props.withText ? 'btn mask' : 'icon-btn mask-btn')}
      aria-pressed={props.on}
      aria-label={label}
      title={label}
      onClick={() => props.onToggle(!props.on)}
    >
      <MaskIcon on={props.on} size={props.withText ? 14 : 16} />
      {props.withText && (props.on ? 'Show IDs' : 'Mask IDs')}
    </button>
  );
}

export async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

/** Copies text made on the click, and says so for a moment. */
export function CopyButton(props: { text: () => string; label?: string; done?: string; class?: string; title?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(t);
  }, [state]);
  const label = props.label ?? 'Copy note';
  return (
    <button
      type="button"
      class={props.class ?? 'copy-btn'}
      title={props.title ?? 'Copy a note for the customer’s developers: what was seen, what DY expects, and the evidence'}
      onClick={(ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        void writeClipboard(props.text()).then((ok) => setState(ok ? 'copied' : 'failed'));
      }}
    >
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        {state === 'copied' ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a1 1 0 0 1 1-1h10" /></>}
      </svg>
      <span aria-live="polite">{state === 'copied' ? (props.done ?? 'Copied') : state === 'failed' ? 'Copy failed' : label}</span>
    </button>
  );
}

/** The Copy note button for one finding, with the panel's masking and the page load it is about. */
export function CopyNote({ c, evidence, label }: { c: { label: string; status: CheckStatus; detail: string; fix?: string }; evidence?: Evidence | null; label?: string }) {
  const mask = useMask();
  const base = useContext(NoteBase);
  return <CopyButton label={label} text={() => mask.text(noteText(c, { ...base, evidence: evidence ?? base.evidence ?? null }))} />;
}

/** A finding's fix as a ticket in Markdown, the same ticket Share's Copy fixes as tickets gives. */
export function CopyTicket({ c }: { c: Check }) {
  const list = useContext(ShareContext);
  if (!list || c.status !== 'differs') return null;
  return (
    <CopyButton
      label="Copy as ticket"
      title="Copy this fix as a ticket in Markdown, for Jira, GitHub or Linear"
      text={() => {
        const l = list();
        const fix = fixForCheck(l, c);
        return fix ? ticketMarkdown(l, fix, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }) : noteText(c, { sectionId: l.sectionId, version: l.tool.replace(/^\D+/, ''), page: null });
      }}
    />
  );
}

const STATUS_WORDS: Record<CheckStatus, string> = { ok: 'As expected', differs: 'Differs', unknown: 'Not known yet', na: "Doesn't apply" };

/** ✓ as expected, ✕ differs, ? not known yet, – doesn't apply. */
export function StatusIcon({ status, size = 12, id }: { status: CheckStatus; size?: number; /** The check's ID: a test not merged yet shows a circle. */ id?: string }) {
  const test = id ? newTestOf(id) : null;
  if (test) {
    // A test from the test catalogue that isn't merged yet: a circle in the status colour, not a tick or cross.
    return (
      <svg class={`status-icon status-icon--${status} status-icon--new`} role="img" aria-label={`${STATUS_WORDS[status]}. ${newTestTitle(test)}`} width={size} height={size} viewBox="0 0 24 24">
        <title>{`${STATUS_WORDS[status]}. ${newTestTitle(test)}`}</title>
        <circle cx="12" cy="12" r="6.5" fill="currentColor" />
      </svg>
    );
  }
  const path =
    status === 'ok' ? 'M5 12.5l4.5 4.5L19 7.5'
    : status === 'differs' ? 'M7 7l10 10M17 7L7 17'
    : status === 'unknown' ? 'M9.2 9a3 3 0 1 1 4.3 2.7c-.9.4-1.5 1.1-1.5 2.1v.4M12 18h.01'
    : 'M7 12h10';
  return (
    <svg class={`status-icon status-icon--${status}`} role="img" aria-label={STATUS_WORDS[status]} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
      <path d={path} />
    </svg>
  );
}

/** none: grey, nothing to judge. checking: violet, a page still loading. */
export type LedKind = 'ok' | 'differs' | 'none' | 'checking';

export function Led({ kind }: { kind: LedKind }) {
  return (
    <span class={kind === 'ok' ? 'dsi-led' : `dsi-led dsi-led--${kind}`} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

export function ledOf(checks: Check[]): LedKind {
  if (checks.some((c) => c.status === 'differs')) return 'differs';
  return checks.length && checks.every((c) => c.status === 'ok' || c.status === 'na') ? 'ok' : 'none';
}

/** A capsule such as "● Installed". */
export function Capsule({ kind, children }: { kind: LedKind; children: ComponentChildren }) {
  return (
    <span class="capsule">
      <Led kind={kind} />
      {children}
    </span>
  );
}

/**
 * What a row is, for "Spot something wrong" (0.8): in pick mode, clicking an element with these
 * attributes reports it. Raw text, as the report's log is unmasked anyway; nothing here is drawn.
 */
export function reportAttrs(t: {
  kind: 'check' | 'step' | 'fix' | 'tile';
  id: string;
  label: string;
  status?: string | null;
  detail?: string | null;
  fix?: string | null;
  load?: { url: string; t: number } | null;
}): Record<string, string> {
  const a: Record<string, string> = { 'data-report-id': t.id, 'data-report-kind': t.kind, 'data-report-label': t.label };
  if (t.status) a['data-report-status'] = t.status;
  const nt = newTestOf(t.id);
  if (nt) a['data-report-test'] = `${nt.ref} (${nt.version})`;
  if (t.detail) a['data-report-detail'] = t.detail;
  if (t.fix) a['data-report-fix'] = t.fix;
  if (t.load) {
    a['data-report-url'] = t.load.url;
    a['data-report-t'] = String(t.load.t);
  }
  return a;
}

/** Findings worth a note for the customer: what differs, and what can't be confirmed from the browser. */
const copyable = (c: Check) => c.status === 'differs' || c.status === 'unknown';

/** One check: its label with an icon; the detail, next step and Copy note open beneath. Differs opens by itself. */
export function CheckRow({ c, label, evidence, value, before, extra }: {
  c: Check;
  label?: ComponentChildren;
  evidence?: Evidence | null;
  /** Shown at the end of the label line, such as "365 days" (Go-live QA). */
  value?: string | null;
  /** Under the label line, above the detail. */
  before?: ComponentChildren;
  /** At the end of the Copy row, such as a link to validate on a tab. */
  extra?: ComponentChildren;
}) {
  const mask = useMask();
  const base = useContext(NoteBase);
  return (
    <li class={`check check--${c.status}`} {...reportAttrs({ kind: 'check', id: c.id, label: c.label, status: c.status, detail: c.detail, fix: c.fix, load: evidence ?? base.evidence ?? base.page })}>
      <details open={c.status === 'differs'}>
        <summary>
          <StatusIcon status={c.status} id={c.id} />
          <span class="check-label">{label ?? c.label}</span>
          {value && <span class="check-value">{mask.text(value)}</span>}
        </summary>
        {before}
        <p class="check-detail">{mask.text(c.detail)}</p>
        {c.fix && (
          <p class="check-fix">
            <span class="dsi-label">Next step</span> {c.fix}
          </p>
        )}
        {copyable(c) && (
          <p class="check-copy">
            <CopyNote c={c} evidence={evidence} />
            <CopyTicket c={c} />
            {extra}
          </p>
        )}
      </details>
    </li>
  );
}

/** The result cell of a check table: icon and detail, with the next step and Copy note under it. */
export function CheckResult({ c, evidence }: { c: Check; evidence?: Evidence | null }) {
  const mask = useMask();
  const base = useContext(NoteBase);
  return (
    <div class={`result result--${c.status}`} {...reportAttrs({ kind: 'check', id: c.id, label: c.label, status: c.status, detail: c.detail, fix: c.fix, load: evidence ?? base.evidence ?? base.page })}>
      <span class="result-line">
        <StatusIcon status={c.status} id={c.id} />
        <span>{mask.text(c.detail)}</span>
      </span>
      {c.fix && <span class="result-fix">{c.fix}</span>}
      {c.status === 'differs' && (
        <span class="result-copy">
          <CopyNote c={c} evidence={evidence} />
          <CopyTicket c={c} />
        </span>
      )}
    </div>
  );
}

/** Where a page was opened from, when its eyebrow takes you back there (0.7.38): Go-live QA's
 *  "Validate on <page>", or a fix on its Fixes tab. */
export interface BackTo {
  label: string;
  onBack: () => void;
}
export const BackContext = createContext<BackTo | null>(null);

function BackIcon() {
  return (
    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M15 6l-6 6 6 6" />
    </svg>
  );
}

/**
 * Every page's frame (0.7.38): the same 112 px on every page, so nothing hops as you switch. An
 * eyebrow (where you are, or the way back), the page's name in one line with one status chip and
 * one action, then a summary of up to two lines. Once the page scrolls past it, a 44 px bar keeps
 * the name, the chip and the way back in view (the panel sets html.ia-condensed).
 */
export function PageHeader(props: { title: string; where?: ComponentChildren; aside?: ComponentChildren; action?: ComponentChildren; children?: ComponentChildren }) {
  const back = useContext(BackContext);
  const backBtn = back && (
    <button type="button" class="frame-back" onClick={back.onBack}>
      <BackIcon />
      Back to {back.label}
    </button>
  );
  return (
    <header class="page-header frame">
      <div class="frame-eyebrow">{backBtn ?? <span class="where">{props.where}</span>}</div>
      <div class="title-row frame-row">
        <h1>{props.title}</h1>
        {props.aside && <span class="frame-chip">{props.aside}</span>}
        <span class="frame-grow" />
        {props.action && <span class="frame-action">{props.action}</span>}
      </div>
      <p class="lead frame-sum">{props.children}</p>
      <div class="frame-mini">
        {back ? (
          <button type="button" class="frame-back" tabIndex={-1} onClick={back.onBack}>
            <BackIcon />
            {back.label}
          </button>
        ) : (
          <span class="frame-mini-title">{props.title}</span>
        )}
        {props.aside && (
          <span class="frame-chip" aria-hidden="true">
            {props.aside}
          </span>
        )}
      </div>
    </header>
  );
}

export function Section(props: { title: string; aside?: ComponentChildren; children: ComponentChildren; label?: string }) {
  return (
    <section class="block" aria-label={props.label ?? props.title}>
      <div class="block-head">
        <h2>{props.title}</h2>
        {props.aside && <span class="block-aside">{props.aside}</span>}
      </div>
      {props.children}
    </section>
  );
}

/** The atomise animation on a loop, in a square `size` pixels wide (the logo tile takes 60% of it).
 *  Spin is for a moment too short for more: the tipped logo turning on its axis. Layers is the quick
 *  loop for a wait; lattice goes on to break each layer into nine.
 *  With reduced motion on, the logo stays still and its violet dots fade in turn.
 *  It only draws while its canvas is on screen, so a panel kept mounted but hidden costs nothing.
 *  `once` plays one loop (one round of the dots under reduced motion) and calls `onDone` back on the
 *  logo. `look` draws a logo other than the toolbar icon's, to start and end on one already on screen. */
export function Atomise(props: { size: number; kind?: AtomiseKind; glow?: boolean; once?: boolean; onDone?: () => void; look?: LogoLook }) {
  const { size, kind = 'layers', glow = true, once = false, look } = props;
  const ref = useRef<HTMLCanvasElement>(null);
  const onDone = useRef(props.onDone);
  onDone.current = props.onDone;
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let raf = 0;
    let start = 0;
    // A wait can be over in a second, so layers leaves most of its opening pause out and moves at once.
    const lead = kind === 'layers' ? 0.05 : 0;
    const logo = () => drawAtomise(ctx, size, 0, { kind, glow, look });
    const finish = () => {
      raf = 0;
      logo();
      onDone.current?.();
    };
    const frame = (now: number) => {
      if (!start) start = now;
      const t = (now - start) / (still.matches ? 2400 : LOOP_MS[kind]) + (still.matches ? 0 : lead);
      // Played once, it ends as soon as it is back on the logo, without the pause a loop has there.
      if (once && t >= (still.matches ? 1 : 0.97)) return finish();
      if (still.matches) drawAtomise(ctx, size, 0, { kind, glow, look, pulse: t % 1 });
      else drawAtomise(ctx, size, t % 1, { kind, glow, look, enter: (now - start) / SPIN_ENTER_MS });
      raf = requestAnimationFrame(frame);
    };
    // The logo at once, so the square is never blank; the loop starts from it each time it comes on screen.
    logo();
    const seen = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(raf);
      raf = 0;
      start = 0;
      if (entry?.isIntersecting) raf = requestAnimationFrame(frame);
      else if (once) finish();
      else logo();
    });
    seen.observe(canvas);
    return () => {
      seen.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [size, kind, glow, once, look]);
  return <canvas ref={ref} class="atomise" style={{ width: `${size}px`, height: `${size}px` }} aria-hidden="true" />;
}

/** A page with nothing to show until the site's page loads. */
export function Waiting({ children }: { children: ComponentChildren }) {
  return (
    <div class="waiting" role="status">
      <Atomise size={104} />
      <p>{children}</p>
    </div>
  );
}

export function ExternalIcon() {
  return (
    <svg aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </svg>
  );
}

/** A choice the TAM made in this panel, kept for the next time it opens. */
export function useRemembered<T extends string | boolean>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  // The same function from render to render, so a part given it needn't draw again.
  const set = useCallback(
    (v: T): void => {
      setValue(v);
      try {
        localStorage.setItem(key, JSON.stringify(v));
      } catch {
        // Not kept; fine for this session.
      }
    },
    [key],
  );
  return [value, set];
}

/**
 * Lands a page on a check (0.7.38): the check that differs first among `ids`, centred before the
 * page's 120 ms fade has shown anything, then outlined once for 1.5 s. Waits a few frames for a page
 * that is still drawing; gives up quietly when the check isn't on it.
 */
export function focusCheck(ids: string[]): void {
  let tries = 0;
  const find = (): void => {
    const els = [...document.querySelectorAll<HTMLElement>('[data-report-kind="check"]')].filter((e) => e.offsetParent !== null && ids.includes(e.dataset.reportId ?? ''));
    const el = els.find((e) => e.dataset.reportStatus === 'differs') ?? els[0];
    if (!el) {
      if (++tries < 30) requestAnimationFrame(find);
      return;
    }
    const r = el.getBoundingClientRect();
    window.scrollTo({ top: Math.max(0, window.scrollY + r.top + r.height / 2 - window.innerHeight / 2), behavior: 'instant' as ScrollBehavior });
    el.classList.remove('check--focus');
    void el.offsetWidth;
    el.classList.add('check--focus');
    setTimeout(() => el.classList.remove('check--focus'), 1600);
  };
  requestAnimationFrame(find);
}

/**
 * The way back from a page opened from Go-live QA (0.7.38): from a fix (back to Fixes) or from a
 * failed test's "Validate on <page>" (back to the steps), shown in that page's eyebrow. Also the
 * account manager's edits to fixes (this panel session only).
 */
export function useFixBack(page: PageId, setPage: (p: PageId) => void) {
  const [back, setBack] = useState<{ key: string | null; label: string; on: PageId } | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [focusFix, setFocusFix] = useState<string | null>(null);
  // Leaving for any other page than the one opened drops the way back.
  useEffect(() => {
    if (back && page !== 'qa' && page !== back.on) setBack(null);
    if (back && page === 'qa') setBack(null);
    if (page !== 'qa' && (!back || page !== back.on)) setFocusFix(null);
  }, [page]);
  return {
    focusFix: page === 'qa' ? focusFix : null,
    back: back && page === back.on ? { label: back.label, onBack: () => setPage('qa') } : null,
    edits,
    onEdit: (key: string, text: string | null) =>
      setEdits((e) => {
        const n = { ...e };
        if (text) n[key] = text;
        else delete n[key];
        return n;
      }),
    onShow: (key: string, fix: { page: string; checks: string[]; ticket?: { title: string }; business: { title: string } }) => {
      const to = fix.page as PageId;
      setFocusFix(key);
      setBack({ key, label: 'Fixes', on: to });
      setPage(to);
      focusCheck(fix.checks);
    },
    onValidate: (to: PageId, checks: string[]) => {
      setFocusFix(null);
      setBack({ key: null, label: 'Go-live QA', on: to });
      setPage(to);
      focusCheck(checks);
    },
  };
}

/**
 * Each page keeps its own scroll (0.7.38): leave Events far down, open Home and it starts at its
 * top; come back to Events and it is where you left it. `active`: this panel is the one on screen.
 */
export function usePageScroll(page: PageId, active: boolean): void {
  const ys = useRef(new Map<PageId, number>());
  const cur = useRef(page);
  useEffect(() => {
    if (!active) return;
    const on = (): void => {
      ys.current.set(cur.current, window.scrollY);
    };
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, [active]);
  useLayoutEffect(() => {
    if (cur.current === page) return;
    cur.current = page;
    if (active) window.scrollTo({ top: ys.current.get(page) ?? 0, behavior: 'instant' as ScrollBehavior });
  }, [page]);
}

/** html.ia-condensed once a page has scrolled past its frame: the 44 px bar shows. */
export function useCondensedFrame(): void {
  useEffect(() => {
    const root = document.documentElement;
    const on = (): void => {
      root.classList.toggle('ia-condensed', window.scrollY > 104);
    };
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
}

let measureCtx: CanvasRenderingContext2D | null = null;

/**
 * A path that fits its line by losing its middle, not its end (0.7.40): the start and the last
 * part stay readable at 360 px. The whole path is in the tooltip. The span needs a set width
 * (flex: 1 and min-width: 0, or a block), as the path classes have.
 */
export function MidPath(props: { text: string; class?: string; title?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [max, setMax] = useState(Infinity);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const fit = (): void => {
      const w = el.clientWidth;
      if (!w) return;
      measureCtx ??= document.createElement('canvas').getContext('2d');
      if (!measureCtx) return;
      const cs = getComputedStyle(el);
      measureCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const cw = measureCtx.measureText(props.text).width / Math.max(1, props.text.length) || 7;
      setMax(Math.max(5, Math.floor(w / cw)));
    };
    fit();
    void document.fonts?.ready.then(fit);
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [props.text]);
  return (
    <span ref={ref} class={props.class} title={props.title ?? props.text}>
      {midCut(props.text, max)}
    </span>
  );
}
