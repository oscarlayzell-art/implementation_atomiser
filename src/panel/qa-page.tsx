// The go-live QA journey: a checklist that fills itself as the TAM browses a test journey, in three
// stages (14 Dec 2026). Test: each step ticks once the tool has seen it pass, and one card says what
// to do next. Review: the fixes Share sends, each opening to what the customer and the developer
// will read, with one priority control. Share: who it is for, what is still open, and a preview
// (qa-share-sheet.tsx). A step names its fixes and a fix its steps; both open the page that shows
// the evidence. Ending a run keeps it, detail and all, for the site. From src/checks/qa.ts and
// src/checks/qa-runs.ts.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { stampOf } from '../checks/notes.ts';
import {
  outcomeLine, outcomeOf, QA_STATUS_WORDS, QA_STEPS_ALWAYS, qaCounts, qaNote, stepWord as wordOf, whyNotTested,
  type QaCounts, type QaEvidence, type QaOutcome, type QaReport, type QaShow, type QaStatus, type QaStep, type QaStepId,
} from '../checks/qa.ts';
import type { FixItem, FixList } from '../checks/fixes.ts';
import { ticketHtml, ticketMarkdown } from '../checks/share.ts';
import type { ValidationTicket } from '../checks/validation-ticket.ts';
import {
  fixKey, liveStepOf, PRIORITIES, PRIORITY_WORDS, questionKey, runCounts, triageRows, type Comparison, type Priority, type QaRun, type Triage, type TriageEntry, type TriageRow,
} from '../checks/qa-runs.ts';
import { loginKey, type TestLogin } from '../shared/recheck.ts';
import type { LoginResult, ToBridge } from '../shared/messages.ts';
import { CheckRow, CopyButton, PageHeader, ReplayIcon, reportAttrs, ShareContext, StatusIcon, useFile, useMask, useStored } from './parts.tsx';
import { stepTitle, type PlanStep } from '../checks/recording.ts';
import { pathText, type StepKind } from '../shared/recheck.ts';
import type { RunControl } from '../shared/messages.ts';
import { runner, type RunState } from './runner.ts';
import { VisitorIcon } from './new-visitor.tsx';
import { QaShareSheet } from './qa-share-sheet.tsx';
import { copyRich } from './share-menu.tsx';
import { SHOW_PAGE_WORDS } from './show.tsx';
import { clock, pathOf } from './view.ts';

const OUTCOME_WORDS: Record<QaOutcome, string> = {
  ok: 'Seen pass', differs: 'Differs', missed: 'Tried, DY saw nothing', blocked: 'Blocked', 'cannot-tell': 'Cannot tell', togo: 'Not seen yet', 'not-tested': 'Not tested', skipped: 'Skipped',
};
const OUTCOME_MARK: Record<QaOutcome, string> = { ok: '✓', differs: '≠', missed: '!', blocked: '×', 'cannot-tell': '?', togo: '', 'not-tested': '–', skipped: '–' };

/** A step's outcome as a mark in a circle; its word is the label. */
function OutcomeIcon({ o, word }: { o: QaOutcome; word?: string }) {
  return (
    <span class={`qa-ico qa-ico--${o}`} role="img" aria-label={word ?? OUTCOME_WORDS[o]} title={word ?? OUTCOME_WORDS[o]}>
      {OUTCOME_MARK[o]}
    </span>
  );
}

const lowerFirst = (t: string): string => (/^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t);

