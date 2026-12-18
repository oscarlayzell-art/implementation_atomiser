// Earlier visits on Home: each journey on the site that the Atomiser kept when its tab closed, moved to
// another site, or started again as a new visitor, in normal and incognito windows alike. One opens in
// the panel like a saved log, until Close. Written by the background (src/background/visits.ts).

import { useState } from 'preact/hooks';
import { logFromExport } from '../shared/har.ts';
import type { LogEntry } from '../shared/log.ts';
import type { ToBackground } from '../shared/messages.ts';
import { endText, MAX_VISITS, visitLogKey, visitsKey, type SiteVisits, type VisitMeta } from '../shared/visits.ts';
import { useStored, type OpenedFile } from './parts.tsx';
import { rangeOf } from './view.ts';

const SHOWN = 3;

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** "6 page loads · 60 DY requests · Tab closed" */
export function visitLine(v: VisitMeta, here = false): string {
  return [count(v.pages, 'page load'), count(v.dyRequests, 'DY request'), endText(v, here)].join(' · ');
}

/** A kept visit, read from storage and opened like a saved log. Null when it is gone. */
export async function openVisit(v: VisitMeta): Promise<OpenedFile | null> {
  const key = visitLogKey(v.id);
  const entries = ((await chrome.storage.local.get(key))[key] ?? null) as LogEntry[] | null;
  if (!entries?.length) return null;
  const result = logFromExport({ tool: 'Implementation Atomiser', version: v.version, entries });
  if (!result.ok) return null;
  return {
    name: `${v.incognito ? 'Incognito visit' : 'Visit'}, ${rangeOf(v.since, v.until)}`,
    bytes: JSON.stringify(entries).length,
    summary: result.summary,
    log: result.log,
    visit: v,
  };
}

function TrashIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
    </svg>
  );
}

export function EarlierVisits(props: { site: string; tabId: number | null; onOpen: (v: VisitMeta) => void; fold?: boolean }) {
  const index = useStored<SiteVisits>('local', visitsKey(props.site));
  const [all, setAll] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // The visit this tab is writing now is the live view itself.
  const visits = (index?.visits ?? []).filter((v) => !(v.tabId === props.tabId && !v.endedBy));
  if (!visits.length) return null;
  const shown = all ? visits : visits.slice(0, SHOWN);
  const ended = visits.filter((v) => v.endedBy).length;
  const send = (msg: ToBackground) => (chrome.runtime.sendMessage(msg) as Promise<unknown>).catch(() => undefined);

  const list = (
    <>
      <ul class="visit-list">
        {shown.map((v) => (
          <li key={v.id} class="visit">
            <button type="button" class="visit-open" onClick={() => props.onOpen(v)} aria-label={`Open the visit of ${rangeOf(v.since, v.until)}`}>
              <span class="visit-when">
                {rangeOf(v.since, v.until)}
                {v.incognito && <span class="visit-tag">Incognito</span>}
                {v.qa && <span class="visit-tag visit-tag--qa">QA</span>}
              </span>
              <span class="visit-sub">{visitLine(v)}</span>
            </button>
            {v.endedBy ? (
              <button
                type="button"
                class="icon-btn visit-delete"
                aria-label={`Delete the visit of ${rangeOf(v.since, v.until)}`}
                title="Delete this visit"
                onClick={() => void send({ type: 'visit-delete', site: props.site, id: v.id })}
              >
                <TrashIcon />
              </button>
            ) : (
              <span class="visit-live" title="Still open in another tab: it keeps growing until that tab closes.">
                Open
              </span>
            )}
          </li>
        ))}
      </ul>
      <div class="visit-foot">
        {visits.length > SHOWN && (
          <button type="button" class="link" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${visits.length}`}
          </button>
        )}
        {ended > 0 &&
          (confirming ? (
            <span class="visit-confirm" role="group" aria-label="Delete every earlier visit">
              Delete {ended === 1 ? 'the visit' : `all ${ended} visits`} on {props.site}?
              <button
                type="button"
                class="btn btn--danger"
                onClick={() => {
                  setConfirming(false);
                  void send({ type: 'visit-delete', site: props.site, id: null });
                }}
              >
                Delete
              </button>
              <button type="button" class="btn" onClick={() => setConfirming(false)}>
                Keep
              </button>
            </span>
          ) : (
            <button type="button" class="link visit-delete-all" onClick={() => setConfirming(true)}>
              Delete all
            </button>
          ))}
      </div>
      <p class="note visit-note">Kept in this browser, incognito windows included, until you delete them.</p>
    </>
  );
  // On Home (0.7.25) the visits wait behind one line, so the page's answers stay on the first screen.
  if (props.fold) {
    return (
      <section class="folds visits visits--fold" aria-label="Earlier visits">
        <details class="fold">
          <summary>
            <svg class="fold-chevron" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9 6l6 6-6 6" />
            </svg>
            <span class="fold-title">Earlier visits</span>
            <span class="fold-aside">{visits.length} kept</span>
          </summary>
          <div class="fold-body">{list}</div>
        </details>
      </section>
    );
  }
  return (
    <section class="block visits" aria-label="Earlier visits">
      <div class="block-head">
        <h2>Earlier visits</h2>
        <span class="block-aside">
          {visits.length} kept · newest {MAX_VISITS}
        </span>
      </div>
      {list}
    </section>
  );
}
