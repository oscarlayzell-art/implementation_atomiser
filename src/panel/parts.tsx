// Small pieces shared by the panel's pages, in the approved design: status icons, LED capsules,
// check rows and page headers.

import type { ComponentChildren } from 'preact';
import type { Check, CheckStatus } from '../checks/types.ts';

export type PageId = 'setup' | 'context' | 'events' | 'api' | 'experiences' | 'identity' | 'log';

const ICONS: Record<PageId, preact.JSX.Element> = {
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
};

export function RailIcon({ id }: { id: PageId }) {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      {ICONS[id]}
    </svg>
  );
}

const STATUS_WORDS: Record<CheckStatus, string> = { ok: 'As expected', differs: 'Differs', unknown: 'Not known yet', na: "Doesn't apply" };

/** ✓ as expected, ✕ differs, ? not known yet, – doesn't apply. */
export function StatusIcon({ status, size = 12 }: { status: CheckStatus; size?: number }) {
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

export type LedKind = 'ok' | 'differs' | 'none';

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

/** One check: its label with an icon; the detail and next step open beneath. Differs opens by itself. */
export function CheckRow({ c, label }: { c: Check; label?: ComponentChildren }) {
  return (
    <li class={`check check--${c.status}`}>
      <details open={c.status === 'differs'}>
        <summary>
          <StatusIcon status={c.status} />
          <span class="check-label">{label ?? c.label}</span>
        </summary>
        <p class="check-detail">{c.detail}</p>
        {c.fix && (
          <p class="check-fix">
            <span class="dsi-label">Next step</span> {c.fix}
          </p>
        )}
      </details>
    </li>
  );
}

/** The result cell of a check table: icon and detail, with the next step under it. */
export function CheckResult({ c }: { c: Check }) {
  return (
    <div class={`result result--${c.status}`}>
      <span class="result-line">
        <StatusIcon status={c.status} />
        <span>{c.detail}</span>
      </span>
      {c.fix && <span class="result-fix">{c.fix}</span>}
    </div>
  );
}

export function PageHeader(props: { title: string; where?: string | null; aside?: ComponentChildren; children?: ComponentChildren }) {
  return (
    <header class="page-header">
      {props.where && <span class="where">{props.where}</span>}
      <div class="title-row">
        <h1>{props.title}</h1>
        {props.aside}
      </div>
      {props.children && <p class="lead">{props.children}</p>}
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

export function ExternalIcon() {
  return (
    <svg aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </svg>
  );
}
