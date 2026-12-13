// The go-live QA journey: a checklist that fills itself as the TAM browses a test journey. Each
// step ticks once the tool has seen it pass. Ending a run keeps it for the site, so it can be
// shared later and the next run can say what the site's team fixed. The Fixes tab lists what Share
// sends, with the account manager's priority, done and leave-out choices. From src/checks/qa.ts
// and src/checks/qa-runs.ts.

import { useState } from 'preact/hooks';
import { stampOf } from '../checks/notes.ts';
import { QA_STATUS_WORDS, QA_STEPS, qaNote, type QaReport, type QaStatus, type QaStep, type QaStepId } from '../checks/qa.ts';
import type { FixList } from '../checks/fixes.ts';
import type { ValidationTicket } from '../checks/validation-ticket.ts';
import {
  PRIORITIES, PRIORITY_WORDS, questionKey, triageRows, type Comparison, type QaRun, type QaRunStep, type Triage, type TriageEntry, type TriageRow,
} from '../checks/qa-runs.ts';
import { loginKey, type TestLogin } from '../shared/recheck.ts';
import type { LoginResult, ToBridge } from '../shared/messages.ts';
import { Capsule, CheckRow, CopyButton, PageHeader, ShareContext, StatusIcon, useFile, useMask } from './parts.tsx';
import { useStored } from './recheck-page.tsx';
import { ShareMenu } from './share-menu.tsx';
import { clock, pathOf } from './view.ts';

function StepIcon({ status }: { status: QaStatus }) {
  if (status === 'ok' || status === 'differs') return <StatusIcon status={status} size={14} />;
  if (status === 'missed') return <span class="qa-missed" role="img" aria-label="Tried, DY saw nothing">!</span>;
  if (status === 'na') return <StatusIcon status="na" size={14} />;
  return <span class="qa-todo" role="img" aria-label="Not seen yet" />;
}

/** "Seen pass, was Differs" when the last run saw it differently; "Optional" for an optional step not tried. */
function stepWord(status: QaStatus, was: QaStatus | undefined, optional = false): string {
  if (optional && status === 'todo') return 'Optional';
  return was && was !== status && was !== 'todo' ? `${QA_STATUS_WORDS[status]}, was ${QA_STATUS_WORDS[was]}` : QA_STATUS_WORDS[status];
}

/**
 * The site's test login on the Login step (13 Dec): the same one Re-check keeps, shown
 * here only. It never goes into Share, the checklist or a saved log. Fill types it into the sign-in
 * form on the page; the TAM clicks the site's own button, as a visitor would.
 */
