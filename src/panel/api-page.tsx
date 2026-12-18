// The API calls page: Experience API calls from the browser, from src/checks/api.ts, laid out as
// in the 0.6.7 mockup: one card for the whole visit (headline, issues, a line for each area, every
// check folded), then the newest page with API calls, then each earlier page as one line that opens
// in the same place. Each Choose call reads as a few lines; its tables and raw bodies fold away, and
// open by themselves when something in them differs.

import { createContext } from 'preact';
import { useContext, useMemo, useState } from 'preact/hooks';
import { apiPages, apiReport, campaignKind, CLICK_WINDOW_MS, idTail, returnedText, SESSION_BY_SCRIPT, type ApiCall, type ApiLoad, type ApiPageView, type ApiReport, type CookieRow, type DyClick, type IdRow, type ServerChoice } from '../checks/api.ts';
import { noDyidText, visitorDyidAt, type VisitorDyid } from '../checks/identity.ts';
import type { Check, CheckStatus } from '../checks/types.ts';
import type { Choice } from '../shared/api.ts';
import { apiLogsUrl } from '../shared/dy.ts';
import { decisionHash } from '../shared/dyids.ts';
import type { ShowOnPageResult, ToBackground } from '../shared/messages.ts';
import { placeKey, type Placed } from '../shared/placement.ts';
import { dyidAt, LOG_MARKS_KEY, logMarkKey, readLogMarks, type LogMark } from './log-marks.ts';
import type { LogEntry, NoteEntry } from '../shared/log.ts';
import { hostOf, siteOf } from '../shared/site.ts';
import { lifeLabel, sizeLabel } from '../shared/text.ts';
import { CheckRow, CopyButton, ExternalIcon, Led, loadsWord, MidPath, NoteBase, PageHeader, StatusIcon, useFile, useMask, type LedKind, type PageId } from './parts.tsx';
import { clock, pathOf } from './view.ts';

const SETUP_SHORT: Record<ApiLoad['setup'], string> = {
  none: 'no DY',
  script: 'script only',
  'api-first': 'Choose first',
  'script-first': 'script first',
  'api-only': 'API only',
};

const RANK: Record<CheckStatus, number> = { differs: 3, unknown: 2, ok: 1, na: 0 };
const worst = (xs: CheckStatus[]): CheckStatus => xs.reduce<CheckStatus>((w, x) => (RANK[x] > RANK[w] ? x : w), 'na');
const LED: Record<CheckStatus, LedKind> = { ok: 'ok', differs: 'differs', unknown: 'none', na: 'none' };
const keyOf = (p: ApiPageView) => `${p.index}:${p.t}`;
const hasContent = (l: ApiPageView) => l.calls.length > 0 || l.checks.length > 0 || l.server.length > 0 || l.clicks.length > 0;

// ---- What the live tab adds: where campaigns sit, the clock, and the TAM's marks -----------------


interface Live {
  /** The tab, when the page is watching one: Show on page needs it. */
  tabId: number | null;
  now: number;
  placed: NoteEntry[];
  site: string;
  /** The visitor's dyid as the calls sent it at a moment, in full (Copy gives it whole, even when masked). */
  dyidAt: (t: number) => string | null;
  /** The visitor's _dyid cookie at a moment, for filtering DY's API logs. */
  visitorAt: (t: number) => VisitorDyid;
  marks: Record<string, LogMark>;
  setMark: (key: string, v: LogMark | null) => void;
  /** The campaign a click landed on, by its name. */
  campaignOf: (c: DyClick) => string | null;
}

const LiveContext = createContext<Live>({ tabId: null, now: 0, placed: [], site: '', dyidAt: () => null, visitorAt: () => ({ dyid: null, activeConsent: null, accepted: null, unread: true }), marks: {}, setMark: () => undefined, campaignOf: () => null });

/** A click's mark is kept by site, the visitor's dyid and the click's time. */
const markKey = (live: Live, c: DyClick) => logMarkKey(live.site, live.dyidAt(c.t), c.t);
const readMarks = readLogMarks;

function useMarks(): [Record<string, LogMark>, (key: string, v: LogMark | null) => void] {
  const [marks, setMarks] = useState(readMarks);
  const set = (key: string, v: LogMark | null) => {
    const next = { ...readMarks() };
    if (v) next[key] = v;
    else delete next[key];
    // Kept for a few hundred clicks: older marks go first.
    const keys = Object.keys(next);
    for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete next[k];
    setMarks(next);
    try {
      localStorage.setItem(LOG_MARKS_KEY, JSON.stringify(next));
    } catch {
      // Not kept; fine for this session.
    }
  };
  return [marks, set];
}

/** A click with no CLICK or SLOT_CLICK from the browser, once its 10 seconds are up (or the log is a file). */
const unreported = (c: DyClick, now: number, live: boolean) => !c.reported && (!live || now - c.t >= CLICK_WINDOW_MS);

