// The go-live QA journey: a checklist that fills itself as the TAM browses a test journey. Each
// step ticks once the tool has seen it pass. Ending a run keeps it for the site, so it can be
// shared later and the next run can say what the site's team fixed. The Fixes tab lists what Share
// sends, with the account manager's priority, done and leave-out choices. From src/checks/qa.ts
// and src/checks/qa-runs.ts.

import { useEffect, useState } from 'preact/hooks';
import { stampOf } from '../checks/notes.ts';
import { QA_STATUS_WORDS, QA_STEPS, qaNote, type QaReport, type QaStatus, type QaStep, type QaStepId } from '../checks/qa.ts';
import type { FixItem, FixList } from '../checks/fixes.ts';
import { ticketMarkdown, type FixEdits } from '../checks/share.ts';
import { componentOf, ticketOf } from '../checks/tickets.ts';
import type { ValidationTicket } from '../checks/validation-ticket.ts';
import {
  PRIORITIES, PRIORITY_WORDS, questionKey, triageRows, type Comparison, type QaRun, type QaRunStep, type Triage, type TriageEntry, type TriageRow,
} from '../checks/qa-runs.ts';
import { loginKey, type TestLogin } from '../shared/recheck.ts';
import type { LoginResult, ToBridge } from '../shared/messages.ts';
import { Capsule, CheckRow, CopyButton, PageHeader, ReplayIcon, reportAttrs, ShareContext, StatusIcon, useFile, useMask, useStored, type PageId } from './parts.tsx';
import { stepTitle, type PlanStep } from '../checks/recording.ts';
import { pathText, type StepKind } from '../shared/recheck.ts';
import type { RunControl } from '../shared/messages.ts';
import { runner, type RunState } from './runner.ts';
import { VisitorIcon } from './new-visitor.tsx';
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

/**
 * Which steps the TAM left open, by run and step. No step opens by itself (Oscar, 15 Dec): each
 * stays as it was left, across tabs and panel reopenings, until Chrome closes.
 */
const OPEN_KEY = 'qaOpenSteps';
const openSteps = new Map<string, boolean>();
let openRead: Promise<void> | null = null;
function readOpen(): Promise<void> {
  openRead ??= (async () => {
    try {
      const r = await chrome.storage.session.get(OPEN_KEY);
      for (const [k, v] of Object.entries((r[OPEN_KEY] ?? {}) as Record<string, boolean>)) if (!openSteps.has(k)) openSteps.set(k, !!v);
    } catch {
      // Kept for this panel only.
    }
  })();
  return openRead;
}
function keepOpen(key: string, open: boolean): void {
  openSteps.delete(key);
  openSteps.set(key, open);
  // The latest 300 are plenty: 9 steps a run.
  const kept = Object.fromEntries([...openSteps].slice(-300));
  try {
    void chrome.storage.session.set({ [OPEN_KEY]: kept }).catch(() => undefined);
  } catch {
    // Kept for this panel only.
  }
}

/** The tab where a check can be validated: where its evidence is. */
function tabOf(id: string): PageId | null {
  if (id.startsWith('identity.') || id.startsWith('consent.') || id === 'api.first-cookies') return 'identity';
  if (id.startsWith('context.') || id === 'skus-as-numbers') return 'context';
  if (id.startsWith('event.') || id.startsWith('events.')) return 'events';
  if (id.startsWith('api.')) return 'api';
  if (id.startsWith('setup.')) return 'setup';
  if (id.startsWith('errors.')) return 'errors';
  return null;
}

/** What a passed test judged, short enough to sit beside its name: "365 days", "Match". */
function valueOf(c: QaStep['checks'][number]): string | null {
  if (c.value) return c.value;
  const d = c.detail.replace(/\.$/, '');
  return c.status === 'ok' && d.length <= 24 ? d : null;
}

/** "6 of 7 tests pass", with those it couldn't judge. */
function passText(s: QaStep): string {
  const ok = s.checks.filter((c) => c.status === 'ok').length;
  const judged = s.checks.filter((c) => c.status === 'ok' || c.status === 'differs').length;
  const open = s.checks.length - judged;
  return `${ok} of ${judged} ${judged === 1 ? 'test passes' : 'tests pass'}${open ? `, ${open} not judged` : ''}`;
}