/** What a row says beside its title, when the mark alone doesn't: why it wasn't tested, what blocked it, how the last run saw it. */
function stepTag(s: QaStep, ended: boolean, was: QaStatus | undefined, waiting: boolean): string | null {
  if (waiting) return 'Waiting for you';
  const o = outcomeOf(s, ended);
  if (was && was !== s.status && was !== 'todo') return `${wordOf(s, ended)}, was ${QA_STATUS_WORDS[was]}`;
  if (o === 'blocked' || o === 'cannot-tell') return wordOf(s, ended);
  if (o === 'not-tested') return s.optional && !s.reason ? 'Optional' : 'Not tested';
  if (o === 'togo' && s.optional) return 'Optional';
  if (o === 'skipped') return 'Skipped';
  if (s.from) return 'From a file';
  return null;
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

/** A fix or a question a step names, by its number on the Fixes tab. */
interface StepLink {
  n: number;
  key: string;
  title: string;
}

interface StepLinks {
  fixes: StepLink[];
  questions: StepLink[];
}

const NO_LINKS: StepLinks = { fixes: [], questions: [] };

/** One event as its page shows it: each property, what was sent, and the rule. */
function Evidence({ e, page }: { e: QaEvidence; page: QaStep['page'] }) {
  const mask = useMask();
  return (
    <div class="qa-evidence">
      <span class="fix-group-title">Evidence, as the {SHOW_PAGE_WORDS[e.page]} page shows it</span>
      {page && (
        <span class="note dsi-mono qa-step-where">
          {mask.text(pathOf(page.url))} · {clock(page.t)}
        </span>
      )}
      <table class="qa-props">
        <thead>
          <tr>
            <th>Property</th>
            <th>Sent</th>
            <th>Rule</th>
          </tr>
        </thead>
        <tbody>
          {e.rows.map((r, i) => (
            <tr key={`${r.key}:${i}`} class={r.sub ? 'qa-prop--sub' : undefined}>
              <th scope="row" class="dsi-mono">{r.key}</th>
              <td class={`dsi-mono${r.status === 'differs' ? ' qa-prop-sent--differs' : ''}`}>{mask.text(r.sent)}</td>
              <td>
                {r.status === 'ok' && <span class="qa-prop-mark qa-prop-mark--ok" aria-label="As expected">✓</span>}
                {r.status === 'differs' && <span class="qa-prop-mark qa-prop-mark--differs" aria-label="Differs">≠</span>}
                {mask.text(r.rule)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Why a step that waits on the account manager can't be tested, to choose from. */
const REASONS: Partial<Record<QaStepId, { cant: string; covers: string; chips: string[] }>> = {
  confirmation: { cant: 'Can’t place one?', covers: 'Purchase was', chips: ['No test card', 'Live site only', 'Customer will send a HAR'] },
  login: { cant: 'Can’t log in?', covers: 'Login and Signup were', chips: ['No test login', 'No login on this site'] },
};

function Step(p: {
  s: QaStep;
  /** The run has ended: a step it never reached was not tested. */
  ended: boolean;
  was?: QaStatus;
  links: StepLinks;
  /** Opened from a fix's step chip, each time n changes. */
  opened?: number;
  onSkip: ((skip: boolean) => void) | null;
  onReason: ((reason: string | null) => void) | null;
  onAttach: ((file: File) => Promise<string | null>) | null;
  onShow: ((show: QaShow) => void) | null;
  onFix: (key: string) => void;
  site?: string | null;
  tabId?: number | null;
  waiting?: boolean;
}) {
  const { s, ended } = p;
  const [open, setOpen] = useState(s.status === 'differs' || s.status === 'missed');
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!p.opened) return;
    setOpen(true);
    row.current?.scrollIntoView({ block: 'center' });
  }, [p.opened]);
  const mask = useMask();
  const picker = useRef<HTMLInputElement>(null);
  const [attachSaid, setAttachSaid] = useState('');
  const o = outcomeOf(s, ended);
  const tag = stepTag(s, ended, p.was, !!p.waiting);
  // The test login stays in view on the Login step until the step passes.
  const login = s.id === 'login' && !!p.site && s.status !== 'ok' && s.status !== 'na' && !ended;
  // With the event laid out, its own findings needn't be listed again under it.
  const checks = s.evidence ? s.checks.filter((c) => !c.label.startsWith(`${s.evidence!.title}: `)) : s.checks;
  const canAttach = !!p.onAttach && s.id === 'confirmation' && s.status !== 'ok' && s.status !== 'differs' && s.status !== 'na';
  const chips = [...p.links.fixes.map((f) => ({ ...f, kind: 'fix' as const })), ...p.links.questions.map((q) => ({ ...q, kind: 'question' as const }))];
  return (
    <li ref={row} class={`qa-step qa-step--${s.status} qa-step--is-${o}`} {...reportAttrs({ kind: 'step', id: `qa.${s.id}`, label: s.title, status: s.status, detail: s.text, load: s.page })}>
      <div class="qa-step-row">
        <button type="button" class="qa-step-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <OutcomeIcon o={o} word={wordOf(s, ended)} />
          <span class="qa-step-body">
            <span class="qa-step-title">
              <span class="qa-step-name">
                {s.title}
                {s.auto && <span class="qa-auto">Automatic</span>}
              </span>
              {tag && <span class={p.waiting ? 'qa-step-word qa-step-word--you' : 'qa-step-word'}>{tag}</span>}
            </span>
            <span class="qa-step-text">{mask.text(s.text)}</span>
          </span>
        </button>
        {chips.length > 0 && (
          <span class="qa-step-chips">
            {chips.map((c) => (
              <button key={c.key} type="button" class={`chip chip--${c.kind}`} title={c.title} onClick={() => p.onFix(c.key)}>
                {c.kind === 'fix' ? 'Fix' : 'Question'} {c.n}
              </button>
            ))}
          </span>
        )}
        <span class={`qa-step-chevron${open ? ' qa-step-chevron--open' : ''}`} aria-hidden="true" />
      </div>
      {login && <QaLogin site={p.site!} tabId={p.tabId ?? null} />}
      {open && (
        <div class="qa-step-detail">
          {s.from && <p class="note">Filled from {mask.text(s.from)}, a file a developer recorded.</p>}
          {s.status !== 'ok' && s.status !== 'differs' && s.wants && (
            <p class="note">
              <span class="dsi-label">Ticks when</span> {s.wants}
            </p>
          )}
          {s.evidence ? (
            <Evidence e={s.evidence} page={s.page} />
          ) : (
            s.page && (
              <p class="note dsi-mono qa-step-where">
                {mask.text(pathOf(s.page.url))} · {clock(s.page.t)}
              </p>
            )
          )}
          {checks.length > 0 && (
            <ul class="checks checks--bare">
              {checks.map((c, i) => (
                <CheckRow key={`${c.id}:${i}`} c={c} evidence={s.page ? { t: s.page.t, url: s.page.url, what: 'Page load' } : null} />
              ))}
            </ul>
          )}
          {(s.show && p.onShow) || chips.length > 0 ? (
            <span class="qa-step-links">
              {s.show && p.onShow && (
                <button type="button" class="btn btn--show" onClick={() => p.onShow!(s.show!)}>
                  <span aria-hidden="true">→</span> Show on {SHOW_PAGE_WORDS[s.show.page]}
                </button>
              )}
              {chips.map((c) => (
                <button key={c.key} type="button" class="btn btn--small" onClick={() => p.onFix(c.key)}>
                  {c.kind === 'fix' ? 'Fix' : 'Question'} {c.n}: {mask.text(lowerFirst(c.title))}
                </button>
              ))}
            </span>
          ) : null}
          {s.reason && p.onReason && (
            <button type="button" class="link" onClick={() => p.onReason!(null)}>
              Test it after all
            </button>
          )}
          {!s.reason && p.onReason && REASONS[s.id] && s.status === 'todo' && !s.blockedBy && (
            <span class="qa-chips" role="group" aria-label={`Why ${s.title} can’t be tested`}>
              {REASONS[s.id]!.chips.map((r) => (
                <button key={r} type="button" class="chip chip--reason" onClick={() => p.onReason!(r)}>
                  {r}
                </button>
              ))}
            </span>
          )}
          {canAttach && (
            <>
              <input
                ref={picker}
                type="file"
                accept=".har,.json,application/json"
                hidden
                onChange={(e) => {
                  const input = e.target as HTMLInputElement;
                  const f = input.files?.[0];
                  input.value = '';
                  if (!f) return;
                  setAttachSaid('Reading the file…');
                  void p.onAttach!(f).then((err) => setAttachSaid(err ?? ''));
                }}
              />
              <button type="button" class="btn btn--small" onClick={() => picker.current?.click()}>
                Add the developer’s HAR
              </button>
              <span class="note">A HAR of a test order, recorded by the site’s developer. It is read in this browser, and fills this step.</span>
              {attachSaid && (
                <span class="note qa-attach-said" role="status">
                  {attachSaid}
                </span>
              )}
            </>
          )}
          {s.status !== 'ok' && p.onSkip && (
            <button type="button" class="link" onClick={() => p.onSkip!(!s.skipped)}>
              {s.skipped ? 'Include this step again' : 'Skip: doesn’t apply to this site'}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/** The run's outcome in place of "2 of 9": how many steps passed, differ, were tried with nothing reaching DY, and are left. */
function OutcomeLine({ c }: { c: QaCounts }) {
  const parts: Array<[QaOutcome, number, string]> = [
    ['ok', c.ok, 'seen pass'],
    ['differs', c.differs, c.differs === 1 ? 'differs' : 'differ'],
    ['missed', c.missed, 'tried, DY saw nothing'],
    ['blocked', c.blocked, 'blocked by Consent'],
    ['cannot-tell', c.cannotTell, 'cannot tell'],
    ['togo', c.togo, 'to go'],
    ['not-tested', c.notTested, 'not tested'],
  ];
  const shown = parts.filter(([, k]) => k > 0);
  return (
    <section class="card qa-outcome" aria-label={`Outcome: ${outcomeLine(c)}`}>
      {shown.length ? (
        shown.map(([o, k, word]) => (
          <span key={o} class="qa-outcome-part">
            <OutcomeIcon o={o} />
            <b>{k}</b> {word}
          </span>
        ))
      ) : (
        <span class="qa-outcome-part">Nothing seen yet</span>
      )}
    </section>
  );
}

function Stages({ stage, onReview, onShare }: { stage: 'test' | 'review' | 'share'; onReview: (() => void) | null; onShare: (() => void) | null }) {
  const order = ['test', 'review', 'share'] as const;
  const words = { test: 'Test', review: 'Review', share: 'Share' };
  const at = order.indexOf(stage);
  return (
    <ol class="stages" aria-label="Stages of a Go-live QA run">
      {order.map((id, i) => {
        const go = id === 'review' && stage === 'share' ? onReview : id === 'share' && stage === 'review' ? onShare : null;
        const inner = (
          <>
            <span class="stage-n" aria-hidden="true">
              {i < at ? '✓' : i + 1}
            </span>
            {words[id]}
          </>
        );
        return (
          <li key={id} class={`stage${i === at ? ' stage--now' : i < at ? ' stage--done' : ''}`} aria-current={i === at ? 'step' : undefined}>
            {go ? (
              <button type="button" class="stage-go" onClick={go}>
                {inner}
              </button>
            ) : (
              inner
            )}
          </li>
        );
      })}
    </ol>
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


function MoreMenu({ n, onDone, onLeave }: { n: number | null; onDone: () => void; onLeave: () => void }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const pick = (run: () => void) => () => {
    if (ref.current) ref.current.open = false;
    run();
  };
  return (
    <details class="more" ref={ref}>
      <summary class="more-btn" aria-label={`More for fix ${n ?? ''}`.trim()} title="More">
        ⋯
      </summary>
      <div class="more-menu" role="menu">
        <button type="button" role="menuitem" onClick={pick(onDone)}>
          Mark done
        </button>
        <button type="button" role="menuitem" onClick={pick(onLeave)}>
          Leave out
        </button>
      </div>
    </details>
  );
}

/** A fix opened: what the customer reads, or the developer's ticket, as Share sends them. */
function FixOpen({ row, list, shared, onShow }: { row: TriageRow; list: FixList; shared: FixList | null; onShow: ((f: FixItem) => void) | null }) {
  const [view, setView] = useState<'customer' | 'developer'>('customer');
  const mask = useMask();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // As it is shared: its number and its priority there. A fix not in what's shared reads alone.
  const sharedFix = shared?.fixes.find((f) => fixKey(f) === row.key) ?? null;
  const l = sharedFix ? shared! : { ...list, fixes: [row.fix] };
  const f = sharedFix ?? row.fix;
  const n = l.fixes.indexOf(f) + 1;
  const meta = [row.retest === 'untested' ? null : f.business.seen, f.business.who, f.business.effort ? `Usual effort: ${f.business.effort}` : null].filter(Boolean).join(' · ');
  return (
    <div class="fix-open">
      <div class="seg" role="tablist" aria-label="Read it as">
        <button type="button" role="tab" aria-selected={view === 'customer'} onClick={() => setView('customer')}>
          Customer reads
        </button>
        <button type="button" role="tab" aria-selected={view === 'developer'} onClick={() => setView('developer')}>
          Developer ticket
        </button>
      </div>
      {view === 'customer' ? (
        <div class="paper">
          <p class="paper-title">
            {n}. {mask.text(f.business.title)}
          </p>
          <p>{mask.text(f.business.why)}</p>
          <p class="paper-meta">{mask.text(meta)}</p>
          <p>
            <b>Done when</b> {mask.text(f.business.done)}
          </p>
        </div>
      ) : (
        <div class="paper paper--ticket" dangerouslySetInnerHTML={{ __html: mask.text(ticketHtml(l, f, { timeZone: tz })) }} />
      )}
      <span class="qa-step-links">
        <CopyButton
          class="btn btn--show"
          label="Copy ticket"
          title="Copy this ticket as formatted text, for Jira, GitHub or Linear. Its plain-text copy is Markdown."
          text={() => ''}
          run={() => copyRich(ticketHtml(l, f, { timeZone: tz }), ticketMarkdown(l, f, { timeZone: tz }))}
        />
        {f.show && onShow && (
          <button type="button" class="btn btn--small" onClick={() => onShow(row.fix)}>
            <span aria-hidden="true">→</span> Show on {SHOW_PAGE_WORDS[f.show.page]}
          </button>
        )}
      </span>
    </div>
  );
}

function FixRow(props: {
  row: TriageRow;
  n: number | null;
  list: FixList;
  shared: FixList | null;
  open: boolean;
  onToggle: () => void;
  onTriage: ((key: string, e: TriageEntry) => void) | null;
  triage: Triage;
  onStep: (id: string) => void;
  onShow: ((f: FixItem) => void) | null;
}) {
  const { row, n, onTriage } = props;
  const mask = useMask();
  const li = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (props.open) li.current?.scrollIntoView({ block: 'nearest' });
  }, [props.open]);
  const f = row.fix;
  const entry = props.triage[row.key] ?? {};
  const set = (e: TriageEntry) => onTriage?.(row.key, e);
  const who = f.business.who.replace(/^Fixed by your /, '');
  const meta = [row.retest === 'untested' ? null : f.business.seen, who.charAt(0).toUpperCase() + who.slice(1)].filter(Boolean).join(' · ');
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
    <li ref={li} class={`fix-row${props.open ? ' fix-row--open' : ''}`} {...report}>
      <button type="button" class="fix-row-head fix-row-toggle" aria-expanded={props.open} onClick={props.onToggle}>
        <span class="fix-row-n" aria-hidden="true">{n}</span>
        <span class="fix-row-body">
          <span class="fix-row-title">{mask.text(f.business.title)}</span>
          <span class="fix-row-meta">{mask.text(meta)}</span>
          {row.retest === 'still' && <span class="fix-row-how fix-row-how--still">Seen again in this run.</span>}
          {row.retest === 'untested' && row.how && <span class="fix-row-how fix-row-how--untested">{mask.text(row.how)}</span>}
        </span>
        <span class={`qa-step-chevron${props.open ? ' qa-step-chevron--open' : ''}`} aria-hidden="true" />
      </button>
      <div class="fix-row-actions">
        {(f.steps ?? []).map((st) => (
          <button key={st.id} type="button" class="chip chip--step" onClick={() => props.onStep(st.id)}>
            {st.title} step <span aria-hidden="true">→</span>
          </button>
        ))}
        {onTriage && (
          <select
            class={`prio-select${row.priority ? '' : ' prio-select--unset'}`}
            aria-label={`Priority of fix ${n}`}
            value={row.priority ?? ''}
            onChange={(e) => {
              const v = (e.target as HTMLSelectElement).value as Priority | '';
              set({ ...entry, priority: v || undefined });
            }}
          >
            <option value="">Medium (not set)</option>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {PRIORITY_WORDS[p]}
              </option>
            ))}
          </select>
        )}
        {onTriage && <MoreMenu n={n} onDone={() => set({ ...entry, done: { t: Date.now(), by: 'manual' } })} onLeave={() => set({ ...entry, excluded: true })} />}
      </div>
      {props.open && <FixOpen row={row} list={props.list} shared={props.shared} onShow={props.onShow} />}
    </li>
  );
}

function FixesTab(props: {
  list: FixList;
  /** What Share sends: the list with the choices applied, for each fix's number and priority there. */
  shared: FixList | null;
  triage: Triage;
  comparison: Comparison | null;
  onTriage: ((key: string, e: TriageEntry) => void) | null;
  engagement: Pick<QaStep, 'status' | 'text'> | null;
  onOpenApi?: () => void;
  /** Steps the run didn't test, for the sum. */
  untested: number;
  /** A fix or a question opened from a step's chip, each time n changes. */
  opened: { key: string; n: number } | null;
  onStep: (id: string) => void;
  onShow: ((f: FixItem, n: number | null) => void) | null;
}) {
  const { list, triage, comparison } = props;
  const mask = useMask();
  const rows = triageRows(list, { triage, comparison });
  const open = rows.filter((r) => r.state === 'open');
  const out = rows.filter((r) => r.state === 'excluded');
  const done = rows.filter((r) => r.state === 'done');
  const number = new Map(open.map((r, i) => [r.key, i + 1]));
  const [openKey, setOpenKey] = useState<string | null>(props.opened?.key ?? null);
  const asked = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!props.opened) return;
    setOpenKey(props.opened.key);
    if (props.opened.key.startsWith('q:')) asked.current?.scrollIntoView({ block: 'center' });
  }, [props.opened?.n]);
  const row = (r: TriageRow) => (
    <FixRow
      key={r.key}
      row={r}
      n={number.get(r.key) ?? null}
      list={list}
      shared={props.shared}
      open={openKey === r.key}
      onToggle={() => setOpenKey(openKey === r.key ? null : r.key)}
      triage={triage}
      onTriage={props.onTriage}
      onStep={props.onStep}
      onShow={props.onShow ? (f) => props.onShow!(f, number.get(r.key) ?? null) : null}
    />
  );
  const questions = list.questions.map((x) => ({ x, key: questionKey(x), entry: triage[questionKey(x)] ?? {} }));
  const askedN = questions.filter((q) => q.entry.asked).length;
  const waiting = questions.filter((q) => !q.entry.asked && !q.entry.excluded).length;
  const high = open.filter((r) => r.priority === 'high').length;
  const medium = open.filter((r) => r.priority === 'medium').length;
  const low = open.filter((r) => r.priority === 'low').length;
  const none = open.filter((r) => !r.priority).length;
  const anyPriority = high + medium + low > 0;
  const sum = [
    anyPriority
      ? [high ? `${high} High` : null, medium ? `${medium} Medium` : null, low ? `${low} Low` : null, none ? `${none} read as Medium until you set ${none === 1 ? 'it' : 'them'}` : null].filter(Boolean).join(', ')
      : open.length > 1
        ? 'No priorities set yet: fixes where DY received nothing come first'
        : null,
    waiting ? `${waiting} ${waiting === 1 ? 'question' : 'questions'} not asked yet` : null,
    props.untested ? `${props.untested} ${props.untested === 1 ? 'step' : 'steps'} not tested` : null,
    out.length ? `${out.length} left out` : null,
    done.length ? `${done.length} done` : null,
  ].filter(Boolean);
  // Clicks on API campaigns with no Engagement from the browser: the account manager looks in DY's
  // API logs first, and the mark decides what Share says.
  const toCheck = props.engagement?.status === 'missed' ? (
    <section class="card fix-check" aria-label="Before you share">
      <span class="fix-check-title">Before you share: check the API clicks</span>
      <span class="fix-check-text">{mask.text(props.engagement.text)}</span>
      <span class="fix-check-text">Not in the logs adds a fix here; found there adds it to what’s working.</span>
      {props.onOpenApi && (
        <button type="button" class="btn btn--small" onClick={props.onOpenApi}>
          Open the API page
        </button>
      )}
    </section>
  ) : null;
  const questionCards = questions.length ? (
    <section ref={asked} class="fix-group" aria-label="Questions for the site’s team">
      <h2 class="fix-group-title">Questions ({questions.length})</h2>
      {questions.map(({ x, key, entry }) => {
        const on = !!entry.asked;
        const left = !on && !!entry.excluded;
        return (
          <div key={key} class={`card fix-q${on ? ' fix-q--on' : ''}${left ? ' fix-q--out' : ''}${openKey === key ? ' fix-q--open' : ''}`}>
            <span class="fix-row-title">{x.title}</span>
            <span class="fix-row-meta">
              {on ? 'Asked in what you share.' : left ? 'Left out: it won’t be asked.' : 'Not asked yet. It goes to the customer only once you choose Ask them.'}
            </span>
            <span class="fix-q-text">{mask.text(x.business)}</span>
            <span class="fix-row-actions fix-q-actions">
              {(x.steps ?? []).map((st) => (
                <button key={st.id} type="button" class="chip chip--step" onClick={() => props.onStep(st.id)}>
                  {st.title} step <span aria-hidden="true">→</span>
                </button>
              ))}
            </span>
            {props.onTriage && (
              <span class="fix-row-actions fix-q-actions">
                {on ? (
                  <button type="button" class="btn btn--small" onClick={() => props.onTriage!(key, { ...entry, asked: false })}>
                    Don’t ask
                  </button>
                ) : left ? (
                  <button type="button" class="btn btn--small" onClick={() => props.onTriage!(key, { ...entry, excluded: undefined })}>
                    Include again
                  </button>
                ) : (
                  <>
                    <button type="button" class="btn btn--small" onClick={() => props.onTriage!(key, { ...entry, asked: true })}>
                      Ask them
                    </button>
                    <button type="button" class="btn btn--small" onClick={() => props.onTriage!(key, { ...entry, excluded: true })}>
                      Leave out
                    </button>
                  </>
                )}
              </span>
            )}
          </div>
        );
      })}
    </section>
  ) : null;
  const sumCard = (
    <section class="card fixes-sum">
      <span class="fixes-sum-title">
        Share sends {open.length} {open.length === 1 ? 'fix' : 'fixes'}
        {askedN ? ` and ${askedN} ${askedN === 1 ? 'question' : 'questions'}` : ''}
      </span>
      {sum.length > 0 && <span class="fixes-sum-text">{sum.join('. ')}.</span>}
    </section>
  );
  if (!rows.length)
    return (
      <div class="fixes-tab">
        {toCheck}
        <p class="empty">Nothing to fix in this run.</p>
        {questionCards}
        {(questions.length > 0 || props.untested > 0) && sumCard}
      </div>
    );
  return (
    <div class="fixes-tab">
      <p class="lead">What Share sends, in this order. Open a fix to read it as the customer will.</p>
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
      {(done.length > 0 || comparison) && (
        <section class="fix-group" aria-label={comparison ? 'Fixed or done' : 'Done'}>
          <h2 class="fix-group-title">
            {comparison ? 'Fixed or done' : 'Done'} ({done.length})
          </h2>
          {done.length ? <ul class="fix-rows">{done.map(row)}</ul> : <p class="fix-empty">Fixes you mark done land here. The next run confirms them, or brings them back if DY still sees the problem.</p>}
        </section>
      )}
      {questionCards}
      {sumCard}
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

/** What "Show on <Page>" hands the panel: where to land, and what it was opened from. */
export interface ShowRequest {
  show: QaShow;
  step: { id: string; title: string } | null;
  status: QaStatus | null;
  word: string | null;
  fix: { n: number; key: string } | null;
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
  /** Says why a step can't be tested in this run, or takes that back (null). Only while a run is going. */
  onReason?: ((id: QaStepId, reason: string | null) => void) | null;
  /** Fills a step from a file a developer recorded. Resolves to what went wrong, or null. */
  onAttach?: ((id: QaStepId, file: File) => Promise<string | null>) | null;
  /** Opens the page that shows a step's or a fix's evidence. Null where the page loads aren't in the panel (a run from an earlier visit). */
  onShow?: ((r: ShowRequest) => void) | null;
  onOpenRun: (id: string) => void;
  /** The fix list Share sends, for Review and share and each finding's Copy as ticket. */
  share: (() => FixList) | null;
  /** Opens the API page, where clicks are checked in DY's API logs. */
  onOpenApi?: () => void;
  /** The implementation validation ticket for the run on screen, built on the click. */
  ticket?: (() => ValidationTicket) | null;
  /** The watched tab, for the Login step's Fill the sign-in form. */
  tabId?: number | null;
  /** Deletes a saved run, once confirmed on its row. */
  onDeleteRun?: ((id: string) => void) | null;
  /** Opened from My accounts or back from a page: Steps or Fixes, and the fix or step to open, each time n changes. */
  view?: { tab: 'steps' | 'fixes'; n: number; fix?: string; step?: string } | null;
}

function ShareIcon() {
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 15V3M7.5 7.5L12 3l4.5 4.5" />
      <path d="M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
    </svg>
  );
}

export function QaPage(props: QaPageProps) {
  const q = props.report;
  const saved = q ? null : props.saved;
  const mask = useMask();
  const file = useFile();
  const [tab, setTab] = useState<'steps' | 'fixes'>(props.view?.tab ?? 'steps');
  const [sheet, setSheet] = useState(false);
  const [openedFix, setOpenedFix] = useState<{ key: string; n: number } | null>(props.view?.fix ? { key: props.view.fix, n: props.view.n } : null);
  const [openedStep, setOpenedStep] = useState<{ id: string; n: number } | null>(props.view?.step ? { id: props.view.step, n: props.view.n } : null);
  useEffect(() => {
    const v = props.view;
    if (!v) return;
    setTab(v.tab);
    setSheet(false);
    if (v.fix) setOpenedFix({ key: v.fix, n: v.n });
    if (v.step) setOpenedStep({ id: v.step, n: v.n });
  }, [props.view?.n]);
  // The saved test login goes into the validation ticket only, never the other outputs.
  const testLogin = useStored<TestLogin>('local', props.site ? loginKey(props.site) : null);
  const c = props.comparison;
  const has = !!q || !!saved;
  // The run's fixes as found, and as Share sends them: built once per change, as steps and fixes name each other.
  const list = useMemo(() => (has && props.fixes ? props.fixes() : null), [props.fixes, has]);
  const shared = useMemo(() => (has && props.share ? props.share() : null), [props.share, has]);
  const steps = useMemo<QaStep[]>(() => (q ? q.steps : saved ? saved.steps.map(liveStepOf) : []), [q, saved]);
  // Once the sheet's run is gone (a new run started), it closes.
  useEffect(() => {
    if (!has) setSheet(false);
  }, [has]);
  // A replay is followed on its steps: they tick as its window goes, and one may wait for you.
  const replayOn = !!props.replay && props.replay.phase !== 'done';
  useEffect(() => {
    if (replayOn) setTab('steps');
  }, [replayOn]);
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
          {QA_STEPS_ALWAYS.map((s) => (
            <li key={s.id} class="qa-step qa-step--todo">
              <div class="qa-step-head">
                <OutcomeIcon o="togo" />
                <span class="qa-step-body">
                  <span class="qa-step-title">
                    <span class="qa-step-name">
                      {s.title}
                      {s.auto && <span class="qa-auto">Automatic</span>}
                    </span>
                    {s.optional && <span class="qa-step-word">Optional</span>}
                  </span>
                  <span class="qa-step-text">{s.wants}</span>
                </span>
              </div>
            </li>
          ))}
        </ol>
        <p class="note">Setup and Errors tick on their own from the pages you load.</p>
      </>
    );
  }
  const rp = props.replay ?? null;
  const replaying = !!rp && rp.phase !== 'done';
  // A saved run and a file have ended: a step never reached was not tested.
  const ended = !q || !!file;
  const stage: 'test' | 'review' | 'share' = sheet && shared ? 'share' : ended ? 'review' : 'test';
  const counts = q ? qaCounts(steps, ended) : runCounts(saved!);
  const loads = q ? q.loads : saved!.loads;
  const checklist = () => (q ? mask.text(qaNote(q, props.site, stampOf, ended)) : mask.text(savedNote(saved!, props.site)));
  const loadsText = `${loads} page ${loads === 1 ? 'load' : 'loads'}`;
  const where = file
    ? `${file.name} · ${loadsText}`
    : replaying
      ? `Replay of the ${clock(rp!.replayOfSince).slice(0, 5)} run · step ${Math.min(rp!.index + 1, rp!.total)} of ${rp!.total}`
      : q
        ? `Started ${clock(q.since).slice(0, 5)} · ${loadsText}`
        : `${saved!.replay ? 'Replay ended' : 'Ended'} ${when(saved!.until).replace(/^Today, /, '')} · ${loadsText}`;
  const latest = props.runs[0]?.id ?? null;
  const rows = list ? triageRows(list, { triage: props.triage, comparison: c }) : [];
  const openRows = rows.filter((r) => r.state === 'open');
  const linksOf = (id: QaStepId): StepLinks => {
    if (!list) return NO_LINKS;
    return {
      fixes: openRows.map((r, i) => ({ n: i + 1, key: r.key, title: r.fix.business.title, steps: r.fix.steps ?? [] })).filter((x) => x.steps.some((st) => st.id === id)),
      questions: list.questions
        .map((x, i) => ({ n: i + 1, key: questionKey(x), title: x.title, steps: x.steps ?? [] }))
        .filter((x) => x.steps.some((st) => st.id === id) && !(props.triage[x.key]?.excluded && !props.triage[x.key]?.asked)),
    };
  };
  const toFix = (key: string) => {
    setTab('fixes');
    setOpenedFix({ key, n: Date.now() });
  };
  const toStep = (id: string) => {
    setTab('steps');
    setOpenedStep({ id, n: Date.now() });
  };
  const showStep = (s: QaStep) => (show: QaShow) => {
    const fix = linksOf(s.id).fixes[0] ?? null;
    props.onShow?.({ show, step: { id: s.id, title: s.title }, status: s.status, word: wordOf(s, ended), fix: fix ? { n: fix.n, key: fix.key } : null });
  };
  const showFix = (f: FixItem, n: number | null) => {
    if (!f.show) return;
    const st = f.steps?.[0] ? steps.find((x) => x.id === f.steps![0].id) ?? null : null;
    props.onShow?.({ show: f.show, step: st ? { id: st.id, title: st.title } : null, status: st?.status ?? null, word: st ? wordOf(st, ended) : null, fix: n ? { n, key: fixKey(f) } : null });
  };
  const next = stage === 'test' && !replaying && q?.next ? steps.find((s) => s.id === q.next) ?? null : null;
  const reasons = next && props.onReason && next.status === 'todo' && !next.reason ? REASONS[next.id] ?? null : null;
  const untested = counts.notTested + counts.blocked + counts.cannotTell;
  const live = stage === 'test' && !replaying;
  return (
    <ShareContext.Provider value={props.share}>
      <PageHeader
        title={stage === 'share' ? 'Review and share' : 'Go-live QA'}
        where={where}
        aside={
          <span class="title-aside">
            {stage === 'share' && (
              <button type="button" class="icon-close" aria-label="Close Review and share" title="Back to Review" onClick={() => setSheet(false)}>
                ×
              </button>
            )}
            {live && (
              <button
                type="button"
                class="btn btn--primary btn--stage"
                onClick={() => {
                  props.onStop();
                  setTab('fixes');
                }}
              >
                End and review
              </button>
            )}
            {stage === 'review' && !replaying && props.share && (
              <button type="button" class="btn btn--primary btn--stage" onClick={() => setSheet(true)}>
                <ShareIcon />
                Review and share
              </button>
            )}
          </span>
        }
      >
        {file && stage !== 'share' ? 'The journey in this file, step by step. A step it doesn’t cover says what to do when recording one.' : null}
      </PageHeader>
      {!replaying && <Stages stage={stage} onReview={() => setSheet(false)} onShare={props.share ? () => setSheet(true) : null} />}
      {stage === 'share' ? (
        <QaShareSheet
          list={shared!}
          engagement={steps.find((s) => s.id === 'engagement') ?? null}
          ticket={props.ticket ?? null}
          ticketLogin={testLogin}
          checklist={checklist}
          onFixes={() => {
            setSheet(false);
            setTab('fixes');
          }}
          onOpenApi={q && !file ? props.onOpenApi : undefined}
        />
      ) : (
        <>
          {replaying && <ReplayRunning run={rp!} />}
          {!replaying && rp?.message && (
            <p class="note qa-replay-message" role="status">
              {rp.message}
            </p>
          )}
          {live && (
            <section class="card qa-next" aria-label="Next">
              <span class="qa-next-label">
                <b>Next</b>
                {next ? `${counts.togo} ${counts.togo === 1 ? 'step' : 'steps'} to go` : 'Nothing left to do'}
              </span>
              {next ? (
                <span class="qa-next-title">
                  {next.title}: {mask.text(lowerFirst(next.still ?? next.text))}
                </span>
              ) : (
                <span class="qa-next-title">End the run to review what Share will send.</span>
              )}
              {reasons && (
                <>
                  <span class="qa-next-text">
                    {reasons.cant} Say why, and every output will say {reasons.covers} not tested.
                  </span>
                  <span class="qa-chips" role="group" aria-label={`Why ${next!.title} can’t be tested`}>
                    {reasons.chips.map((r) => (
                      <button key={r} type="button" class="chip chip--reason" onClick={() => props.onReason!(next!.id, r)}>
                        {r}
                      </button>
                    ))}
                  </span>
                </>
              )}
            </section>
          )}
          {!replaying && <OutcomeLine c={counts} />}
          {c && <CompareCard c={c} live={replaying} />}
          {props.fixes && (
            <div class="qa-tabs" role="tablist" aria-label="Go-live QA views">
              <button type="button" role="tab" aria-selected={tab === 'steps'} onClick={() => setTab('steps')}>
                Steps ({steps.length})
              </button>
              <button type="button" role="tab" aria-selected={tab === 'fixes'} onClick={() => setTab('fixes')}>
                Fixes ({openRows.length})
              </button>
            </div>
          )}
          {tab === 'fixes' && list ? (
            <FixesTab
              list={list}
              shared={shared}
              triage={props.triage}
              comparison={c}
              onTriage={props.onTriage}
              engagement={steps.find((s) => s.id === 'engagement') ?? null}
              onOpenApi={q && !file ? props.onOpenApi : undefined}
              untested={untested}
              opened={openedFix}
              onStep={toStep}
              onShow={props.onShow ? showFix : null}
            />
          ) : (
            <>
              <ol class="qa-steps">
                {steps.map((s) => (
                  <Step
                    key={s.id}
                    s={s}
                    ended={ended}
                    was={c?.steps[s.id]}
                    links={linksOf(s.id)}
                    opened={openedStep?.id === s.id ? openedStep.n : undefined}
                    onSkip={q && !replaying ? (skip) => props.onSkip(s.id, skip) : null}
                    onReason={live && props.onReason ? (reason) => props.onReason!(s.id, reason) : null}
                    onAttach={props.onAttach && !replaying && !file ? (f) => props.onAttach!(s.id, f) : null}
                    onShow={props.onShow ? showStep(s) : null}
                    onFix={toFix}
                    site={file || replaying ? null : props.site}
                    tabId={props.tabId ?? null}
                    waiting={replaying && rp!.pause?.reason === 'order' && s.id === 'confirmation'}
                  />
                ))}
              </ol>
              <p class="note">Setup and Errors tick on their own from the pages you load. A step that needs work names its fix, and opens to the same evidence its page shows.</p>
            </>
          )}
          {replaying && <p class="note">Steps tick from the replay’s window only. Your own tabs keep their own visits.</p>}
          {saved && (
            <section class="card qa-saved">
              <span class="qa-saved-title">{saved.replay ? 'Replay saved as a new run' : saved.id === latest ? 'Run saved' : `A run from ${when(saved.since)}`}</span>
              <span class="qa-saved-text">
                {saved.replay
                  ? replayText(saved)
                  : saved.id === latest
                    ? `${ENDED[saved.endedBy](clock(saved.until).slice(0, 5))} When the site’s team says they’ve fixed things, replay it: the tool repeats this journey in a window of its own, and the replay is compared with this run.`
                    : `It ran from ${clock(saved.since).slice(0, 5)} to ${clock(saved.until).slice(0, 5)}. Review and share sends this run’s fixes.`}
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
          {!q && !replaying && props.runs.length > 0 && <RunsList runs={props.runs} shown={saved?.id ?? null} onOpen={props.onOpenRun} onDelete={props.onDeleteRun ?? null} />}
        </>
      )}
    </ShareContext.Provider>
  );
}

/** How a saved run ended, at a time. */
const ENDED: Record<QaRun['endedBy'], (at: string) => string> = {
  button: (at) => `You ended it at ${at}.`,
  'tab-closed': (at) => `Its tab closed at ${at}, before End, so it was kept from that tab’s visit.`,
  'left-site': (at) => `Its tab left the site at ${at}, before End, so it was kept from that tab’s visit.`,
  restart: (at) => `Chrome closed at ${at}, before End, so it was kept from that tab’s visit.`,
  replay: (at) => `The replay ended at ${at}.`,
};

/** A saved run's checklist as plain text, like qaNote for a run going on now. */
function savedNote(r: QaRun, site: string | null): string {
  const lines = [`Go-live QA${site ? ` on ${site}` : ''}: ${outcomeLine(runCounts(r))} (${new Date(r.since).toLocaleString('en-GB')} to ${clock(r.until)}, ${r.loads} page loads)`, ''];
  for (const s of r.steps.map(liveStepOf)) {
    const o = outcomeOf(s, true);
    lines.push(`${OUTCOME_MARK[o] || '○'} ${s.title}: ${wordOf(s, true)}${o === 'not-tested' || o === 'cannot-tell' ? ` (${whyNotTested(s)})` : ''}. ${s.text}`);
  }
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
          <button type="button" class="btn btn--show" disabled={!can} onClick={() => props.onReplay?.(props.run, kept, fresh)}>
            <ReplayIcon />
            {props.again ? 'Replay again' : 'Replay this run'}
          </button>
        )}
        <button type="button" class={props.canReplay && journey.length > 0 ? 'btn' : 'btn btn--show'} onClick={props.onStart}>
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