function QaLogin({ site, tabId }: { site: string; tabId: number | null }) {
  const key = loginKey(site);
  const login = useStored<TestLogin>('local', key);
  const mask = useMask();
  const [show, setShow] = useState(false);
  const [form, setForm] = useState<{ user: string; password: string } | null>(null);
  const [said, setSaid] = useState('');
  const fillForm = async () => {
    if (!login || tabId === null) return;
    const msg: ToBridge = { type: 'rc-login', login: { user: null, password: null, submit: null }, user: login.user, password: login.password, submit: false };
    const r = (await (chrome.tabs.sendMessage(tabId, msg) as Promise<LoginResult>).catch(() => null)) as LoginResult | null;
    setSaid(
      r?.filled
        ? 'Filled. Now click the site’s own sign-in button.'
        : r?.error === 'no password field' || r?.error === 'no user field'
          ? 'No sign-in form showing on this page. Open the login page or its sign-in box, then try again.'
          : r?.error === 'payment'
            ? 'This page takes payment details, so nothing was filled.'
            : 'Couldn’t reach the page. Reload it, then try again.',
    );
  };
  if (!login || form) {
    const f = form ?? { user: '', password: '' };
    return (
      <form
        class="qa-login"
        autocomplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          if (!f.user.trim() || !f.password) return;
          void chrome.storage.local.set({ [key]: { user: f.user.trim(), password: f.password, saved: Date.now() } satisfies TestLogin }).then(() => setForm(null));
        }}
      >
        <span class="qa-login-head">Test login for {site}</span>
        <span class="qa-login-note">Save it once and it shows here, ready to fill in. The same one Re-check uses. Kept in this browser only, never in a share.</span>
        <input type="text" aria-label="Test user or email" placeholder="User or email" value={f.user} autocomplete="off" spellcheck={false} onInput={(e) => setForm({ ...f, user: (e.target as HTMLInputElement).value })} />
        <input type="text" class="rc-secret" aria-label="Test password" placeholder="Password" value={f.password} autocomplete="off" spellcheck={false} onInput={(e) => setForm({ ...f, password: (e.target as HTMLInputElement).value })} />
        <span class="qa-login-actions">
          <button type="submit" class="btn" disabled={!f.user.trim() || !f.password}>
            Save test login
          </button>
          {login && (
            <button type="button" class="link" onClick={() => setForm(null)}>
              Cancel
            </button>
          )}
        </span>
      </form>
    );
  }
  return (
    <div class="qa-login">
      <span class="qa-login-head">Test login</span>
      <div class="rc-login-row">
        <span class="dsi-label">User</span>
        <span class="dsi-mono rc-login-value">{mask.on ? '••••••' : login.user}</span>
        <CopyButton label="Copy" title="Copy the test user" text={() => login.user} />
      </div>
      <div class="rc-login-row">
        <span class="dsi-label">Password</span>
        <span class="dsi-mono rc-login-value">{show && !mask.on ? login.password : '••••••••'}</span>
        <button type="button" class="link" aria-pressed={show} onClick={() => setShow(!show)} disabled={mask.on}>
          {show ? 'Hide' : 'Show'}
        </button>
        <CopyButton label="Copy" title="Copy the test password" text={() => login.password} />
      </div>
      <span class="qa-login-actions">
        {tabId !== null && (
          <button type="button" class="btn" onClick={() => void fillForm()}>
            Fill the sign-in form
          </button>
        )}
        <button type="button" class="link" onClick={() => setForm({ user: login.user, password: login.password })}>
          Change
        </button>
      </span>
      {said && (
        <span class="qa-login-said" role="status">
          {said}
        </span>
      )}
    </div>
  );
}