/** One mark per page load: renewed or not. */
function LoadStrip({ loads }: { loads: NonNullable<QaStep['checks'][number]['loads']> }) {
  const ok = loads.filter((l) => l.ok).length;
  return (
    <div class="qa-loads">
      <div class="qa-loads-bar" role="img" aria-label={`${ok} of ${loads.length} page loads`}>
        {loads.map((l, i) => (
          <i key={i} class={l.ok ? 'qa-load--ok' : 'qa-load--no'} title={`${pathOf(l.url)} · ${clock(l.t)}`} />
        ))}
      </div>
      <div class="qa-loads-key">
        <span>First {clock(loads[0].t).slice(0, 5)}</span>
        <span>Renewed on {ok} · not on {loads.length - ok}</span>
        <span>Last {clock(loads.at(-1)!.t).slice(0, 5)}</span>
      </div>
    </div>
  );
}

function Step({ s, was, onSkip, site, tabId, waiting, run, onValidate, onOpenApi }: {
  s: QaStep;
  was?: QaStatus;
  onSkip: ((skip: boolean) => void) | null;
  site?: string | null;
  tabId?: number | null;
  waiting?: boolean;
  /** The run it belongs to, for keeping it open or closed. */
  run: string;
  onValidate?: ((page: PageId, checks: string[]) => void) | null;
  onOpenApi?: () => void;
}) {
  const key = `${run}:${s.id}`;
  const [open, setOpenState] = useState(() => openSteps.get(key) ?? false);
  useEffect(() => {
    let alive = true;
    void readOpen().then(() => {
      const kept = openSteps.get(key);
      if (alive && kept !== undefined) setOpenState(kept);
    });
    return () => {
      alive = false;
    };
  }, [key]);
  const setOpen = (v: boolean) => {
    setOpenState(v);
    keepOpen(key, v);
  };
  const mask = useMask();
  // The test login stays in view on the Login step until the step passes.
  const login = s.id === 'login' && !!site && s.status !== 'ok' && s.status !== 'na';
  const failed = s.status === 'differs' && s.checks.some((c) => c.status === 'differs');
  const first = s.checks.find((c) => c.status === 'differs');
  return (
    <li class={`qa-step qa-step--${s.status}`} {...reportAttrs({ kind: 'step', id: `qa.${s.id}`, label: s.title, status: s.status, detail: s.text, load: s.page })}>
      <button type="button" class="qa-step-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <StepIcon status={s.status} />
        <span class="qa-step-body">
          <span class="qa-step-title">
            {s.title}
            <span class={waiting ? 'qa-step-word qa-step-word--you' : 'qa-step-word'}>{waiting ? 'Waiting for you' : (s.word ?? stepWord(s.status, was, s.optional))}</span>
          </span>
          <span class="qa-step-text">{mask.text(s.text)}</span>
          {failed && first && (
            <span class="qa-step-meta">
              <span class="qa-comp" title="The likely component">{componentOf(first.id)}</span>
              <span>{passText(s)}</span>
            </span>
          )}
        </span>
        <svg class={open ? 'qa-chev qa-chev--open' : 'qa-chev'} aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 6l6 6-6 6" />
        </svg>
      </button>
      {s.goTo === 'api' && onOpenApi && (
        <button type="button" class="link qa-step-go" onClick={onOpenApi}>
          Check on API calls ›
        </button>
      )}
      {login && <QaLogin site={site!} tabId={tabId ?? null} />}
      {open && (
        <div class="qa-step-detail">
          {s.checks.length > 0 && (
            <ul class="checks checks--bare">
              {s.checks.map((c, i) => {
                const to = c.status === 'differs' && onValidate ? tabOf(c.id) : null;
                return (
                  <CheckRow
                    key={`${c.id}:${i}`}
                    c={c}
                    evidence={s.page ? { t: s.page.t, url: s.page.url, what: 'Page load' } : null}
                    value={valueOf(c)}
                    before={c.loads && c.loads.length > 1 && c.status === 'differs' ? <LoadStrip loads={c.loads} /> : null}
                    extra={to ? (
                      <button type="button" class="link qa-validate" onClick={() => onValidate!(to, [c.id])}>
                        Validate on {PAGE_WORD[to] ?? to} →
                      </button>
                    ) : null}
                  />
                );
              })}
            </ul>
          )}
          {s.note && (
            <p class="qa-step-note">
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v6M12 7.5h.01" />
              </svg>
              <span>{mask.text(s.note)}</span>
            </p>
          )}
          <p class="note">
            <span class="dsi-label">Ticks when</span> {s.wants}
          </p>
          {s.page && (
            <p class="note dsi-mono">
              {mask.text(pathOf(s.page.url))} · {clock(s.page.t)}
            </p>
          )}
          {s.status !== 'ok' && onSkip && (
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
    <li class={`qa-step qa-step--${s.status}`} {...reportAttrs({ kind: 'step', id: `qa.${s.id}`, label: s.title, status: s.status, detail: s.text })}>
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

function FixRow(props: {
  row: TriageRow;
  n: number | null;
  onTriage: ((key: string, e: TriageEntry) => void) | null;
  triage: Triage;
  list: FixList;
  open: boolean;
  onToggle: () => void;
  edit: string | null;
  onEdit: ((text: string | null) => void) | null;
  onShow: (() => void) | null;
}) {
  const { row, n, onTriage } = props;
  const mask = useMask();
  const f = row.fix;
  const entry = props.triage[row.key] ?? {};
  const set = (e: TriageEntry) => onTriage?.(row.key, e);
  const who = f.business.who.replace(/^Fixed by your /, '');
  const meta = [PAGE_WORD[f.page] ?? f.page, who.charAt(0).toUpperCase() + who.slice(1), row.retest === 'untested' ? null : f.business.seen].filter(Boolean).join(' · ');
  const report = reportAttrs({ kind: 'fix', id: `fix.${row.key}`, label: f.business.title, status: `fix-${row.state}`, detail: [meta, row.how].filter(Boolean).join('. ') });
  if (row.state === 'done') {
    const retest = row.done?.by === 'retest' || row.retest === 'fixed';
    return (
      <li class="fix-row fix-row--done" {...report}>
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
      <li class="fix-row fix-row--out" {...report}>
        <div class="fix-row-head">
          <span class="fix-row-n" aria-hidden="true">–</span>
          <span class="fix-row-body">
            <span class="fix-row-comp">{(f.ticket ?? ticketOf(f)).component}</span>
            <span class="fix-row-title">{mask.text((f.ticket ?? ticketOf(f)).title)}</span>
            <span class="fix-row-meta"><Inline text={f.developer.seen} /></span>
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
  const t = f.ticket ?? ticketOf(f);
  const edited = props.edit ?? null;
  const written = !!t.fix?.length || !!edited;
  const open = props.open;
  const copyText = () => ticketMarkdown(props.list, { ...f, ...(row.priority ? { priority: row.priority } : {}) }, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, edit: edited });
  return (
    <li class={`fix-row fix-row--ticket${open ? ' fix-row--open' : ''}`} {...report}>
      <button type="button" class="fix-row-head fix-row-toggle" aria-expanded={open} onClick={props.onToggle}>
        <span class="fix-row-n" aria-hidden="true">{n}</span>
        <span class="fix-row-body">
          <span class="fix-row-comp">{t.component}</span>
          <span class="fix-row-title">{mask.text(t.title)}</span>
          <span class="fix-row-meta">
            {row.retest === 'untested' ? 'Not re-tested yet' : <Inline text={f.developer.seen} />} · {written ? 'Includes the fix' : <span class="fix-row-nofix">No fix: add your own</span>}
          </span>
          {row.retest === 'still' && <span class="fix-row-how fix-row-how--still">Seen again in this run.</span>}
          {row.retest === 'untested' && row.how && <span class="fix-row-how fix-row-how--untested">{mask.text(row.how)}</span>}
        </span>
        {row.priority && <span class={`fix-row-prio fix-row-prio--${row.priority}`}>{PRIORITY_WORDS[row.priority]}</span>}
      </button>
      {open && (
        <div class="fix-open">
          {onTriage && (
            <div class="fix-open-prio">
              <span class="fix-open-label">Priority</span>
              <span class="prio" role="group" aria-label={`Priority of fix ${n}`}>
                {PRIORITIES.map((p) => (
                  <button key={p} type="button" aria-pressed={row.priority === p} onClick={() => set({ ...entry, priority: row.priority === p ? undefined : p })}>
                    {PRIORITY_WORDS[p]}
                  </button>
                ))}
              </span>
            </div>
          )}
          <TicketPreview fix={f} edit={edited} onEdit={props.onEdit} />
          <div class="fix-open-bar">
            <CopyButton label="Copy ticket" title="Copy this ticket in Markdown, for Jira, GitHub or Linear" text={copyText} />
            {props.onShow && (
              <button type="button" class="btn btn--small" onClick={props.onShow}>
                Show on {PAGE_WORD[f.page] ?? f.page} →
              </button>
            )}
            {onTriage && (
              <button type="button" class="link fix-open-out" onClick={() => set({ ...entry, excluded: true })}>
                Leave out
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

/** Text with `code` spans, as the ticket writes it. */
function Inline({ text }: { text: string }) {
  const mask = useMask();
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) => (part.startsWith('`') && part.endsWith('`') && part.length > 1 ? <code key={i}>{mask.text(part.slice(1, -1))}</code> : <span key={i}>{mask.text(part)}</span>))}
    </>
  );
}

/** The ticket as the developer gets it, with ✎ to edit its fix for this ticket only. */
function TicketPreview(props: { fix: FixItem; edit: string | null; onEdit: ((text: string | null) => void) | null }) {
  const t = props.fix.ticket ?? ticketOf(props.fix);
  const [editing, setEditing] = useState(false);
  const written = (t.fix ?? []).map((p) => p.text ?? '').filter(Boolean).join(' ');
  const [draft, setDraft] = useState(props.edit ?? written);
  const save = () => {
    const v = draft.trim();
    props.onEdit?.(v && v !== written ? v : null);
    setEditing(false);
  };
  return (
    <div class="ticket">
      <p class="ticket-line">
        <b>What we saw.</b> <Inline text={t.saw.join(' ')} />
      </p>
      {t.evidence && <pre class="ticket-code">{t.evidence.text}</pre>}
      <p class="ticket-line">
        <b>DY’s rule.</b> <Inline text={t.rule} />
        {t.docs && (
          <>
            {' '}
            <a href={t.docs.url} target="_blank" rel="noreferrer">
              {t.docs.title} ↗
            </a>
          </>
        )}
      </p>
      <div class="ticket-fix">
        <div class="ticket-fix-head">
          <b>Fix</b>
          {props.onEdit && !editing && (
            <button type="button" class="link ticket-edit" aria-label="Edit the fix in this ticket" onClick={() => { setDraft(props.edit ?? written); setEditing(true); }}>
              ✎ Edit
            </button>
          )}
        </div>
        {editing ? (
          <div class="ticket-editor">
            <label class="sr-only" for="ticket-fix-text">The fix in this ticket</label>
            <textarea id="ticket-fix-text" rows={4} value={draft} onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)} placeholder="How to fix it, in your words" />
            <span class="ticket-note">Changes only this ticket. Nothing else is saved.</span>
            <span class="ticket-editor-bar">
              <button type="button" class="btn btn--small" onClick={save}>Done</button>
              {props.edit && (
                <button type="button" class="link" onClick={() => { props.onEdit?.(null); setEditing(false); }}>
                  Undo my edit
                </button>
              )}
            </span>
          </div>
        ) : props.edit ? (
          <p class="ticket-line"><Inline text={props.edit} /> <span class="ticket-note">(your edit)</span></p>
        ) : t.fix?.length ? (
          t.fix.map((p, i) => (
            <div key={i}>
              {p.text && <p class="ticket-line"><Inline text={p.text} /></p>}
              {p.code && <pre class="ticket-code">{p.code.text}</pre>}
            </div>
          ))
        ) : (
          <p class="ticket-line ticket-none">No fix written: the tool can see the problem but not its cause. ✎ to add one.</p>
        )}
      </div>
      <p class="ticket-line">
        <b>Done when.</b> <Inline text={t.done} />
      </p>
    </div>
  );
}

function FixesTab(props: {
  list: FixList;
  triage: Triage;
  comparison: Comparison | null;
  onTriage: ((key: string, e: TriageEntry) => void) | null;
  engagement: Pick<QaStep, 'status' | 'text'> | null;
  onOpenApi?: () => void;
  /** The row to open: the one the account manager left for another page. */
  focus?: string | null;
  edits: FixEdits;
  onEdit: ((key: string, text: string | null) => void) | null;
  onShow: ((key: string, fix: FixItem) => void) | null;
}) {
  const { list, triage, comparison } = props;
  const [openKey, setOpenKey] = useState<string | null>(props.focus ?? null);
  const asked = list.questions.filter((x) => triage[questionKey(x)]?.asked).length;
  const rows = triageRows(list, { triage, comparison });
  const open = rows.filter((r) => r.state === 'open');
  const out = rows.filter((r) => r.state === 'excluded');
  const done = rows.filter((r) => r.state === 'done');
  const number = new Map(open.map((r, i) => [r.key, i + 1]));
  const row = (r: TriageRow) => (
    <FixRow
      key={r.key}
      row={r}
      n={number.get(r.key) ?? null}
      triage={triage}
      onTriage={props.onTriage}
      list={list}
      open={openKey === r.key}
      onToggle={() => setOpenKey((k) => (k === r.key ? null : r.key))}
      edit={props.edits[r.key] ?? null}
      onEdit={props.onEdit ? (text) => props.onEdit!(r.key, text) : null}
      onShow={props.onShow ? () => props.onShow!(r.key, r.fix) : null}
    />
  );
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
      <p class="lead">What Share sends, in this order. Open a fix to read its ticket, set its priority or leave it out. Fixes sort High to Low once every one has a priority.</p>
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
      {/* Fixes are done when a re-test finds them fixed, so the group shows only once there is one. */}
      {done.length > 0 && (
        <section class="fix-group" aria-label={comparison ? 'Fixed' : 'Done'}>
          <h2 class="fix-group-title">
            {comparison ? 'Fixed' : 'Done'} ({done.length})
          </h2>
          <ul class="fix-rows">{done.map(row)}</ul>
        </section>
      )}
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

function CompareCard({ c, live }: { c: Comparison; live?: boolean }) {
  const stat = (n: number, word: string, kind: string) => (
    <span class={`cmp-stat cmp-stat--${kind}`}>
      <b>{n}</b>
      {word}
    </span>
  );
  return (
    <section class="cmp" aria-label="Since the last run">
      <span class="cmp-head">
        <span>
          Since the last run{live && <span class="cmp-live"> · filling in</span>}
        </span>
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
                {r.replay ? ` · replay of ${clock(r.replay.of).slice(0, 5)}` : ''}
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
      <p class="note">The last 10 runs per site, kept in this browser. A replay is a run like any other: Share, priority and done work the same.</p>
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
  /** Start a run by hand: as a new visitor (the site cleared and the page opened again), or as the tab is. */
  onStart: (newVisitor: boolean) => void;
  onStop: () => void;
  /** Replay a saved run: the steps of its journey kept, as a new visitor or not. Null where it can't (a file, another site). */
  onReplay?: ((run: QaRun, steps: PlanStep[], newVisitor: boolean) => void) | null;
  /** The replay going on, or just ended, on this site. */
  replay?: RunState | null;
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
  /** The fix row to open on the Fixes tab, when the account manager comes back from another page. */
  focusFix?: string | null;
  /** The account manager's edits to fixes, for the tickets of this panel session only. */
  edits?: FixEdits;
  onEdit?: ((key: string, text: string | null) => void) | null;
  /** Opens the page that shows what a fix saw. */
  onShow?: ((key: string, fix: FixItem) => void) | null;
  /** Opens a tab to validate a failed test there, at that test. */
  onValidate?: ((page: PageId, checks: string[]) => void) | null;
  /** Opened from My accounts: Steps or Fixes, each time n changes. */
  view?: { tab: 'steps' | 'fixes'; n: number } | null;
}

export function QaPage(props: QaPageProps) {
  const q = props.report;
  const saved = q ? null : props.saved;
  const mask = useMask();
  const file = useFile();
  const [tab, setTab] = useState<'steps' | 'fixes'>(props.view?.tab ?? (props.focusFix ? 'fixes' : 'steps'));
  useEffect(() => {
    if (props.view) setTab(props.view.tab);
  }, [props.view?.n]);
  // The saved test login goes into the validation ticket only, never the other outputs.
  const testLogin = useStored<TestLogin>('local', props.site ? loginKey(props.site) : null);
  const c = props.comparison;
  if (!q && !saved) {
    return (
      <>
        <PageHeader title="Go-live QA">A checklist that fills itself as you browse a test journey. Each step ticks once the tool has seen it pass.</PageHeader>
        <section class="card qa-start">
          <p class="lead">Start as a new visitor: the tool clears this site’s cookies and storage in this tab, opens the page again, and starts watching. No need to clear cookies in Chrome first.</p>
          <span class="qa-actions">
            <button type="button" class="btn btn--primary" onClick={() => props.onStart(true)}>
              <VisitorIcon />
              Start as a new visitor
            </button>
            <button type="button" class="btn" onClick={() => props.onStart(false)}>
              Start as I am
            </button>
          </span>
          <p class="note">Only what happens after you start counts. It watches only: you browse, add to the cart and place the test order yourself. Your pages and clicks are kept with the run, so you can replay it later.</p>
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
  const rp = props.replay ?? null;
  const replaying = !!rp && rp.phase !== 'done';
  const done = q ? q.done : saved!.done;
  const total = q ? q.total : saved!.total;
  const loads = q ? q.loads : saved!.loads;
  const statuses = q ? q.steps.map((s) => s.status) : saved!.steps.map((s) => s.status);
  const complete = total > 0 && done === total;
  const checklist = () => (q ? mask.text(qaNote(q, props.site, stampOf)) : mask.text(savedNote(saved!, props.site)));
  const loadsText = `${loads} page ${loads === 1 ? 'load' : 'loads'}`;
  const where = file
    ? `${file.name} · ${loadsText}`
    : replaying
      ? `Replay of the ${clock(rp!.replayOfSince).slice(0, 5)} run · step ${Math.min(rp!.index + 1, rp!.total)} of ${rp!.total}`
      : q
        ? `Started ${clock(q.since)} · ${loadsText}`
        : `${saved!.replay ? 'Replay ended' : 'Ended'} ${when(saved!.until).replace(/^Today, /, '')} · ${loadsText}`;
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
            {props.share && <ShareMenu list={props.share} edits={props.edits} plainText={checklist} plainLabel="Copy the checklist as plain text" ticket={props.ticket ?? null} ticketLogin={testLogin} />}
          </span>
        }
      >
        {file
          ? 'The journey in this file, step by step. A step it doesn’t cover says what to do when recording one.'
          : replaying
            ? null
            : q
            ? 'Browse the journey: home, a category, a product with an Add to Cart, the cart, a test order, and a login. Each step ticks once the tool has seen it pass.'
            : null}
      </PageHeader>
      {replaying && <ReplayRunning run={rp!} />}
      {!replaying && rp?.message && <p class="note qa-replay-message" role="status">{rp.message}</p>}
      {saved && (
        <section class="card qa-saved">
          <span class="qa-saved-title">
            {saved.replay ? 'Replay saved as a new run' : saved.id === latest ? 'Run saved' : `A run from ${when(saved.since)}`}
          </span>
          <span class="qa-saved-text">
            {saved.replay
              ? replayText(saved)
              : saved.id === latest
                ? `${ENDED[saved.endedBy](clock(saved.until).slice(0, 5))} When the site’s team says they’ve fixed things, replay it: the tool repeats this journey in a window of its own, and the replay is compared with this run.`
                : `It ran from ${clock(saved.since).slice(0, 5)} to ${clock(saved.until).slice(0, 5)}. Share sends this run’s fixes.`}
          </span>
          {saved.replay && saved.replay.pauses.length + saved.replay.problems.length > 0 && (
            <ul class="qa-replay-notes">
              {[...saved.replay.pauses, ...saved.replay.problems].map((t, i) => (
                <li key={i}>{mask.text(t)}</li>
              ))}
            </ul>
          )}
          {!replaying && (
            <ReplayOffer
              key={saved.id}
              run={saved}
              canReplay={!file && !!props.onReplay}
              again={!!saved.replay}
              onReplay={props.onReplay ?? null}
              onStart={() => props.onStart(false)}
              latest={saved.id === latest ? null : latest}
              onOpenLatest={() => latest && props.onOpenRun(latest)}
            />
          )}
        </section>
      )}
      {c && <CompareCard c={c} live={replaying} />}
      {q && !replaying && (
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
        <FixesTab
          list={list}
          triage={props.triage}
          comparison={c}
          onTriage={props.onTriage}
          engagement={(q ?? saved)?.steps.find((s) => s.id === 'engagement') ?? null}
          onOpenApi={q && !file ? props.onOpenApi : undefined}
          focus={props.focusFix ?? null}
          edits={props.edits ?? {}}
          onEdit={props.onEdit ?? null}
          onShow={props.onShow ?? null}
        />
      ) : (
        <ol class="qa-steps">
          {q
            ? q.steps.map((s) => (
                <Step key={s.id} s={s} was={c?.steps[s.id]} onSkip={replaying ? null : (skip) => props.onSkip(s.id, skip)} site={file || replaying ? null : props.site} tabId={props.tabId ?? null} waiting={replaying && rp!.pause?.reason === 'order' && s.id === 'confirmation'} run={`${file ? file.name : props.site ?? ''}:${q.since}`} onValidate={replaying ? null : props.onValidate ?? null} onOpenApi={props.onOpenApi} />
              ))
            : saved!.steps.map((s) => <SavedStep key={s.id} s={s} was={c?.steps[s.id]} />)}
        </ol>
      )}
      {replaying && <p class="note">Steps tick from the replay’s window only. Your own tabs keep their own visits.</p>}
      {q && !file && !replaying && (
        <div class="actions qa-actions">
          <button type="button" class="btn" onClick={props.onStop}>
            End the journey
          </button>
        </div>
      )}
      {!q && !replaying && props.runs.length > 0 && <RunsList runs={props.runs} shown={saved?.id ?? null} onOpen={props.onOpenRun} onDelete={props.onDeleteRun ?? null} />}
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
  replay: (at) => `The replay ended at ${at}.`,
};

function savedNote(r: QaRun, site: string | null): string {
  const lines = [`Go-live QA${site ? ` on ${site}` : ''}: ${r.done} of ${r.total} steps seen pass (${new Date(r.since).toLocaleString('en-GB')} to ${clock(r.until)}, ${r.loads} page loads)`, ''];
  for (const s of r.steps) lines.push(`${s.status === 'ok' ? '✓' : s.status === 'na' ? '–' : s.status === 'todo' ? '○' : '✕'} ${s.title}: ${QA_STATUS_WORDS[s.status]}. ${s.text}`);
  lines.push('', `${r.version ? `Implementation Atomiser ${r.version}` : 'Implementation Atomiser'}`);
  return lines.join('\n');
}

const STEP_TAG: Record<StepKind, string> = { page: 'Page', consent: 'Click', cart: 'Click', click: 'Click', login: 'Login', optout: 'Click', order: '' };

/** How a replay went, in a sentence or two. */
function replayText(r: QaRun): string {
  const p = r.replay!;
  const of = clock(p.of).slice(0, 5);
  const mins = Math.max(1, Math.round((r.until - r.since) / 60_000));
  const went = p.stopped
    ? `It stopped after ${p.done} of ${p.steps} steps of the ${of} run: ${p.stopped.replace(/^Stopped:?\s*/i, '').replace(/\.$/, '')}.`
    : `All ${p.steps} steps of the ${of} run went through in about ${mins} ${mins === 1 ? 'minute' : 'minutes'}${p.newVisitor ? ', as a new visitor' : ''}.`;
  const you = p.pauses.length ? ` It needed you ${p.pauses.length === 1 ? 'once' : `${p.pauses.length} times`}.` : '';
  return `${went}${you} What it confirmed fixed is marked done on the Fixes tab.`;
}

/**
 * Replay this run: its journey, in the order the TAM went, each step one that can be left out.
 * Starts as a new visitor by default. The test order is shown as a hand-over, never run.
 */
function ReplayOffer(props: {
  run: QaRun;
  canReplay: boolean;
  again: boolean;
  onReplay: ((run: QaRun, steps: PlanStep[], newVisitor: boolean) => void) | null;
  onStart: () => void;
  latest: string | null;
  onOpenLatest: () => void;
}) {
  const mask = useMask();
  const journey = props.run.journey ?? [];
  const [out, setOut] = useState<Set<string>>(new Set());
  const [fresh, setFresh] = useState(true);
  const kept = journey.filter((s) => !out.has(s.key));
  const can = props.canReplay && kept.some((s) => s.kind === 'page');
  return (
    <>
      <span class="qa-actions">
        {props.canReplay && journey.length > 0 && (
          <button type="button" class="btn btn--primary" disabled={!can} onClick={() => props.onReplay?.(props.run, kept, fresh)}>
            <ReplayIcon />
            {props.again ? 'Replay again' : 'Replay this run'}
          </button>
        )}
        <button type="button" class={props.canReplay && journey.length > 0 ? 'btn' : 'btn btn--primary'} onClick={props.onStart}>
          Start the next run by hand
        </button>
        {props.latest && (
          <button type="button" class="btn" onClick={props.onOpenLatest}>
            Show the latest run
          </button>
        )}
      </span>
      {props.canReplay && journey.length === 0 && <span class="note">This run kept no pages to replay (runs saved before 0.7.8 didn’t). The next run you make can be replayed.</span>}
      {props.canReplay && journey.length > 0 && (
        <div class="qa-replay">
          <span class="fix-group-title">What the replay repeats ({kept.filter((s) => s.kind !== 'order').length} {kept.length === 1 ? 'step' : 'steps'})</span>
          <ol class="qa-journey">
            {journey.map((s, i) => {
              const left = out.has(s.key);
              const hand = s.kind === 'order';
              const n = journey.slice(0, i + 1).filter((x) => x.kind !== 'order').length;
              return (
                <li key={s.key} class={`qa-journey-step${left ? ' qa-journey-step--out' : ''}${hand ? ' qa-journey-step--you' : ''}`}>
                  <span class="qa-journey-n" aria-hidden="true">
                    {hand ? <HandIcon /> : n}
                  </span>
                  <span class="qa-journey-body">
                    <span class="qa-journey-title">{stepTitle(s)}</span>
                    <span class="qa-journey-sub dsi-mono">{hand ? 'checkout is never opened by the replay' : mask.text(s.kind === 'page' ? pathText(s.url) : s.label)}</span>
                  </span>
                  {STEP_TAG[s.kind] && <span class="qa-journey-tag">{STEP_TAG[s.kind]}</span>}
                  <button
                    type="button"
                    class="qa-journey-out"
                    aria-pressed={left}
                    aria-label={left ? `Put ${stepTitle(s)} back in the replay` : `Leave ${stepTitle(s)} out of the replay`}
                    title={left ? 'Put it back' : 'Leave it out'}
                    onClick={() => {
                      const next = new Set(out);
                      if (left) next.delete(s.key);
                      else next.add(s.key);
                      setOut(next);
                    }}
                  >
                    {left ? '+' : '×'}
                  </button>
                </li>
              );
            })}
          </ol>
          <label class="rc-check">
            <input type="checkbox" checked={fresh} onChange={(e) => setFresh((e.target as HTMLInputElement).checked)} />
            <span>Start as a new visitor (recommended, as DY’s first-visit checks need it)</span>
          </label>
          <span class="note">Taken from this run, in the order you did it. It never places an order: at checkout it stops and asks you. Your test login is filled in from this browser and never shared.</span>
        </div>
      )}
    </>
  );
}

function HandIcon() {
  return (
    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10V4.5a1.5 1.5 0 0 1 3 0V11M14 10.5V6a1.5 1.5 0 0 1 3 0v7c0 4-2.5 7-6 7-2.5 0-4-1.2-5.5-3.5L3.8 13.6a1.5 1.5 0 0 1 2.4-1.8L8 14" />
    </svg>
  );
}

// The runner lives in the panel that started it: a panel's own message never reaches its own
// listener, so this panel tells its runner directly, and any other panel's runner by message.
const control = (action: RunControl['action']) => {
  if (runner.busy) runner.control(action);
  else void chrome.runtime.sendMessage({ type: 'run-control', action } satisfies RunControl).catch(() => undefined);
};

const PAUSE_BUTTONS: Partial<Record<NonNullable<RunState['pause']>['reason'], [string, string]>> = {
  order: ['I placed it, carry on', 'Skip the order'],
  captcha: ['I’m past it, carry on', 'Skip this page'],
};

/** The replay going on: its progress bar, a hand-over when it waits for the TAM, and Stop. */
function ReplayRunning({ run }: { run: RunState }) {
  const mask = useMask();
  const pct = run.total ? Math.round((Math.min(run.index, run.total) / run.total) * 100) : 0;
  const [go, skip] = run.pause ? (PAUSE_BUTTONS[run.pause.reason] ?? ['Carry on', 'Skip this step']) : ['', ''];
  return (
    <>
      <div class="qa-bar qa-bar--big" aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </div>
      {run.pause && (
        <section class="card qa-handover" role="status">
          <span class="qa-saved-title">
            <HandIcon />
            {run.pause.reason === 'order' ? 'Your turn: the test order' : 'Your turn'}
          </span>
          <span class="qa-saved-text">{mask.text(run.pause.text)}</span>
          <span class="qa-actions">
            <button type="button" class="btn btn--primary" onClick={() => control('continue')}>
              {go}
            </button>
            <button type="button" class="btn" onClick={() => control('skip')}>
              {skip}
            </button>
          </span>
        </section>
      )}
      <section class="card qa-replay-window">
        <span class="qa-replay-window-body">
          <span class="qa-replay-window-title">
            Replay window{run.newVisitor ? ' · new visitor' : ''}
            {run.phase === 'saving' ? ' · saving' : ''}
          </span>
          <span class="qa-replay-window-sub dsi-mono">
            {run.label}
            {run.path && run.kind === 'page' ? ` · ${mask.text(run.path)}` : ''}
            {run.wait ? ` · ${run.wait}` : ''}
          </span>
        </span>
        <button type="button" class="btn" onClick={() => control('stop')} disabled={run.phase === 'saving'}>
          Stop
        </button>
      </section>
    </>
  );
}

