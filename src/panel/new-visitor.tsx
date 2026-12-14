// New visitor, on its own: clear the site's cookies and storage and open the page again, without a
// QA run (the TAM's rule: it must work by itself). In Home's header; Go-live QA's start card offers
// the same reset before a run. Lived on the Re-check page until 0.7.8.

import { useState } from 'preact/hooks';
import type { LogEntry } from '../shared/log.ts';
import { otherTabsOn } from './reset.ts';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function VisitorIcon({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style={{ flex: 'none' }}>
      <circle cx="10" cy="8" r="4" />
      <path d="M3 21c1.3-3.6 4-5.5 7-5.5 1.4 0 2.7.4 3.8 1.1M18 14v6M15 17h6" />
    </svg>
  );
}

export function NewVisitor(props: {
  site: string;
  tabId: number;
  log: LogEntry[];
  /** When the last reset opened the page again. */
  resetAt: number | null;
  /** Clears the site and opens the page again; false when it couldn't. */
  onNewVisitor: () => Promise<boolean>;
  /** A replay or a reset is going on. */
  busy: boolean;
}) {
  const { site } = props;
  const [asking, setAsking] = useState<{ others: number } | null>(null);
  const [resetting, setResetting] = useState(false);
  const [status, setStatus] = useState('');

  async function ask(): Promise<void> {
    setAsking({ others: await otherTabsOn(site, props.tabId) });
  }

  async function reset(): Promise<void> {
    setAsking(null);
    setResetting(true);
    const ok = await props.onNewVisitor().catch(() => false);
    setResetting(false);
    setStatus(ok ? '' : `Couldn’t clear ${site}. Nothing else was changed.`);
  }

  return (
    <>
      <button
        type="button"
        class="btn rc-visitor nv-button"
        aria-label="New visitor: clear this site's cookies and storage now, and open the page again"
        title="Clear this site’s cookies and storage now, and open the page again"
        disabled={resetting || props.busy}
        onClick={() => void ask()}
      >
        <VisitorIcon size={15} />
        New visitor
      </button>
      {asking && (
        <section class="card rc-confirm nv-confirm" aria-label="Start as a new visitor">
          <p class="rc-confirm-title">Start as a new visitor on {site}?</p>
          <p class="lead">
            Clears cookies, local storage, caches and service workers on {site} and its subdomains, and this tab’s session storage, then opens this page again. DY’s own sites,
            such as its admin, are left alone. The journey so far is kept under Earlier visits.
          </p>
          {asking.others > 0 && (
            <p class="note">
              {plural(asking.others, 'other tab')} on {site} {asking.others === 1 ? 'is' : 'are'} open. Close {asking.others === 1 ? 'it' : 'them'} first:
              {asking.others === 1 ? ' its page' : ' their pages'} still hold the old visitor and can write it back.
            </p>
          )}
          <div class="actions">
            <button type="button" class="btn btn--primary" onClick={() => void reset()}>
              Clear and reload
            </button>
            <button type="button" class="btn" onClick={() => setAsking(null)}>
              Cancel
            </button>
          </div>
        </section>
      )}
      <ResetStatus resetting={resetting} status={status} log={props.log} resetAt={props.resetAt} site={site} />
    </>
  );
}

function ResetStatus(props: { resetting: boolean; status: string; log: LogEntry[]; resetAt: number | null; site: string }) {
  if (props.resetting) return <p class="note rc-status nv-status" role="status">Clearing {props.site} and opening the page again…</p>;
  if (props.status) return <p class="note rc-status nv-status" role="status">{props.status}</p>;
  // Only just after a reset: a minute on, it is old news.
  if (!props.resetAt || Date.now() - props.resetAt > 60_000) return null;
  // The first page after the reset: a new visitor sends no _dyid with it.
  const first = props.log.find((e) => e.k === 'page' && !e.speculative && e.t >= props.resetAt! - 2000);
  if (!first || first.k !== 'page') return <p class="note rc-status nv-status" role="status">Cleared {props.site}’s cookies and storage. Waiting for the page…</p>;
  const old = first.sentDyCookies.includes('_dyid');
  return (
    <p class={`note rc-status nv-status${old ? ' differs-ink' : ''}`} role="status">
      {old
        ? `The page still sent a _dyid, so a page on ${props.site} wrote the old visitor back. Close the site’s other tabs and click New visitor again.`
        : `Cleared ${props.site}’s cookies and storage. The page sent no _dyid: DY sees a new visitor.`}
    </p>
  );
}