export function ApiPage({ log, report, onNavigate, tabId, now }: { log: LogEntry[]; report?: ApiReport; onNavigate: (p: PageId) => void; tabId?: number; now?: number }) {
  const r = useMemo(() => report ?? apiReport(log), [report, log]);
  const latest = r.loads.at(-1);
  const host = latest?.url ? hostOf(latest.url) : null;
  const [marks, setMark] = useMarks();
  const placed = useMemo(() => log.filter((e): e is NoteEntry => e.k === 'note' && e.kind === 'api-placed'), [log]);
  const live: Live = {
    tabId: tabId ?? null,
    now: now ?? Date.now(),
    placed,
    site: host ? siteOf(host) : '',
    // The dyid of the last call before that moment, else of the first after it.
    dyidAt: (t) => dyidAt(r.calls, t),
    visitorAt: (t) => visitorDyidAt(log, t),
    marks,
    setMark,
    campaignOf: (c) => {
      for (const call of r.calls) for (const ch of call.answer?.choices ?? []) if (ch.decisionId && c.decisions.includes(decisionHash(ch.decisionId))) return ch.name || null;
      return null;
    },
  };
  const watched = r.loads.filter((l) => l.full).length;
  const file = useFile();
  const all = r.loads.flatMap(apiPages);
  const pages = all.filter(hasContent).reverse();
  const quiet = all.filter((l) => !hasContent(l) && (l.full || l.moved)).length;
  // A page opened from the list stays open while new pages arrive; a notice offers the newest.
  const [open, setOpen] = useState<{ key: string; newest: string } | null>(null);
  const opened = open ? pages.find((p) => keyOf(p) === open.key) ?? null : null;
  const newest = pages[0] ?? null;
  const shown = opened ?? newest;
  const arrived = opened && newest && open && keyOf(newest) !== open.newest ? newest : null;
  const earlier = pages.filter((p) => p !== shown);
  // Your click on the last page: a click on DY's content usually opens the next page, so its
  // result follows you there until your next click or page.
  const carried = useMemo(() => {
    if (opened || !newest || all.at(-1) !== newest) return null;
    const at = all.indexOf(newest);
    const before = at > 0 ? all[at - 1] : null;
    const click = before?.clicks.at(-1);
    if (!before || !click) return null;
    const later = log.some((e) => e.k === 'note' && e.kind === 'user-click' && e.t > click.t + 50);
    return later ? null : { click, page: before };
  }, [opened, newest, all.length, log]);
  return (
    <LiveContext.Provider value={live}>
      <PageHeader title="API" where={host ? `${siteOf(host)} · ${watched} page load${watched === 1 ? '' : 's'} ${loadsWord(file)}` : null} aside={<span class="dsi-tag dsi-tag--api api-setup-tag" title={r.setup.detail}>{r.setup.label}</span>}>
        Choose and engagement calls, checked against the cookies.
      </PageHeader>

      <VisitCard r={r} onNavigate={onNavigate} />

      {shown ? (
        // A new page is a new section, faded in, not the old one rewritten in place (0.7.40).
        <section key={keyOf(shown)} class="block api-shown page-swap" aria-label={opened ? 'An earlier page' : 'This page'}>
          {opened && (
            <button type="button" class="link back api-back" onClick={() => setOpen(null)}>
              ‹ Back to this page
            </button>
          )}
          {arrived && (
            <div class="api-arrived" role="status">
              <i aria-hidden="true" />
              <span>
                New page loaded: <span class="dsi-mono">{arrived.url ? pathOf(arrived.url) : 'a page'}</span>
              </span>
              <button type="button" class="link" onClick={() => setOpen(null)}>
                Show
              </button>
            </div>
          )}
          {carried && (
            <div class="api-carried" aria-label="Your click on the last page">
              <div class="api-carried-head">
                <span class="dsi-label">Your click on the last page</span>
                <button type="button" class="link" onClick={() => setOpen({ key: keyOf(carried.page), newest: keyOf(newest!) })}>
                  Open the last page
                </button>
              </div>
              <span class="api-carried-sub dsi-mono">{`on ${carried.page.url ? pathOf(carried.page.url) : 'the last page'}, which opened this page`}</span>
              <ClickCard click={carried.click} />
              <p class="note api-carried-note">Stays here until your next click or page.</p>
            </div>
          )}
          <PageCalls load={shown} heading={opened ? 'path' : 'This page'} />
        </section>
      ) : (
        <p class="empty">{file ? 'No Experience API call from the browser in this file.' : 'No Experience API call from the browser in this tab yet.'}</p>
      )}

      {earlier.length > 0 && (
        <section class="block" aria-label="Earlier pages">
          <div class="block-head api-list-head">
            <h2>{opened ? 'Other pages' : 'Earlier pages'}</h2>
            <span class="dsi-mono muted-2">{`${earlier.length} with calls, tap to open`}</span>
          </div>
          <div class="api-list">
            {earlier.map((p) => (
              <PageLine key={keyOf(p)} p={p} onOpen={() => (p === newest ? setOpen(null) : setOpen({ key: keyOf(p), newest: newest ? keyOf(newest) : '' }))} />
            ))}
          </div>
          {quiet > 0 && <p class="note api-quiet">{`${quiet} more page load${quiet === 1 ? '' : 's'} ran with no API call from the browser.`}</p>}
        </section>
      )}
    </LiveContext.Provider>
  );
}

/** The whole visit in one card: a headline, what differs, a line for each area, every check folded. */
/** Issues with the same words, as one: the pages they're on, in order. */
function sameIssues(issues: Array<{ c: { label: string }; where: string }>): Array<{ label: string; wheres: string[] }> {
  const out = new Map<string, string[]>();
  for (const { c, where } of issues) {
    const w = out.get(c.label) ?? [];
    if (where && !w.includes(where)) w.push(where);
    out.set(c.label, w);
  }
  return [...out].map(([label, wheres]) => ({ label, wheres }));
}