function Step({ s, was, onSkip, site, tabId }: { s: QaStep; was?: QaStatus; onSkip: (skip: boolean) => void; site?: string | null; tabId?: number | null }) {
  const [open, setOpen] = useState(s.status === 'differs' || s.status === 'missed');
  const mask = useMask();
  // The test login stays in view on the Login step until the step passes.
  const login = s.id === 'login' && !!site && s.status !== 'ok' && s.status !== 'na';
  return (
    <li class={`qa-step qa-step--${s.status}`}>
      <button type="button" class="qa-step-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <StepIcon status={s.status} />
        <span class="qa-step-body">
          <span class="qa-step-title">
            {s.title}
            <span class="qa-step-word">{stepWord(s.status, was, s.optional)}</span>
          </span>
          <span class="qa-step-text">{mask.text(s.text)}</span>
        </span>
      </button>
      {login && <QaLogin site={site!} tabId={tabId ?? null} />}
      {open && (
        <div class="qa-step-detail">
          <p class="note">
            <span class="dsi-label">Ticks when</span> {s.wants}
          </p>
          {s.page && (
            <p class="note dsi-mono">
              {mask.text(pathOf(s.page.url))} · {clock(s.page.t)}
            </p>
          )}
          {s.checks.length > 0 && (
            <ul class="checks checks--bare">
              {s.checks.map((c, i) => (
                <CheckRow key={`${c.id}:${i}`} c={c} evidence={s.page ? { t: s.page.t, url: s.page.url, what: 'Page load' } : null} />
              ))}
            </ul>
          )}
          {s.status !== 'ok' && (
            <button type="button" class="link" onClick={() => onSkip(!s.skipped)}>
              {s.skipped ? 'Include this step again' : 'Skip: doesn’t apply to this site'}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/** A saved run's step: what it saw, without the checks behind it. */
function SavedStep({ s, was }: { s: QaRunStep; was?: QaStatus }) {
  const mask = useMask();
  return (
    <li class={`qa-step qa-step--${s.status}`}>
      <div class="qa-step-head qa-step-head--still">
        <StepIcon status={s.status} />
        <span class="qa-step-body">
          <span class="qa-step-title">
            {s.title}
            <span class="qa-step-word">{stepWord(s.status, was, s.optional)}</span>
          </span>
          <span class="qa-step-text">{mask.text(s.text)}</span>
        </span>
      </div>
    </li>
  );
}

/** "11:57" today, "12 Dec, 16:20" another day. */
function when(t: number, now = Date.now()): string {
  const d = new Date(t);
  const hm = clock(t).slice(0, 5);
  return d.toDateString() === new Date(now).toDateString() ? `Today, ${hm}` : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${hm}`;
}

const RETEST_GROUPS: Array<{ state: TriageRow['retest']; title: string }> = [
  { state: 'still', title: 'Still there' },
  { state: 'new', title: 'New in this run' },
  { state: 'untested', title: 'Not re-tested yet' },
];

const PAGE_WORD: Record<string, string> = { setup: 'Setup', context: 'Context', events: 'Events', api: 'API calls', identity: 'Identity', errors: 'Errors', recheck: 'Re-check' };

function FixRow(props: { row: TriageRow; n: number | null; onTriage: ((key: string, e: TriageEntry) => void) | null; triage: Triage }) {
  const { row, n, onTriage } = props;
  const mask = useMask();
  const f = row.fix;
  const entry = props.triage[row.key] ?? {};
  const set = (e: TriageEntry) => onTriage?.(row.key, e);
  const who = f.business.who.replace(/^Fixed by your /, '');
  const meta = [PAGE_WORD[f.page] ?? f.page, who.charAt(0).toUpperCase() + who.slice(1), row.retest === 'untested' ? null : f.business.seen].filter(Boolean).join(' · ');
  if (row.state === 'done') {
    const retest = row.done?.by === 'retest' || row.retest === 'fixed';
    return (
      <li class="fix-row fix-row--done">
        <div class="fix-row-head">
          <StatusIcon status="ok" size={14} />
          <span class="fix-row-body">
            <span class="fix-row-title">{mask.text(retest ? f.business.fixed ?? f.business.title : f.business.title)}</span>
            <span class="fix-row-meta">{retest ? `Fixed: ${mask.text(row.how ?? 'seen as DY expects.')}` : `Marked done ${row.done ? when(row.done.t) : ''}. The next run confirms it.`}</span>
          </span>
        </div>
        {onTriage && (
          <div class="fix-row-actions">
            <button type="button" class="btn btn--small" onClick={() => set({ ...entry, done: undefined })}>
              Open again
            </button>
          </div>
        )}
      </li>
    );
  }
  if (row.state === 'excluded') {
    return (
      <li class="fix-row fix-row--out">
        <div class="fix-row-head">
          <span class="fix-row-n" aria-hidden="true">–</span>
          <span class="fix-row-body">
            <span class="fix-row-title">{mask.text(f.business.title)}</span>
            <span class="fix-row-meta">{meta}</span>
          </span>
        </div>
        <div class="fix-row-actions">
          <span class="fix-row-note">Left out of what you share</span>
          {onTriage && (
            <button type="button" class="btn btn--small" onClick={() => set({ ...entry, excluded: undefined })}>
              Include again
            </button>
          )}
        </div>
      </li>
    );
  }
  return (
    <li class="fix-row">
      <div class="fix-row-head">
        <span class="fix-row-n" aria-hidden="true">{n}</span>
        <span class="fix-row-body">
          <span class="fix-row-title">{mask.text(f.business.title)}</span>
          <span class="fix-row-meta">{meta}</span>
          {row.retest === 'still' && <span class="fix-row-how fix-row-how--still">Seen again in this run.</span>}
          {row.retest === 'untested' && row.how && <span class="fix-row-how fix-row-how--untested">{mask.text(row.how)}</span>}
        </span>
      </div>
      {onTriage && (
        <div class="fix-row-actions">
          <span class="prio" role="group" aria-label={`Priority of fix ${n}`}>
            {PRIORITIES.map((p) => (
              <button key={p} type="button" aria-pressed={row.priority === p} onClick={() => set({ ...entry, priority: row.priority === p ? undefined : p })}>
                {PRIORITY_WORDS[p]}
              </button>
            ))}
          </span>
          <button type="button" class="btn btn--small" onClick={() => set({ ...entry, done: { t: Date.now(), by: 'manual' } })}>
            Done
          </button>
          <button type="button" class="btn btn--small" onClick={() => set({ ...entry, excluded: true })}>
            Leave out
          </button>
        </div>
      )}
    </li>
  );
}

function FixesTab(props: {
  list: FixList;
  triage: Triage;
  comparison: Comparison | null;
  onTriage: ((key: string, e: TriageEntry) => void) | null;
  engagement: Pick<QaStep, 'status' | 'text'> | null;
  onOpenApi?: () => void;
}) {
  const { list, triage, comparison } = props;
  const asked = list.questions.filter((x) => triage[questionKey(x)]?.asked).length;
  const rows = triageRows(list, { triage, comparison });
  const open = rows.filter((r) => r.state === 'open');
  const out = rows.filter((r) => r.state === 'excluded');
  const done = rows.filter((r) => r.state === 'done');
  const number = new Map(open.map((r, i) => [r.key, i + 1]));
  const row = (r: TriageRow) => <FixRow key={r.key} row={r} n={number.get(r.key) ?? null} triage={triage} onTriage={props.onTriage} />;
  const byPriority = PRIORITIES.map((p) => [p, open.filter((r) => r.priority === p).length] as const).filter(([, n]) => n);
  const none = open.filter((r) => !r.priority).length;
  const q = asked;
  // Clicks on API campaigns with no Engagement from the browser: the account manager looks in DY's
  // API logs first, and the mark decides what Share says.
  const toCheck = props.engagement?.status === 'missed' ? (
    <section class="card fix-check" aria-label="Before you share">
      <span class="fix-check-title">Before you share: check the API clicks</span>
      <span class="fix-check-text">{props.engagement.text}</span>
      <span class="fix-check-text">Not in the logs adds a fix here; found there adds it to what’s working.</span>
      {props.onOpenApi && (
        <button type="button" class="btn btn--small" onClick={props.onOpenApi}>
          Open the API page
        </button>
      )}
    </section>
  ) : null;
  const questions = list.questions.length ? (
    <section class="fix-group" aria-label="Questions for the site’s team">
      <h2 class="fix-group-title">Questions ({list.questions.length})</h2>
      <p class="fix-q-hint">Sent only once you ask them: answer what you can yourself first.</p>
      <ul class="fix-rows">
        {list.questions.map((x) => {
          const key = questionKey(x);
          const on = !!triage[key]?.asked;
          return (
            <li key={key} class={`fix-q${on ? ' fix-q--on' : ''}`}>
              <span class="fix-row-title">{x.title}</span>
              <span class="fix-row-meta">{x.business}</span>
              {props.onTriage && (
                <span class="fix-row-actions fix-q-actions">
                  {on ? (
                    <>
                      <span class="fix-row-note">Asked in what you share</span>
                      <button type="button" class="btn btn--small" onClick={() => props.onTriage!(key, { ...triage[key], asked: false })}>
                        Don’t ask
                      </button>
                    </>
                  ) : (
                    <button type="button" class="btn btn--small" onClick={() => props.onTriage!(key, { ...triage[key], asked: true })}>
                      Ask them
                    </button>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  ) : null;
  if (!rows.length)
    return (
      <div class="fixes-tab">
        {toCheck}
        <p class="empty">Nothing to fix in this run.</p>
        {questions}
      </div>
    );
  return (
    <div class="fixes-tab">
      <p class="lead">What Share sends, in the order it sends it. Set a priority, mark a fix done, or leave it out. Your choices are kept for this site and carry over to the next run.</p>
      {toCheck}
      {comparison ? (
        RETEST_GROUPS.map((g) => {
          const items = open.filter((r) => (r.retest ?? 'new') === g.state);
          return items.length ? (
            <section key={g.state ?? 'none'} class="fix-group" aria-label={g.title}>
              <h2 class="fix-group-title">
                {g.title} ({items.length})
              </h2>
              <ol class="fix-rows">{items.map(row)}</ol>
            </section>
          ) : null;
        })
      ) : open.length ? (
        <ol class="fix-rows">{open.map(row)}</ol>
      ) : null}
      {out.length > 0 && (
        <section class="fix-group" aria-label="Left out">
          <h2 class="fix-group-title">Left out ({out.length})</h2>
          <ul class="fix-rows">{out.map(row)}</ul>
        </section>
      )}
      <section class="fix-group" aria-label={comparison ? 'Fixed or done' : 'Done'}>
        <h2 class="fix-group-title">
          {comparison ? 'Fixed or done' : 'Done'} ({done.length})
        </h2>
        {done.length ? <ul class="fix-rows">{done.map(row)}</ul> : <p class="fix-empty">Fixes you mark done land here. The next run confirms them, or brings them back if DY still sees the problem.</p>}
      </section>
      {questions}
      <section class="card fixes-sum">
        <span class="fixes-sum-title">
          Share sends {open.length} {open.length === 1 ? 'fix' : 'fixes'}
          {q ? ` and ${q} ${q === 1 ? 'question' : 'questions'}` : ''}
        </span>
        <span class="fixes-sum-text">
          {[...byPriority.map(([p, n]) => `${n} ${PRIORITY_WORDS[p]}`), none && byPriority.length ? `${none} with no priority` : null, out.length ? `${out.length} left out` : null, done.length ? `${done.length} done` : null, list.questions.length > asked ? `${list.questions.length - asked} ${list.questions.length - asked === 1 ? 'question' : 'questions'} not asked` : null]
            .filter(Boolean)
            .join(', ') || 'No priorities set yet.'}
        </span>
      </section>
    </div>
  );
}

function CompareCard({ c }: { c: Comparison }) {
  const stat = (n: number, word: string, kind: string) => (
    <span class={`cmp-stat cmp-stat--${kind}`}>
      <b>{n}</b>
      {word}
    </span>
  );
  return (
    <section class="cmp" aria-label="Since the last run">
      <span class="cmp-head">
        <span>Since the last run</span>
        <span class="cmp-when">{when(c.against.since)}</span>
      </span>
      <span class="cmp-stats">
        {stat(c.counts.fixed, 'Fixed', 'ok')}
        {stat(c.counts.still, 'Still there', 'differs')}
        {stat(c.counts.untested, 'Not re-tested', 'none')}
        {stat(c.counts.new, 'New', 'none')}
      </span>
    </section>
  );
}

function RunsList({ runs, shown, onOpen, onDelete }: { runs: QaRun[]; shown: string | null; onOpen: (id: string) => void; onDelete: ((id: string) => void) | null }) {
  // Delete asks first, on the row itself: a deleted run can't come back.
  const [asking, setAsking] = useState<string | null>(null);
  return (
    <section class="runs" aria-label="Runs on this site">
      <h2 class="fix-group-title">Runs on this site</h2>
      <ul class="runs-list">
        {runs.map((r) => (
          <li key={r.id} class={asking === r.id ? 'runs-row runs-row--asking' : 'runs-row'}>
            <button type="button" class="runs-item" aria-current={r.id === shown ? 'true' : undefined} onClick={() => onOpen(r.id)}>
              <span class="runs-when">
                {when(r.since)} to {clock(r.until).slice(0, 5)}
              </span>
              <span class="runs-what">
                {r.loads} page {r.loads === 1 ? 'load' : 'loads'} · {r.fixes.fixes.length} {r.fixes.fixes.length === 1 ? 'fix' : 'fixes'}
                {r.fixes.questions.length ? `, ${r.fixes.questions.length} ${r.fixes.questions.length === 1 ? 'question' : 'questions'}` : ''}
              </span>
              {r.id === shown && <span class="runs-shown">Shown</span>}
            </button>
            {onDelete && asking !== r.id && (
              <button type="button" class="link runs-delete" aria-label={`Delete the run from ${when(r.since)}`} onClick={() => setAsking(r.id)}>
                Delete
              </button>
            )}
            {onDelete && asking === r.id && (
              <div class="runs-confirm" role="group" aria-label="Delete this run?">
                <span class="runs-confirm-text">Delete this run? Its steps and fixes go for good, and the next run compares with the one before it.</span>
                <span class="runs-confirm-actions">
                  <button
                    type="button"
                    class="btn btn--danger"
                    onClick={() => {
                      onDelete(r.id);
                      setAsking(null);
                    }}
                  >
                    Delete run
                  </button>
                  <button type="button" class="link" onClick={() => setAsking(null)}>
                    Cancel
                  </button>
                </span>
              </div>
            )}
          </li>
        ))}
      </ul>
      <p class="note">The last 10 runs per site, kept in this browser.</p>
    </section>
  );
}

export interface QaPageProps {
  /** The run going on now, or a file's journey. Null when none is going. */
  report: QaReport | null;
  /** A saved run on screen while none is going. */
  saved: QaRun | null;
  /** This site's saved runs, newest first. */
  runs: QaRun[];
  /** Against the last run, when there is one. */
  comparison: Comparison | null;
  /** This run's fixes, before the account manager's choices, for the Fixes tab. Built on demand. */
  fixes: (() => FixList) | null;
  triage: Triage;
  onTriage: ((key: string, e: TriageEntry) => void) | null;
  site: string | null;
  onStart: () => void;
  onStop: () => void;
  onSkip: (id: QaStepId, skip: boolean) => void;
  onOpenRun: (id: string) => void;
  /** The fix list Share sends, for Share and each finding's Copy as ticket. */
  share: (() => FixList) | null;
  /** Opens the API page, where clicks are checked in DY's API logs. */
  onOpenApi?: () => void;
  /** The implementation validation ticket for the run on screen, built on the click. */
  ticket?: (() => ValidationTicket) | null;
  /** The watched tab, for the Login step's Fill the sign-in form. */
  tabId?: number | null;
  /** Deletes a saved run, once confirmed on its row. */
  onDeleteRun?: ((id: string) => void) | null;
}

export function QaPage(props: QaPageProps) {
  const q = props.report;
  const saved = q ? null : props.saved;
  const mask = useMask();
  const file = useFile();
  const [tab, setTab] = useState<'steps' | 'fixes'>('steps');
  // The saved test login goes into the validation ticket only, never the other outputs.
  const testLogin = useStored<TestLogin>('local', props.site ? loginKey(props.site) : null);
  const c = props.comparison;
  if (!q && !saved) {
    return (
      <>
        <PageHeader title="Go-live QA">A checklist that fills itself as you browse a test journey. Each step ticks once the tool has seen it pass.</PageHeader>
        <section class="card qa-start">
          <p class="lead">Before you start, clear this site’s cookies in Chrome so the first visit is new, then start here and open the home page.</p>
          <button type="button" class="btn btn--primary" onClick={props.onStart}>
            Start the QA journey
          </button>
          <p class="note">Only what happens after you start counts. It watches only: you browse, add to the cart and place the test order yourself.</p>
        </section>
        <ol class="qa-steps qa-steps--preview">
          {QA_STEPS.map((s) => (
            <li key={s.id} class="qa-step qa-step--todo">
              <div class="qa-step-head">
                <StepIcon status="todo" />
                <span class="qa-step-body">
                  <span class="qa-step-title">
                    {s.title}
                    {s.optional && <span class="qa-step-word">Optional</span>}
                  </span>
                  <span class="qa-step-text">{s.wants}</span>
                </span>
              </div>
            </li>
          ))}
        </ol>
      </>
    );
  }
  const done = q ? q.done : saved!.done;
  const total = q ? q.total : saved!.total;
  const loads = q ? q.loads : saved!.loads;
  const statuses = q ? q.steps.map((s) => s.status) : saved!.steps.map((s) => s.status);
  const complete = total > 0 && done === total;
  const checklist = () => (q ? mask.text(qaNote(q, props.site, stampOf)) : mask.text(savedNote(saved!, props.site)));
  const loadsText = `${loads} page ${loads === 1 ? 'load' : 'loads'}`;
  const where = file ? `${file.name} · ${loadsText}` : q ? `Started ${clock(q.since)} · ${loadsText}` : `Ended ${when(saved!.until).replace(/^Today, /, '')} · ${loadsText}`;
  const list = tab === 'fixes' && props.fixes ? props.fixes() : null;
  const latest = props.runs[0]?.id ?? null;
  return (
    <ShareContext.Provider value={props.share}>
      <PageHeader
        title="Go-live QA"
        where={where}
        aside={
          <span class="title-aside">
            <Capsule kind={statuses.some((s) => s === 'differs' || s === 'missed') ? 'differs' : complete ? 'ok' : 'none'}>{done} of {total}</Capsule>
            {props.share && <ShareMenu list={props.share} plainText={checklist} plainLabel="Copy the checklist as plain text" ticket={props.ticket ?? null} ticketLogin={testLogin} />}
          </span>
        }
      >
        {file
          ? 'The journey in this file, step by step. A step it doesn’t cover says what to do when recording one.'
          : q
            ? 'Browse the journey: home, a category, a product with an Add to Cart, the cart, a test order, and a login. Each step ticks once the tool has seen it pass.'
            : null}
      </PageHeader>
      {saved && (
        <section class="card qa-saved">
          <span class="qa-saved-title">{saved.id === latest ? 'Run saved' : `A run from ${when(saved.since)}`}</span>
          <span class="qa-saved-text">
            {saved.id === latest
              ? `${ENDED[saved.endedBy](clock(saved.until).slice(0, 5))} It stays here, and under Runs on this site, after you close the tab or start the next run. Share works on it as before.`
              : `It ran from ${clock(saved.since).slice(0, 5)} to ${clock(saved.until).slice(0, 5)}. Share sends this run’s fixes.`}
          </span>
          <span class="qa-actions">
            <button type="button" class="btn btn--primary" onClick={props.onStart}>
              Start the next run
            </button>
            {saved.id !== latest && latest && (
              <button type="button" class="btn" onClick={() => props.onOpenRun(latest)}>
                Show the latest run
              </button>
            )}
          </span>
          {saved.id === latest && <span class="note">The next run is compared with this one as you browse, so you see what the site’s team fixed.</span>}
        </section>
      )}
      {c && <CompareCard c={c} />}
      {q && (
        <div class="qa-bar qa-bar--big" aria-hidden="true">
          <i style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
        </div>
      )}
      {props.fixes && (
        <div class="qa-tabs" role="tablist" aria-label="Go-live QA views">
          <button type="button" role="tab" aria-selected={tab === 'steps'} onClick={() => setTab('steps')}>
            Steps
          </button>
          <button type="button" role="tab" aria-selected={tab === 'fixes'} onClick={() => setTab('fixes')}>
            Fixes
          </button>
        </div>
      )}
      {tab === 'fixes' && list ? (
        <FixesTab list={list} triage={props.triage} comparison={c} onTriage={props.onTriage} engagement={(q ?? saved)?.steps.find((s) => s.id === 'engagement') ?? null} onOpenApi={q && !file ? props.onOpenApi : undefined} />
      ) : (
        <ol class="qa-steps">
          {q
            ? q.steps.map((s) => <Step key={s.id} s={s} was={c?.steps[s.id]} onSkip={(skip) => props.onSkip(s.id, skip)} site={file ? null : props.site} tabId={props.tabId ?? null} />)
            : saved!.steps.map((s) => <SavedStep key={s.id} s={s} was={c?.steps[s.id]} />)}
        </ol>
      )}
      {q && !file && (
        <div class="actions qa-actions">
          <button type="button" class="btn" onClick={props.onStop}>
            End the journey
          </button>
        </div>
      )}
      {!q && props.runs.length > 0 && <RunsList runs={props.runs} shown={saved?.id ?? null} onOpen={props.onOpenRun} onDelete={props.onDeleteRun ?? null} />}
    </ShareContext.Provider>
  );
}

/** A saved run's checklist as plain text, like qaNote for a run going on now. */
/** How a saved run ended, at a time. */
const ENDED: Record<QaRun['endedBy'], (at: string) => string> = {
  button: (at) => `You ended it at ${at}.`,
  'tab-closed': (at) => `Its tab closed at ${at}, before End, so it was kept from that tab’s visit.`,
  'left-site': (at) => `Its tab left the site at ${at}, before End, so it was kept from that tab’s visit.`,
  restart: (at) => `Chrome closed at ${at}, before End, so it was kept from that tab’s visit.`,
};

function savedNote(r: QaRun, site: string | null): string {
  const lines = [`Go-live QA${site ? ` on ${site}` : ''}: ${r.done} of ${r.total} steps seen pass (${new Date(r.since).toLocaleString('en-GB')} to ${clock(r.until)}, ${r.loads} page loads)`, ''];
  for (const s of r.steps) lines.push(`${s.status === 'ok' ? '✓' : s.status === 'na' ? '–' : s.status === 'todo' ? '○' : '✕'} ${s.title}: ${QA_STATUS_WORDS[s.status]}. ${s.text}`);
  lines.push('', `${r.version ? `Implementation Atomiser ${r.version}` : 'Implementation Atomiser'}`);
  return lines.join('\n');
}