function VisitCard({ r, onNavigate }: { r: ApiReport; onNavigate: (p: PageId) => void }) {
  const base = useContext(NoteBase);
  const loadChecks = r.loads.flatMap((l) => l.checks.map((c) => ({ c, l })));
  const all = [...r.checks, ...loadChecks.map((x) => x.c)];
  // The card's dot: amber when anything differs, green when the rest passed (a server question that
  // can't be settled from the browser doesn't grey it out).
  const status: CheckStatus = all.some((c) => c.status === 'differs') ? 'differs' : all.some((c) => c.status === 'ok') ? 'ok' : all.length ? 'unknown' : 'na';
  const issues = [...r.checks.filter((c) => c.status === 'differs').map((c) => ({ c, where: '' })), ...loadChecks.filter((x) => x.c.status === 'differs').map((x) => ({ c: x.c, where: x.l.url ? pathOf(x.l.url) : '' }))];
  const by = (...ids: string[]) => all.filter((c) => ids.includes(c.id));
  const calls = r.calls.length;
  // Clicks with no Engagement from the browser: each one to check in DY's API logs, then mark.
  const live = useContext(LiveContext);
  const toLook = r.clicks.filter((c) => unreported(c, live.now, live.tabId !== null));
  const markOf = (c: DyClick) => live.marks[markKey(live, c)];
  const missing = toLook.filter((c) => markOf(c) === 'missing').length;
  const toCheck = toLook.filter((c) => !markOf(c)).length;
  const checked = toLook.length - toCheck;
  const facts: Array<{ label: string; checks: Check[]; ok: string }> = [
    { label: 'IDs', checks: by('api.ids-sent', 'api.ids-match', 'api.one-device'), ok: `Sent on ${calls === 1 ? 'the call' : `all ${calls} calls`}, the same as the cookies` },
    { label: 'Cookies', checks: by('api.cookies-set', 'api.first-cookies', 'api.first-alone'), ok: 'Choose’s cookies set after every answer' },
    { label: 'Clicks', checks: by('api.clicks', 'api.engagement-ids'), ok: r.clicks.length ? `${r.clicks.length} click${r.clicks.length === 1 ? '' : 's'} on content Choose picked, each reported` : 'Every engagement named content Choose returned' },
    { label: 'Consent', checks: by('api.consent'), ok: 'Each call sent the visitor’s consent, as the page set it' },
    { label: 'Context', checks: by('api.context'), ok: 'Each Choose sent the page’s own context' },
    { label: 'Answers', checks: by('api.failed', 'api.decisions'), ok: `All ${calls} succeeded${timings(r.calls)}` },
    { label: 'Server', checks: by('api.server'), ok: 'Choose runs on the site’s server too' },
  ].filter((f) => f.checks.length);
  const clicksFact = toLook.length
    ? {
        st: (missing ? 'differs' : toCheck ? 'unknown' : 'ok') as CheckStatus,
        text: `${r.clicks.length} click${r.clicks.length === 1 ? '' : 's'}: ${[
          r.clicks.length - toLook.length ? `${r.clicks.length - toLook.length} reported from the browser` : '',
          checked - missing ? `${checked - missing} found in DY’s API logs` : '',
          missing ? `${missing} not in DY’s API logs` : '',
          toCheck ? `${toCheck} to check` : '',
        ].filter(Boolean).join(', ')}`,
      }
    : null;
  const headline =
    !calls && !r.server.length ? 'No API calls from the browser yet'
    : status !== 'differs' && toCheck ? `${toCheck} click${toCheck === 1 ? '' : 's'} to check in DY’s API logs`
    : status === 'differs' ? `${issues.length} issue${issues.length === 1 ? '' : 's'} in the API calls`
    : by('api.one-device').some((c) => c.status === 'ok') ? 'Every call named one visitor'
    : status === 'ok' ? 'API calls as expected'
    : 'Nothing differs so far';
  const counts = `${r.counts.choose} choose · ${r.counts.engagement} engagement · ${r.counts.failed} failed${r.counts.server ? ` · ${r.counts.server} on the server` : ''}`;
  return (
    <section class="card site-card api-visit" aria-label="API calls on this visit">
      <div class="site-head">
        <Led kind={LED[status]} />
        <span class="dsi-label">This visit</span>
        <span class="site-count dsi-mono api-counts">{counts}</span>
      </div>
      <h2 class="site-title">{headline}</h2>
      {issues.length > 0 && (
        <ul class="site-issues">
          {/* One line per issue, however many pages it's on, so the card holds its height as pages arrive (0.7.40). */}
          {sameIssues(issues).map(({ label, wheres }, n) => (
            <li key={n} class="site-issue site-issue--differs" title={wheres.length > 1 ? wheres.join('\n') : undefined}>
              <StatusIcon status="differs" size={11} />
              <span>
                {label}
                {wheres.length > 1 ? <span class="dsi-mono">{` · ${wheres.length} pages`}</span> : wheres[0] && <span class="dsi-mono">{` · ${wheres[0]}`}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {facts.length > 0 && (
        <dl class="site-facts api-facts">
          {facts.map((f) => {
            const own = f.label === 'Clicks' ? clicksFact : null;
            const st = own?.st ?? worst(f.checks.map((c) => c.status));
            const off = f.checks.find((c) => c.status === st && st !== 'ok');
            const text = own ? own.text : st === 'ok' ? f.ok : f.label === 'Server' && st === 'unknown' ? 'Can’t rule out Choose on the site’s server' : f.label === 'Context' && st === 'na' ? 'Choose went out before the page set a context' : st === 'unknown' && off ? `Not known yet: ${off.label[0].toLowerCase()}${off.label.slice(1)}` : off?.label ?? f.ok;
            return (
              <div key={f.label} class="site-fact">
                <dt>{f.label}</dt>
                <dd>
                  <i class={`fact-dot fact-dot--${st === 'na' ? 'unknown' : st}`} aria-label={st === 'ok' ? 'As expected' : st === 'differs' ? 'Differs' : 'Not known'} />
                  <span>{text}</span>
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      <details class="fold api-all-checks">
        <summary>
          <Chevron />
          <span class="fold-title">Each check, with its fix and Copy note</span>
          <span class="fold-aside">{`${r.checks.length} checks`}</span>
        </summary>
        <div class="fold-body">
          <p class="setup-detail">
            {r.setup.detail}{' '}
            <button type="button" class="link setup-link" onClick={() => onNavigate('identity')}>
              See the identity flow
            </button>
          </p>
          <ul class="checks">
            {r.checks.map((c) => (
              <CheckRow key={c.id} c={c} />
            ))}
          </ul>
        </div>
      </details>
      {/* Held in place before the section is seen, so the link arriving doesn't move what's below. */}
      {base.sectionId ? (
        <a class="api-logs-link" href={apiLogsUrl(base.sectionId)} target="_blank" rel="noreferrer">
          DY’s API logs for section {base.sectionId} <ExternalIcon />
        </a>
      ) : (
        <span class="api-logs-link muted">DY’s API logs, once the section is seen</span>
      )}
    </section>
  );
}

function timings(calls: ApiCall[]): string {
  const ms = calls.filter((c) => c.tEnd !== null).map((c) => Math.round(c.tEnd! - c.t));
  if (!ms.length) return '';
  const lo = Math.min(...ms);
  const hi = Math.max(...ms);
  return lo === hi ? `, ${lo} ms` : `, ${lo} to ${hi} ms`;
}

function Chevron() {
  return (
    <svg class="fold-chevron" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/** An earlier page in one line: its path, what was called, the time. */
function PageLine({ p, onOpen }: { p: ApiPageView; onOpen: () => void }) {
  const st = worst([...p.checks.map((c) => c.status), ...p.calls.flatMap(callStatuses), ...p.clicks.map((c) => (c.reported ? 'ok' : 'unknown') as CheckStatus)]);
  return (
    <button type="button" class={`api-line api-line--${st}`} onClick={onOpen}>
      <Led kind={LED[st]} />
      <span class="api-line-text">
        <MidPath class="api-line-path dsi-mono" text={p.url ? pathOf(p.url) : 'Before a page load'} />
        <span class="api-line-what">{pageSummary(p)}</span>
      </span>
      <span class="api-line-time dsi-mono">{clock(p.t)}</span>
      <Chevron />
    </button>
  );
}

function callStatuses(c: ApiCall): CheckStatus[] {
  return [succeeded(c) || (c.status === null && !c.error) ? 'ok' : 'differs', ...c.idRows.map((x) => x.status), ...c.cookieRows.map((x) => x.status), ...c.engagementRows.map((x) => x.status)];
}

function pageSummary(p: ApiPageView): string {
  const parts: string[] = [];
  const chooses = p.calls.filter((c) => c.kind === 'choose');
  for (const c of chooses.slice(0, 2)) parts.push(`Choose, ${answerShort(c)}`);
  if (chooses.length > 2) parts.push(`${chooses.length - 2} more Choose`);
  const reported = p.clicks.filter((c) => c.reported).length;
  if (p.clicks.length) parts.push(reported === p.clicks.length ? `your click${p.clicks.length === 1 ? '' : 's'} reported` : `${p.clicks.length - reported} click${p.clicks.length - reported === 1 ? '' : 's'} not reported`);
  const loose = p.calls.filter((c) => c.kind === 'engagement' && !p.clicks.some((k) => k.reported?.call === c)).length;
  if (loose) parts.push(`${loose} engagement${loose === 1 ? '' : 's'}`);
  if (p.server.length) parts.push(`${p.server.length} chosen on the server`);
  const others = p.calls.filter((c) => c.kind === 'other').length;
  if (others) parts.push(`${others} other call${others === 1 ? '' : 's'}`);
  const differs = p.checks.filter((c) => c.status === 'differs');
  if (differs.length) parts.unshift(differs[0].label);
  return parts.join(' · ') || 'No calls';
}

/** "8 recs" or "2 campaigns": what a Choose answer held, in a few words. */
function answerShort(c: ApiCall): string {
  const choices = c.answer?.choices ?? [];
  if (!c.answer) return failedText(c) ?? 'no answer read';
  if (!choices.length) return 'no campaigns';
  if (choices.length > 1) return `${choices.length} campaigns`;
  const kind = campaignKind(choices[0]);
  const v = choices[0].variations[0];
  if (kind === 'recs' && v?.slotCount) return `${v.slotCount} recs`;
  return returnedText(choices[0]);
}

function failedText(c: ApiCall): string | null {
  return succeeded(c) ? null : c.error ?? (c.status !== null ? `status ${c.status}` : null);
}

/** One page's calls: the load's checks, then each Choose, your clicks with what reported them, the rest. */
function PageCalls({ load, heading }: { load: ApiPageView; heading: 'This page' | 'path' }) {
  const chooses = load.calls.filter((c) => c.kind === 'choose');
  const clicks = load.clicks;
  const byClick = new Set(clicks.map((c) => c.reported?.call).filter((c): c is ApiCall => !!c));
  const engagements = load.calls.filter((c) => c.kind === 'engagement' && !byClick.has(c));
  const others = load.calls.filter((c) => c.kind === 'other');
  const path = load.url ? pathOf(load.url) : 'Before a page load';
  const meta = `${load.first ? SETUP_SHORT[load.setup] : 'no reload'}${load.first && load.server.length ? ' + server' : ''} · ${load.full || load.moved ? clock(load.t) : 'start not in the log'}`;
  return (
    <>
      <div class="block-head api-page-head">
        {heading === 'This page' ? <h2>This page</h2> : <MidPath class="api-load-path dsi-mono" text={path} />}
        <span class="api-load-meta dsi-mono">{meta}</span>
      </div>
      {heading === 'This page' && (
        <MidPath class="api-page-path dsi-mono" text={path} title={load.url} />
      )}
      {load.checks.length > 0 && (
        <ul class="checks api-load-checks card">
          {load.checks.map((c) => (
            <CheckRow key={c.id} c={c} />
          ))}
        </ul>
      )}
      {load.server.length > 0 && <ServerCard choices={load.server} />}
      {chooses.map((c) => (
        <ChooseCard key={c.id} call={c} />
      ))}
      {clicks.map((c) => (
        <ClickCard key={c.t} click={c} />
      ))}
      {engagements.length > 0 && <EngagementCard calls={engagements} />}
      {others.map((c) => (
        <OtherCard key={c.id} call={c} />
      ))}
    </>
  );
}

export function KindName({ choice }: { choice: Choice }) {
  const kind = campaignKind(choice);
  return (
    <span title={`DY's type: ${choice.type}`}>
      {kind ?? <TypeName type={choice.type} />}
    </span>
  );
}

/** A type such as RECS_DECISION, free to wrap after each underscore in a narrow column. */
export function TypeName({ type }: { type: string }) {
  const parts = type.split('_');
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {p}
          {i < parts.length - 1 && (
            <>
              _<wbr />
            </>
          )}
        </span>
      ))}
    </>
  );
}

const succeeded = (c: ApiCall) => !c.error && c.status !== null && c.status >= 200 && c.status < 300;

function CallStatus({ call }: { call: ApiCall }) {
  return <span class={`api-status dsi-mono ${succeeded(call) ? 'ok-ink' : call.status === null && !call.error ? 'muted' : 'differs-ink'}`}>{call.error ?? call.status ?? '…'}</span>;
}

function timing(call: ApiCall): string {
  const ms = call.tEnd !== null ? `${Math.round(call.tEnd - call.t)} ms · ` : '';
  return `${ms}${clock(call.t)}`;
}

function endpoint(call: ApiCall): string {
  try {
    const u = new URL(call.entry.url);
    return `${call.entry.method} ${u.host}${u.pathname}`;
  } catch {
    return `${call.entry.method} ${call.entry.url}`;
  }
}

function IdTable({ rows }: { rows: IdRow[] }) {
  return (
    <table class="dsi-table api-table">
      <thead>
        <tr>
          <th scope="col">In the request</th>
          <th scope="col">Cookie on the page</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.field}>
            <th scope="row" class="dsi-mono">
              {r.field}
              {r.sent && <span class="api-val">{idTail(r.sent)}</span>}
            </th>
            <td>
              <span class={`inline-check inline-check--${r.status}`}>
                <StatusIcon status={r.status} size={11} />
                <span>{r.text}</span>
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** "Asked for Hero banner, PDP recs · context PRODUCT 12345": what the call requested. */
function asked(call: ApiCall): string | null {
  const q = call.request;
  if (!q) return call.readable ? null : 'The request body was too long to read.';
  const parts: string[] = [];
  const names = [...q.names, ...q.groups.map((g) => `group ${g}`)];
  if (names.length) parts.push(`Asked for ${names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ')}`);
  if (q.pageType) parts.push(`context ${q.pageType}${q.pageData.length ? ` ${q.pageData.slice(0, 3).join(', ')}${q.pageData.length > 3 ? '…' : ''}` : ''}`);
  if (q.listed) parts.push(`${q.listed} listed item${q.listed === 1 ? '' : 's'}`);
  if (q.implicitPageview) parts.push('counts as a page view');
  return parts.join(' · ') || null;
}

function pretty(text: string | null): string {
  if (!text) return '';
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** An answer with its IDs masked: as JSON when it parses, else as text (an answer cut short). */
function prettyMasked(text: string, json: <T>(v: T) => T): string {
  try {
    return JSON.stringify(json(JSON.parse(text)), null, 2);
  } catch {
    return json(text);
  }
}

function ChooseCard({ call }: { call: ApiCall }) {
  const mask = useMask();
  const choices = call.answer?.choices ?? [];
  const ids = idSummary(call.idRows);
  const cookies = cookieSummary(call.cookieRows);
  const [open, setOpen] = useState(false);
  const requestText = call.entry.body ? (call.entry.body.format === 'json' ? JSON.stringify(mask.json(call.entry.body.value), null, 2) : mask.text(call.entry.body.text)) : '';
  const size = (call.entry.body?.bytes ?? 0) + (call.answerBytes ?? 0);
  const names = choices.length ? choices.map((c) => c.name || 'No name') : call.request?.names ?? [];
  return (
    <section class="api-card" aria-label="Choose call">
      <div class="api-head">
        <div class="api-title-row">
          <span class="dsi-tag dsi-tag--api">choose</span>
          <span class="api-title api-names">{names.length ? (names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ')) : 'Choose'}</span>
          <CallStatus call={call} />
          <span class="api-time dsi-mono">{call.tEnd !== null ? `${Math.round(call.tEnd - call.t)} ms` : clock(call.t)}</span>
        </div>
        <span class="api-asked">{answered(call)}</span>
      </div>
      <ul class="checks api-lines">
        <li class={`check check--line check--${ids.status}`}>
          <StatusIcon status={ids.status} size={11} />
          <span class="check-label">{ids.text}</span>
        </li>
        {ids.status === 'differs' && (
          <li class="api-inline">
            <IdTable rows={call.idRows} />
          </li>
        )}
        {cookies && (
          <li class={`check check--line check--${cookies.status}`}>
            <StatusIcon status={cookies.status} size={11} />
            <span class="check-label">{cookies.text}</span>
          </li>
        )}
        {cookies?.status === 'differs' && (
          <li class="api-inline">
            <CookieTable rows={call.cookieRows} />
          </li>
        )}
        {choices.map((ch) => (
          <PlacedLine key={placeKey(ch)} call={call} choice={ch} many={choices.length > 1} />
        ))}
        {(call.answer?.warnings ?? []).map((w) => (
          <li key={w} class="check check--line check--differs">
            <StatusIcon status="differs" size={11} />
            <span class="check-label">DY warned: {w}</span>
          </li>
        ))}
      </ul>
      <details class="fold api-more" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary>
          <Chevron />
          <span class="fold-title">Campaigns, IDs, cookies, request and response</span>
          {size > 0 && <span class="fold-aside dsi-mono">{sizeLabel(size)}</span>}
        </summary>
        {open && (
          <div class="fold-body api-raw">
            <span class="api-url dsi-mono">{endpoint(call)}</span>
            {asked(call) && <span class="api-asked">{asked(call)}</span>}
            <h3 class="api-h">Campaigns returned</h3>
            {choices.length ? <CampaignTable choices={choices} /> : <p class="note">{noCampaigns(call)}</p>}
            <h3 class="api-h">Identity sent</h3>
            <IdTable rows={call.idRows} />
            {call.cookieRows.length > 0 && (
              <>
                <h3 class="api-h">Cookies returned</h3>
                <CookieTable rows={call.cookieRows} />
              </>
            )}
            <h4 class="detail-label">Request</h4>
            <pre class="dsi-code">{requestText || 'No body was read.'}</pre>
            <h4 class="detail-label">Response</h4>
            <pre class="dsi-code">{call.answerText ? (mask.on ? prettyMasked(call.answerText, mask.json) : pretty(call.answerText)) : 'Not in the log.'}</pre>
            {call.answerText && call.answerBytes !== null && call.answerBytes > call.answerText.length && (
              <p class="note">The first {sizeLabel(call.answerText.length)} of {sizeLabel(call.answerBytes)}. The checks read all of it as it arrived.</p>
            )}
          </div>
        )}
      </details>
    </section>
  );
}

/** "Recs, 8 products · context PRODUCT 123": what came back, and for what. */
function answered(call: ApiCall): string {
  const parts: string[] = [];
  const choices = call.answer?.choices ?? [];
  if (!call.answer) parts.push(failedText(call) ?? (call.answerCut ? 'Answer cut short in this log' : call.status === null && !call.error ? 'Waiting for the answer…' : 'Answer not in the log'));
  else if (!choices.length) parts.push('No campaigns returned');
  else if (choices.length === 1) {
    const kind = campaignKind(choices[0]);
    parts.push(`${kind ? kind[0].toUpperCase() + kind.slice(1) : 'No decision'}, ${returnedText(choices[0])}`);
  } else parts.push(`${choices.length} campaigns: ${choices.map((c) => `${c.name || 'No name'} (${returnedText(c)})`).join(', ')}`);
  const q = call.request;
  if (q?.pageType) parts.push(`context ${q.pageType}${q.pageData.length ? ` ${q.pageData.slice(0, 2).join(', ')}${q.pageData.length > 2 ? '…' : ''}` : ''}`);
  return parts.join(' · ');
}

function noCampaigns(call: ApiCall): string {
  return call.answer
    ? 'Choose returned no campaigns.'
    : call.answerCut
      ? 'The answer was cut short in this log, so its campaigns can’t be read. Builds from 0.3.0 keep whole answers.'
      : call.status === null && !call.error
        ? 'Waiting for the answer…'
        : 'The answer isn’t in the log.';
}

/** The IDs a call sent, in one line: all as the cookies, or the first that isn't. */
export function idSummary(rows: IdRow[]): { status: CheckStatus; text: string } {
  const sent = rows.filter((r) => r.sent);
  const st = worst(rows.map((r) => r.status));
  if (!sent.length) return { status: st, text: st === 'differs' ? rows.find((r) => r.status === 'differs')!.text : 'Sent no IDs' };
  if (st === 'ok') return { status: 'ok', text: sent.length === rows.length ? 'Sent the visitor’s IDs, the same as the cookies' : `Sent ${sent.map((r) => r.field).join(', ')}, the same as the cookies` };
  const off = rows.find((r) => r.status === st)!;
  return { status: st, text: `${off.field}: ${off.text}` };
}

/** The cookies a Choose answer returned, in one line. */
export function cookieSummary(rows: CookieRow[]): { status: CheckStatus; text: string } | null {
  if (!rows.length) return null;
  const judged = rows.filter((r) => r.status !== 'na');
  const left = rows.filter((r) => r.status === 'na').map((r) => r.cookie.name);
  const tail = left.length ? `. ${left.join(', ')} is DY’s script’s to keep, as it ran first` : '';
  if (!judged.length) return { status: 'na', text: SESSION_BY_SCRIPT };
  const st = worst(judged.map((r) => r.status));
  if (st === 'ok') return { status: 'ok', text: `${judged.length === 1 ? `${judged[0].cookie.name} was` : `The ${judged.length} cookies it returned were`} set, with ${judged.length === 1 ? 'its' : 'their'} maxAge${tail}` };
  const off = judged.find((r) => r.status === st)!;
  return { status: st, text: `${off.cookie.name}: ${off.text}${tail}` };
}

function CampaignTable({ choices }: { choices: Choice[] }) {
  return (
    <table class="dsi-table api-table api-campaigns">
      <thead>
        <tr>
          <th scope="col">Campaign</th>
          <th scope="col">Type</th>
          <th scope="col">Returned</th>
        </tr>
      </thead>
      <tbody>
        {choices.map((c, i) => {
          const text = returnedText(c);
          return (
            <tr key={`${c.name}:${i}`}>
              <th scope="row">
                {c.name || 'No name'}
                {c.id && <span class="api-val">{c.id}</span>}
              </th>
              <td class="dsi-mono api-type">
                <KindName choice={c} />
              </td>
              <td class={text === 'nothing' ? 'muted' : undefined}>{text}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function CookieTable({ rows }: { rows: CookieRow[] }) {
  return (
    <table class="dsi-table api-table">
      <thead>
        <tr>
          <th scope="col">Cookie</th>
          <th scope="col">On the page after</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.cookie.name}>
            <th scope="row" class="dsi-mono">
              {r.cookie.name}
              {r.cookie.maxAge !== null && <span class="api-val">maxAge {lifeLabel(r.cookie.maxAge * 1000)}</span>}
            </th>
            <td>
              <span class={`inline-check inline-check--${r.status}`}>
                <StatusIcon status={r.status} size={11} />
                <span>{r.text}</span>
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function EngagementCard({ calls }: { calls: ApiCall[] }) {
  return (
    <section class="api-card" aria-label="Engagement calls">
      <div class="api-head api-head--row">
        <span class="api-title">Engagement</span>
        <span class="api-time dsi-mono">
          {calls.length} call{calls.length === 1 ? '' : 's'}
        </span>
      </div>
      {calls.map((call) => (
        <EngagementRows key={call.id} call={call} />
      ))}
    </section>
  );
}

function EngagementRows({ call }: { call: ApiCall }) {
  const [open, setOpen] = useState(false);
  const mask = useMask();
  const idIssue = call.idRows.find((r) => r.status === 'differs');
  const rows = call.engagementRows.length ? call.engagementRows : null;
  return (
    <div class="eng">
      {(rows ?? [null]).map((row, i) => (
        <div class="eng-row" key={i}>
          <div class="eng-line">
            <span class="dsi-tag dsi-tag--api">{row?.item.type ?? 'engagement'}</span>
            <span class="eng-target">{row ? (row.campaign ?? (row.status === 'ok' ? 'A Choose campaign' : 'Unknown campaign')) : 'Nothing reported'}</span>
            <CallStatus call={call} />
            <span class="api-time dsi-mono">{clock(call.t)}</span>
          </div>
          {row && (
            <span class={`inline-check inline-check--${row.status}`}>
              <StatusIcon status={row.status} size={11} />
              <span>{row.text}</span>
            </span>
          )}
        </div>
      ))}
      {idIssue && (
        <span class="inline-check inline-check--differs eng-ids">
          <StatusIcon status="differs" size={11} />
          <span>
            {idIssue.field}: {idIssue.text}
          </span>
        </span>
      )}
      <button type="button" class="link eng-raw-link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide' : 'Show'} request
      </button>
      {open && <pre class="dsi-code api-raw-one">{call.entry.body ? (call.entry.body.format === 'json' ? JSON.stringify(mask.json(call.entry.body.value), null, 2) : mask.text(call.entry.body.text)) : 'No body was read.'}</pre>}
    </div>
  );
}

function OtherCard({ call }: { call: ApiCall }) {
  return (
    <section class="api-card" aria-label="Other API call">
      <div class="api-head">
        <div class="api-title-row">
          <span class="dsi-tag dsi-tag--api">api</span>
          <span class="api-title">{call.entry.kind === 'collect-api' ? 'Collect' : 'API'}</span>
          <CallStatus call={call} />
          <span class="api-time dsi-mono">{timing(call)}</span>
        </div>
        <span class="api-url dsi-mono">{endpoint(call)}</span>
      </div>
    </section>
  );
}

/** Content a Choose on the customer's server picked: the decisions whose IDs the page held. */
function ServerCard({ choices }: { choices: ServerChoice[] }) {
  const n = choices.length;
  return (
    <section class="api-card" aria-label="Chosen on the server">
      <div class="api-head">
        <div class="api-title-row">
          <span class="dsi-tag dsi-tag--api">server</span>
          <span class="api-title">Chosen on the server</span>
          <span class="api-time dsi-mono">{clock(choices[0].t)}</span>
        </div>
        <span class="api-asked">
          The page held the IDs of {n === 1 ? 'a Choose decision' : `${n} Choose decisions`} that no Choose in the browser returned.
        </span>
      </div>
      <div class="eng">
        {choices.map((c) => {
          const skus = c.slots.map((x) => x.sku).filter((x): x is string => !!x);
          const where = [...c.where, ...c.answers.map((u) => `answer ${pathOf(u)}`)];
          return (
            <div class="eng-row" key={c.decision}>
              <div class="eng-line">
                <span class="dsi-tag dsi-tag--api">{c.slots.length ? 'recs' : 'custom code'}</span>
                <span class="eng-target">{c.variations.length ? `Variation ${c.variations.join(', ')}` : `Decision ${idTail(c.decision)}`}</span>
              </div>
              {c.slots.length > 0 && (
                <span class="srv-what">
                  {c.slots.length} product{c.slots.length === 1 ? '' : 's'}
                  {skus.length ? `: ${skus.slice(0, 6).join(', ')}${skus.length > 6 ? ` and ${skus.length - 6} more` : ''}` : ''}
                </span>
              )}
              {where.length > 0 && <span class="srv-where dsi-mono">{where.join(' · ')}</span>}
            </div>
          );
        })}
      </div>
      <p class="note srv-note">Read from the IDs’ shape: a decision ID names its variations, and a slot ID its product’s SKU.</p>
    </section>
  );
}

/** Your click on content Choose picked, with the CLICK or SLOT_CLICK that reported it. */
function ClickCard({ click: c }: { click: DyClick }) {
  const mask = useMask();
  const [open, setOpen] = useState(false);
  const call = c.reported?.call ?? null;
  const row = call?.engagementRows.find((r) => r.item.type === c.reported?.type) ?? call?.engagementRows[0] ?? null;
  const idIssue = call?.idRows.find((r) => r.status === 'differs');
  const slot = row ? /slot (\d+) \(SKU ([^)]+)\)/.exec(row.text) : null;
  const what = c.opened
    ? `You opened ${c.opened}`
    : slot
      ? `You clicked slot ${slot[1]}, SKU ${slot[2]}`
      : c.slot?.sku
        ? `You clicked ${c.slot.n ? `slot ${c.slot.n} · ` : ''}SKU ${c.slot.sku}`
        : c.text
          ? `You clicked “${c.text}”`
          : 'You clicked content Choose picked';
  // The product's own name says more than the tile's place, when the element carries one.
  const named = !c.opened && !!c.label && !!(slot || c.slot?.sku);
  const where = named ? c.label! : c.where ? (c.opened ? `from a slot in ${c.where}` : `in ${c.where}`) : '';
  const live = useContext(LiveContext);
  const isLive = live.tabId !== null;
  const waiting = !c.reported && isLive && live.now - c.t < CLICK_WINDOW_MS;
  const missed = unreported(c, live.now, isLive);
  const mark = missed ? live.marks[markKey(live, c)] : undefined;
  const status: CheckStatus = c.reported ? 'ok' : waiting ? 'na' : mark === 'found' ? 'ok' : mark === 'missing' ? 'differs' : 'unknown';
  const text = c.reported
    ? `${c.reported.type} left the browser ${Math.max(0, Math.round(c.reported.call.t - c.t))} ms later${row?.campaign ? `, naming ${row.campaign}` : ''}`
    : waiting
      ? `Waiting for a CLICK or SLOT_CLICK · ${Math.min(10, Math.max(1, Math.floor((live.now - c.t) / 1000)))} s of 10`
      : c.server
        ? 'No CLICK or SLOT_CLICK left the browser: the customer’s server may report it'
        : 'No CLICK or SLOT_CLICK left the browser';
  return (
    <section class={`api-card${missed && !mark ? ' api-card--check' : ''}`} aria-label="Your click on content Choose picked">
      <div class="api-head">
        <div class="api-title-row">
          {missed ? <span class="dsi-tag api-tag-noeng">no engagement</span> : <span class="dsi-tag dsi-tag--api">{c.reported?.type ?? 'click'}</span>}
          <span class="api-title">Your click</span>
          {call && <CallStatus call={call} />}
          <span class="api-time dsi-mono">{clock(c.t)}</span>
        </div>
        <span class="api-asked">
          {what}
          {where && <span class={`api-where${named ? ' api-where--name' : ' dsi-mono'}`} title={named ? `in ${c.where}` : undefined}>{where.trim()}</span>}
        </span>
      </div>
      <ul class="checks api-lines">
        <li class={`check check--line check--${status}`}>
          <StatusIcon status={status} size={11} />
          <span class="check-label">{text}</span>
        </li>
        {row && row.status !== 'ok' && (
          <li class={`check check--line check--${row.status}`}>
            <StatusIcon status={row.status} size={11} />
            <span class="check-label">{row.text}</span>
          </li>
        )}
        {idIssue && (
          <li class="check check--line check--differs">
            <StatusIcon status="differs" size={11} />
            <span class="check-label">
              {idIssue.field}: {idIssue.text}
            </span>
          </li>
        )}
        {mark && (
          <li class={`check check--line check--${mark === 'found' ? 'ok' : 'differs'}`}>
            <StatusIcon status={mark === 'found' ? 'ok' : 'differs'} size={11} />
            <span class="check-label">{mark === 'found' ? 'You found it in DY’s API logs: the click reached DY, from outside the browser' : 'You marked it not in DY’s API logs: DY never heard about this click'}</span>
            <button type="button" class="link api-undo" onClick={() => live.setMark(markKey(live, c), null)}>
              Undo
            </button>
          </li>
        )}
      </ul>
      {missed && !mark && <CheckInDy click={c} />}
      {call && (
        <details class="fold api-more" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
          <summary>
            <Chevron />
            <span class="fold-title">What it reported, and the request</span>
          </summary>
          {open && (
            <div class="fold-body api-raw">
              {row && (
                <span class={`inline-check inline-check--${row.status}`}>
                  <StatusIcon status={row.status} size={11} />
                  <span>{row.text}</span>
                </span>
              )}
              <IdTable rows={call.idRows} />
              <pre class="dsi-code api-raw-one">{call.entry.body ? (call.entry.body.format === 'json' ? JSON.stringify(mask.json(call.entry.body.value), null, 2) : mask.text(call.entry.body.text)) : 'No body was read.'}</pre>
            </div>
          )}
        </details>
      )}
    </section>
  );
}

/** The page's campaign on the page: where Choose's answer shows, matched by its products or text. */
function PlacedLine({ call, choice, many }: { call: ApiCall; choice: Choice; many: boolean }) {
  const live = useContext(LiveContext);
  const file = useFile();
  const [shown, setShown] = useState<'idle' | 'gone' | 'failed'>('idle');
  const key = placeKey(choice);
  const end = call.tEnd ?? call.t;
  const note = live.placed.filter((n) => (n.data as Placed | null)?.key === key && n.t >= call.t - 1000 && n.t <= end + 15_000).at(-1);
  const p = (note?.data as Placed | undefined) ?? null;
  if (!campaignKind(choice)) return null;
  const isLive = live.tabId !== null && !file;
  if (!p && !(isLive && live.now - end < 11_000)) return null;
  const who = many ? `${choice.name || 'No name'}: ` : '';
  const hidden = p && !p.shown ? ', hidden right now' : '';
  const status: CheckStatus = !p || (!p.found && !p.done) ? 'na' : p.found ? 'ok' : 'unknown';
  const text =
    !p || (!p.found && !p.done) ? `${who}Looking for it on the page…`
    : !p.found ? `${who}Not found on the page: it may not show it, or shows it differently from the answer`
    : p.kind === 'products' ? `${who}On the page: ${p.found} of ${p.total} product${p.total === 1 ? '' : 's'}${p.where ? `, in ${p.where}` : ''}${hidden}`
    : `${who}On the page${p.matched ? `, matched by its text “${p.matched}”` : `, matched by ${p.how.includes('link') ? 'a link' : 'an image'} from the answer`}${p.where ? `, in ${p.where}` : ''}${hidden}`;
  const show = () => {
    if (live.tabId === null) return;
    void chrome.runtime
      .sendMessage({ type: 'show-on-page', tabId: live.tabId, key, label: choice.name || undefined } satisfies ToBackground)
      .then((r: ShowOnPageResult | undefined) => setShown(r?.found ? 'idle' : 'gone'))
      .catch(() => setShown('failed'));
  };
  return (
    <li class={`check check--line check--${status} api-placed`}>
      <StatusIcon status={status} size={11} />
      <span class="check-label">
        {text}
        {shown !== 'idle' && <span class="api-placed-gone">{shown === 'gone' ? ' · Not on the page now' : ' · The tab didn’t answer'}</span>}
      </span>
      {isLive && p && p.found > 0 && (
        <button type="button" class="api-show" onClick={show} title="Scroll the tab to it and outline it for 3 seconds. Nothing on the site changes.">
          <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
          Show on page
        </button>
      )}
    </li>
  );
}

function NoDyid({ v }: { v: VisitorDyid }) {
  const { status, text } = noDyidText(v);
  return (
    <span class={`api-nodyid api-nodyid--${status}`}>
      <StatusIcon status={status} size={11} /> {text}
    </span>
  );
}

/** A click no Engagement call reported from the browser: how to check DY's API logs, then mark it. */
function CheckInDy({ click: c }: { click: DyClick }) {
  const live = useContext(LiveContext);
  const base = useContext(NoteBase);
  const campaign = live.campaignOf(c);
  const mask = useMask();
  // The dyid to filter by is the visitor's _dyid cookie (Oscar, 2026-12-14), not what API calls sent:
  // a site that calls Choose from its server sends none from the browser.
  const visitor = live.visitorAt(c.t);
  const dyid = visitor.dyid;
  // Shown short (masked when the panel masks IDs); Copy always gives the whole dyid, for DY's filter.
  const short = dyid ? (mask.on ? mask.id(dyid) : dyid.length > 14 ? `${dyid.slice(0, 7)}…${dyid.slice(-5)}` : dyid) : null;
  const key = markKey(live, c);
  return (
    <div class="api-checkdy">
      <span class="dsi-label">Check it in DY</span>
      <ol class="api-steps">
        <li>
          {base.sectionId ? (
            <a href={apiLogsUrl(base.sectionId)} target="_blank" rel="noreferrer">
              DY’s API logs for section {base.sectionId} <ExternalIcon />
            </a>
          ) : (
            'Open DY’s API logs for this site’s section'
          )}
        </li>
        <li>
          {short ? (
            <>
              <span>Filter by this visitor’s _dyid </span>
              <span class="dsi-mono api-dyid" title="The _dyid cookie in this tab">{short}</span>
              <CopyButton text={() => dyid ?? ''} label="Copy" title="Copy the full _dyid" class="copy-btn api-copy-dyid" />
            </>
          ) : (
            <NoDyid v={visitor} />
          )}
        </li>
        {c.slot?.id ? (
          <li>
            Look for a SLOT_CLICK at about <span class="dsi-mono">{clock(c.t)}</span> with this slot{' '}
            <span class="dsi-mono api-dyid api-slotid" title="The slotId of the slot you clicked">{mask.on ? mask.id(c.slot.id) : `${c.slot.id.slice(0, 7)}…${c.slot.id.slice(-5)}`}</span>
            <CopyButton text={() => c.slot?.id ?? ''} label="Copy" title="Copy the full slotId" class="copy-btn api-copy-slot" />
          </li>
        ) : c.slot?.sku ? (
          <li>
            Look for a SLOT_CLICK at about <span class="dsi-mono">{clock(c.t)}</span> for SKU <span class="dsi-mono">{c.slot.sku}</span>
          </li>
        ) : (
        <li>
          Look for a CLICK or SLOT_CLICK{campaign ? (
            <>
              {' for '}
              <span class="dsi-mono">{campaign}</span>
            </>
          ) : null}{' '}
          at about <span class="dsi-mono">{clock(c.t)}</span>
        </li>
        )}
      </ol>
      <div class="api-mark">
        <button type="button" class="btn api-mark-found" onClick={() => live.setMark(key, 'found')}>
          Found it in the logs
        </button>
        <button type="button" class="btn api-mark-missing" onClick={() => live.setMark(key, 'missing')}>
          Not in the logs
        </button>
      </div>
    </div>
  );
}
