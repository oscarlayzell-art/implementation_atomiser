// Re-check: after the site's developers change something, run the TAM's browsing again and see only
// what changed since the good run. The recording fills itself as the TAM browses (the background
// keeps it); this page shows the replay set made from it, runs quick and full checks in a window
// of their own (runner.ts), compares the last run with the good run, keeps the site's test login,
// and starts the site again as a new visitor.

import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Finding } from '../checks/findings.ts';
import { compareRuns, goodRun, type Change, type Comparison } from '../checks/recheck.ts';
import { replayPlan, signalText, type Plan, type PlanStep } from '../checks/recording.ts';
import type { LogEntry } from '../shared/log.ts';
import type { RecEdit, RunControl, ToBackground } from '../shared/messages.ts';
import {
  KIND_LABEL,
  loginKey,
  pathText,
  recKey,
  RUN_STATE_KEY,
  type RecAction,
  type Recording,
  type RunMode,
  type RunRecord,
  type SiteRuns,
  type TestLogin,
} from '../shared/recheck.ts';
import { CheckRow, CopyButton, Led, Section, StatusIcon, useMask, useRemembered, type LedKind } from './parts.tsx';
import { otherTabsOn } from './reset.ts';
import { changesNote, dayText, hhmm, MODE_NAME, modeText, plural, runHead, setSummary, sinceText, whenText } from './recheck-text.ts';
import { markGood, originsOf, runner, type RunState } from './runner.ts';

const VERSION = chrome.runtime.getManifest().version;
/** A run whose panel stopped refreshing its state this long ago has ended with that panel. */
const STALE_MS = 12_000;

type StorageListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;

/** A value in extension storage, live. */
export function useStored<T>(area: 'local' | 'session', key: string | null): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    setValue(null);
    if (!key) return;
    let alive = true;
    void chrome.storage[area].get(key).then((r) => alive && setValue((r[key] ?? null) as T | null));
    const on: StorageListener = (changes, a) => {
      if (a === area && changes[key]) setValue((changes[key].newValue ?? null) as T | null);
    };
    chrome.storage.onChanged.addListener(on);
    return () => {
      alive = false;
      chrome.storage.onChanged.removeListener(on);
    };
  }, [area, key]);
  return value;
}

const send = (msg: ToBackground) => (chrome.runtime.sendMessage(msg) as Promise<unknown>).catch(() => undefined);
const edit = (site: string, e: RecEdit) => send({ type: 'rec-edit', site, edit: e });

function control(action: RunControl['action']): void {
  // This panel's own run hears it directly; a run started in another window hears the message.
  if (runner.busy) runner.control(action);
  else void (chrome.runtime.sendMessage({ type: 'run-control', action } satisfies RunControl) as Promise<unknown>).catch(() => undefined);
}

// ---- Small pieces ------------------------------------------------------------------------------

/** Text with `code` between backticks, set in mono. */
function Codey({ text }: { text: string }) {
  const mask = useMask();
  const parts = mask.text(text).split('`');
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <code key={i} class="rc-code">
            {p}
          </code>
        ) : (
          p
        ),
      )}
    </>
  );
}

function Icon({ d, size = 14, class: cls }: { d: string; size?: number; class?: string }) {
  return (
    <svg aria-hidden="true" class={cls} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <path d={d} />
    </svg>
  );
}

const ICON = {
  visitor: 'M13.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M3.5 19c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5M19 8v6M16 11h6',
  pause: 'M9 5v14M15 5v14',
  play: 'M7 5l12 7-12 7V5z',
  copy: 'M9 9h11v11H9zM5 15V6a2 2 0 0 1 2-2h9',
  star: 'M12 4l2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 16.4l-4.8 2.5.9-5.4L4.2 9.7l5.4-.8L12 4z',
  info: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM12 11v5M12 7.5v.5',
  hand: 'M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10.5a1.5 1.5 0 0 1 3 0V12M14 11.5a1.5 1.5 0 0 1 3 0V13M17 12.5a1.5 1.5 0 0 1 3 0V16a5 5 0 0 1-5 5h-2a6 6 0 0 1-4.5-2L5 15.5a1.6 1.6 0 0 1 2.3-2.2L8 14',
};

function NoteLine({ icon, tone, children }: { icon: 'info' | 'hand' | 'ok' | 'differs'; tone?: 'muted'; children: ComponentChildren }) {
  return (
    <li class={`rc-note${tone ? ` rc-note--${tone}` : ''}`}>
      <span class="rc-note-icon">
        {icon === 'ok' || icon === 'differs' ? <StatusIcon status={icon} size={14} /> : <Icon d={ICON[icon]} class={`rc-icon--${icon}`} />}
      </span>
      <span>{children}</span>
    </li>
  );
}

// ---- The page ----------------------------------------------------------------------------------

export interface RecheckProps {
  site: string;
  tabId: number;
  tabUrl: string | null;
  windowId: number | null;
  /** This tab's log, on the browser's clock. */
  log: LogEntry[];
  runs: SiteRuns | null;
  /** The page on screen against the good run (they light this page's dot), and that good run. */
  live: Finding[];
  liveGood: RunRecord | null;
  now: number;
  /** Clears the site's cookies and storage and opens this tab's page again. Resolves when it reloaded. */
  onNewVisitor: (origins: string[]) => Promise<boolean>;
  /** When the last "New visitor" finished, to check the page that followed. */
  resetAt: number | null;
}

export function RecheckPage(p: RecheckProps) {
  const rec = useStored<Recording>('local', recKey(p.site));
  const login = useStored<TestLogin>('local', loginKey(p.site));
  const stored = useStored<RunState>('session', RUN_STATE_KEY);
  const [perType, setPerType] = useRemembered<string>('ia:perType', '5');
  const [mode, setMode] = useRemembered<RunMode>('ia:runMode', 'full');
  const [newVisitor, setNewVisitor] = useRemembered<boolean>('ia:newVisitor', true);
  const [editing, setEditing] = useState(false);
  const [confirmReset, setConfirmReset] = useState<{ others: number } | null>(null);
  const [resetting, setResetting] = useState(false);
  const [status, setStatus] = useState('');

  const cap = perType === 'all' ? 'all' : Math.max(1, Number(perType) || 5);
  const plan = useMemo(() => replayPlan(rec, { perType: cap, mode }), [rec, cap, mode]);
  const site = p.site;

  // The run on screen: this panel's, or one another window's panel is driving.
  const run = stored && stored.site === site ? stored : null;
  const active = !!run && run.phase !== 'done' && (runner.busy || p.now - run.at < STALE_MS);
  const ended = run && !active ? run : null;

  // The last run and the good run of its mode.
  const last = p.runs?.runs[0] ?? null;
  const good = last ? goodRun(p.runs, last.mode) : null;
  const cmp = useMemo(() => (last && good && good.id !== last.id ? compareRuns(good, last) : null), [last, good]);

  async function askReset(): Promise<void> {
    setConfirmReset({ others: await otherTabsOn(site, p.tabId) });
  }

  async function reset(): Promise<void> {
    setConfirmReset(null);
    setResetting(true);
    const ok = await p.onNewVisitor(originsOf(rec, p.tabUrl ? [p.tabUrl] : [])).catch(() => false);
    setResetting(false);
    setStatus(ok ? '' : `Couldn’t clear ${site}. Nothing else was changed.`);
  }

  function startRun(again?: { mode: RunMode; newVisitor: boolean }): void {
    if (!rec || runner.busy || p.windowId === null) return;
    const m = again?.mode ?? mode;
    const steps = again ? replayPlan(rec, { perType: cap, mode: m }).steps : plan.steps;
    if (!steps.length) return;
    const swaps = rec.pages.filter((x) => x.kind === 'product' && !x.never && !x.drop).map((x) => ({ url: x.url, category: x.category, pattern: x.pattern }));
    void runner.start({
      site,
      mode: m,
      steps,
      newVisitor: again?.newVisitor ?? newVisitor,
      origins: originsOf(rec, p.tabUrl ? [p.tabUrl] : []),
      fromWindowId: p.windowId,
      panelWidth: window.innerWidth,
      version: VERSION,
      swaps,
    });
  }

  return (
    <>
      <header class="page-header">
        <div class="title-row">
          <h1>Re-check</h1>
          <button
            type="button"
            class="btn rc-visitor"
            aria-label="New visitor: clear this site's cookies and storage now, without a run"
            title="Clear this site’s cookies and storage now, without a run"
            disabled={resetting || active}
            onClick={() => void askReset()}
          >
            <Icon d={ICON.visitor} size={15} />
            New visitor
          </button>
        </div>
        <p class="lead">After the site’s developers change something, run your browsing again and see only what changed since the good run.</p>
      </header>

      {confirmReset && (
        <section class="card rc-confirm" aria-label="Start as a new visitor">
          <p class="rc-confirm-title">Start as a new visitor on {site}?</p>
          <p class="lead">
            Clears cookies, local storage, caches and service workers on {site} and its subdomains, and this tab’s session storage, then opens this page again. DY’s
            own sites, such as its admin, are left alone. This tab’s log is cleared too.
          </p>
          {confirmReset.others > 0 && (
            <p class="note">
              {plural(confirmReset.others, 'other tab')} on {site} {confirmReset.others === 1 ? 'is' : 'are'} open. Close {confirmReset.others === 1 ? 'it' : 'them'} first:
              {confirmReset.others === 1 ? ' its page' : ' their pages'} still hold the old visitor and can write it back.
            </p>
          )}
          <div class="actions">
            <button type="button" class="btn btn--primary" onClick={() => void reset()}>
              Clear and reload
            </button>
            <button type="button" class="btn" onClick={() => setConfirmReset(null)}>
              Cancel
            </button>
          </div>
        </section>
      )}
      {(resetting || status || p.resetAt) && <ResetStatus resetting={resetting} status={status} log={p.log} resetAt={p.resetAt} site={site} />}

      {p.live.length > 0 && p.liveGood && <LiveSection live={p.live} good={p.liveGood} now={p.now} />}

      <RecordingCard rec={rec} site={site} now={p.now} />

      <ReplaySet rec={rec} plan={plan} perType={perType} onPerType={setPerType} editing={editing} onEditing={setEditing} site={site} mode={mode} />

      <Section title="Run">
        <div class="card rc-run">
          {active && run ? (
            <Running run={run} />
          ) : (
            <RunControls
              plan={plan}
              mode={mode}
              onMode={setMode}
              newVisitor={newVisitor}
              onNewVisitor={setNewVisitor}
              hasLogin={!!login?.user}
              ended={ended && p.now - ended.at < 10 * 60_000 ? ended : null}
              onRun={() => startRun()}
              recording={!!rec}
            />
          )}
        </div>
      </Section>

      {last && !active && (
        <LastRun site={site} last={last} good={good} cmp={cmp} now={p.now} onAgain={() => startRun({ mode: last.mode, newVisitor: true })} />
      )}

      <LoginNotepad site={site} login={login} />
    </>
  );
}

// ---- New visitor --------------------------------------------------------------------------------

function ResetStatus(props: { resetting: boolean; status: string; log: LogEntry[]; resetAt: number | null; site: string }) {
  if (props.resetting) return <p class="note rc-status" role="status">Clearing {props.site} and opening the page again…</p>;
  if (props.status) return <p class="note rc-status" role="status">{props.status}</p>;
  if (!props.resetAt) return null;
  // The first page after the reset: a new visitor sends no _dyid with it.
  const first = props.log.find((e) => e.k === 'page' && !e.speculative && e.t >= props.resetAt! - 2000);
  if (!first || first.k !== 'page') return <p class="note rc-status" role="status">Cleared {props.site}’s cookies and storage. Waiting for the page…</p>;
  const old = first.sentDyCookies.includes('_dyid');
  return (
    <p class={`note rc-status${old ? ' differs-ink' : ''}`} role="status">
      {old
        ? `The page still sent a _dyid, so a page on ${props.site} wrote the old visitor back. Close the site’s other tabs and click New visitor again.`
        : `Cleared ${props.site}’s cookies and storage. The page sent no _dyid: DY sees a new visitor.`}
    </p>
  );
}

// ---- While browsing by hand ----------------------------------------------------------------------

function LiveSection({ live, good, now }: { live: Finding[]; good: RunRecord; now: number }) {
  return (
    <Section title="This page against the good run" aside={`${MODE_NAME[good.mode]} · ${dayText(good.started, now)}`}>
      <ul class="checks">
        {live.map((f) => (
          <CheckRow key={f.key} c={f.check} />
        ))}
      </ul>
    </Section>
  );
}

// ---- Recording ------------------------------------------------------------------------------------

function RecordingCard({ rec, site, now }: { rec: Recording | null; site: string; now: number }) {
  const paused = !!rec?.paused;
  const pages = rec ? rec.pages.filter((x) => !x.drop).length : 0;
  const actions = rec ? rec.actions.filter((a) => !a.drop).length : 0;
  const line = !rec || (!pages && !actions) ? `Nothing yet: browse ${site} and it fills in` : `${plural(pages, 'page')}, ${plural(actions, 'action')} ${sinceText(rec.since, now)}`;
  return (
    <div class="card rc-rec">
      <span class={`rc-rec-dot${paused ? ' rc-rec-dot--paused' : ''}`} aria-hidden="true" />
      <span class="rc-rec-text">
        <span class="rc-rec-title">{paused ? 'Recording paused' : 'Recording as you browse'}</span>
        <span class="rc-rec-sub">{line}</span>
      </span>
      <button type="button" class="btn" onClick={() => void edit(site, { paused: !paused })}>
        <Icon d={paused ? ICON.play : ICON.pause} />
        {paused ? 'Resume' : 'Pause'}
      </button>
    </div>
  );
}

// ---- The replay set ---------------------------------------------------------------------------------

function ReplaySet(props: {
  rec: Recording | null;
  plan: Plan;
  perType: string;
  onPerType: (v: string) => void;
  editing: boolean;
  onEditing: (v: boolean) => void;
  site: string;
  mode: RunMode;
}) {
  const { rec, plan } = props;
  const summary = setSummary(rec, plan);
  return (
    <Section title="Replay set" aside={summary || undefined}>
      <div class="rc-per">
        <label for="rc-per">Pages of each type, most varied first</label>
        <select id="rc-per" class="rc-select dsi-mono" value={props.perType} onChange={(e) => props.onPerType((e.target as HTMLSelectElement).value)}>
          <option value="3">3</option>
          <option value="5">5</option>
          <option value="10">10</option>
          <option value="all">All</option>
        </select>
      </div>
      {plan.kinds.length > 0 ? (
        <table class="dsi-table rc-kinds">
          <thead>
            <tr>
              <th scope="col">Page type</th>
              <th scope="col">Kept</th>
              <th scope="col">URL patterns</th>
            </tr>
          </thead>
          <tbody>
            {plan.kinds.map((k) => (
              <tr key={k.kind}>
                <th scope="row">{KIND_LABEL[k.kind]}</th>
                <td class="dsi-mono rc-kept">
                  {k.kept} of {k.of}
                </td>
                <td class="dsi-mono rc-patterns">
                  {k.patterns.length ? k.patterns.map((x) => <span key={x}>{x}</span>) : <span class="muted">none kept</span>}
                  {k.fullOnly && <span class="muted">full only</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p class="empty">Browse the site as a visitor would: the home page, a few categories and products, a search, the cart. Each page type you open joins the set.</p>
      )}
      {rec && plan.kinds.length > 0 && (
        <>
          <ul class="rc-actions" aria-label="Recorded actions">
            {plan.actions.map((a) => (
              <li key={a.key} class={a.never ? 'rc-action rc-action--never' : 'rc-action'}>
                <span class="rc-action-label">{a.label}</span>
                <span class="rc-action-detail">{a.detail}</span>
              </li>
            ))}
          </ul>
          {plan.signals.of > 0 && (
            <p class="note">
              {plan.signals.covered === plan.signals.of
                ? `Covers all ${plural(plan.signals.of, 'DY signal')} seen while recording${props.mode === 'quick' ? ', apart from those after a click' : ''}.`
                : `Covers ${plan.signals.covered} of ${plural(plan.signals.of, 'DY signal')} seen while recording. Not covered: ${plan.signals.missing.map(signalText).join(', ')}.`}
            </p>
          )}
          <button type="button" class="link rc-edit-link" aria-expanded={props.editing} onClick={() => props.onEditing(!props.editing)}>
            {props.editing ? 'Hide the steps' : 'See every step, pin or drop'}
          </button>
          {props.editing && <StepEditor rec={rec} plan={plan} site={props.site} />}
        </>
      )}
    </Section>
  );
}

function StepEditor({ rec, plan, site }: { rec: Recording; plan: Plan; site: string }) {
  const [confirmClear, setConfirmClear] = useState(false);
  const target = (s: PlanStep): RecEdit | null => (s.action ? { action: s.action.key } : s.kind === 'page' ? { page: s.pageKey } : null);
  const dropped = [...rec.pages.filter((x) => x.drop).map((x) => ({ key: x.key, label: pathText(x.url), edit: { page: x.key } as RecEdit })), ...rec.actions.filter((a: RecAction) => a.drop).map((a) => ({ key: a.key, label: `${a.label} on ${pathText(a.url)}`, edit: { action: a.key } as RecEdit }))];
  return (
    <div class="rc-editor">
      <ol class="rc-steps" aria-label="Every step of the run">
        {plan.steps.map((s, i) => {
          const t = target(s);
          return (
            <li key={s.key} class="rc-step">
              <span class="rc-step-n dsi-mono">{i + 1}</span>
              <span class="rc-step-body">
                <span class="rc-step-label">
                  {s.label}
                  {s.pinned && <span class="rc-pin">pinned</span>}
                </span>
                <span class="rc-step-path dsi-mono">{pathText(s.url)}</span>
              </span>
              {t && (
                <span class="rc-step-tools">
                  <button type="button" class="link" onClick={() => void edit(site, { ...t, pin: !s.pinned } as RecEdit)}>
                    {s.pinned ? 'Unpin' : 'Pin'}
                  </button>
                  <button type="button" class="link" onClick={() => void edit(site, { ...t, drop: true } as RecEdit)}>
                    Drop
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {plan.left.length > 0 && (
        <details class="rc-left">
          <summary>{plural(plan.left.length, 'other recorded page')}, not in the set</summary>
          <ul class="rc-steps">
            {plan.left.slice(0, 60).map((x) => (
              <li key={x.key} class="rc-step">
                <span class="rc-step-body">
                  <span class="rc-step-label">{KIND_LABEL[x.kind]}</span>
                  <span class="rc-step-path dsi-mono">{pathText(x.url)}</span>
                </span>
                <span class="rc-step-tools">
                  <button type="button" class="link" onClick={() => void edit(site, { page: x.key, pin: true })}>
                    Pin
                  </button>
                  <button type="button" class="link" onClick={() => void edit(site, { page: x.key, drop: true })}>
                    Drop
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {dropped.length > 0 && (
        <details class="rc-left">
          <summary>{plural(dropped.length, 'dropped step')}</summary>
          <ul class="rc-steps">
            {dropped.map((d) => (
              <li key={d.key} class="rc-step">
                <span class="rc-step-body">
                  <span class="rc-step-path dsi-mono">{d.label}</span>
                </span>
                <span class="rc-step-tools">
                  <button type="button" class="link" onClick={() => void edit(site, { ...d.edit, drop: false } as RecEdit)}>
                    Put back
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <p class="note">Pinned steps run every time. Dropped steps never do, until you put them back. Pages after an order or on the way to paying never run.</p>
      {confirmClear ? (
        <div class="rc-clear">
          <span class="note">Forget everything recorded on {site}? Runs and the good run stay.</span>
          <button type="button" class="btn" onClick={() => void edit(site, { clear: true }).then(() => setConfirmClear(false))}>
            Forget the recording
          </button>
          <button type="button" class="link" onClick={() => setConfirmClear(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" class="link rc-edit-link" onClick={() => setConfirmClear(true)}>
          Clear the recording
        </button>
      )}
    </div>
  );
}

// ---- Run ------------------------------------------------------------------------------------------------

function RunControls(props: {
  plan: Plan;
  mode: RunMode;
  onMode: (m: RunMode) => void;
  newVisitor: boolean;
  onNewVisitor: (v: boolean) => void;
  hasLogin: boolean;
  ended: RunState | null;
  onRun: () => void;
  recording: boolean;
}) {
  const { plan, mode } = props;
  const needsLogin = mode === 'full' && plan.steps.some((s) => s.kind === 'login') && !props.hasLogin;
  const can = plan.steps.length > 0;
  return (
    <div class="rc-controls">
      <div class="rc-seg" role="group" aria-label="Kind of check">
        {(['quick', 'full'] as RunMode[]).map((m) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => props.onMode(m)}>
            {m === 'quick' ? 'Quick' : 'Full'}
          </button>
        ))}
      </div>
      <p class="rc-mode-text">{can ? modeText(plan, mode) : 'Nothing to run yet: the run replays what you browse on this site.'}</p>
      {needsLogin && <p class="note">No test login saved for this site, so the run skips the sign-in. Add one under Test login.</p>}
      <label class="rc-check">
        <input type="checkbox" checked={props.newVisitor} onChange={(e) => props.onNewVisitor((e.target as HTMLInputElement).checked)} />
        <span>
          Start the run as a new visitor
          <span class="note rc-check-hint">Clears the site’s cookies and storage first, for your own tabs on it too.</span>
        </span>
      </label>
      <button type="button" class="btn btn--primary rc-go" disabled={!can} onClick={props.onRun}>
        {mode === 'quick' ? 'Run quick check' : 'Run full check'}
      </button>
      <p class="note rc-center">Opens in its own window. Your tab stays put.</p>
      {props.ended?.message && (
        <p class="note rc-center" role="status">
          {props.ended.message}
        </p>
      )}
    </div>
  );
}

function Running({ run }: { run: RunState }) {
  const pct = run.total ? Math.round(((run.index + (run.phase === 'comparing' ? 1 : 0.5)) / run.total) * 100) : 0;
  const comparing = run.phase === 'comparing';
  return (
    <div class="rc-running" role="status">
      <div class="rc-running-head">
        <span class="rc-running-title">{comparing ? `${MODE_NAME[run.mode]}: comparing` : `${MODE_NAME[run.mode]}: step ${run.index + 1} of ${run.total}`}</span>
        <span class="rc-running-where">in its own window</span>
      </div>
      <div class="qa-bar qa-bar--big" aria-hidden="true">
        <i style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <span class="rc-running-label">{run.label}</span>
      {run.path && <span class="rc-running-path dsi-mono">{run.path}</span>}
      {run.wait && !run.pause && <span class="rc-running-wait">{run.wait}</span>}
      {run.pause && (
        <div class="rc-pause">
          <span class="rc-pause-head">
            <Icon d={ICON.hand} class="rc-icon--hand" />
            Paused for you
          </span>
          <p>{run.pause.text}</p>
          <div class="actions">
            <button type="button" class="btn" onClick={() => control('continue')}>
              Carry on
            </button>
            <button type="button" class="btn" onClick={() => control('skip')}>
              Skip this step
            </button>
          </div>
        </div>
      )}
      {!comparing && (
        <button type="button" class="btn rc-stop" onClick={() => control('stop')}>
          Stop
        </button>
      )}
    </div>
  );
}

// ---- Last run ---------------------------------------------------------------------------------------------

function ChangeCard({ c }: { c: Change }) {
  const where = c.kind ? `${c.area} · ${KIND_LABEL[c.kind]}` : `${c.area} · across the run`;
  return (
    <div class={`rc-change${c.better ? ' rc-change--better' : ''}`}>
      <div class="rc-change-head">
        <StatusIcon status={c.better ? 'ok' : 'differs'} />
        <span class="rc-change-where">{where}</span>
        {c.kind && (
          <span class="rc-change-count dsi-mono">
            {c.count} of {c.of}
          </span>
        )}
      </div>
      <span class="rc-change-what">
        <Codey text={c.what} />
        {c.where.length > 0 && c.kind && (
          <>
            {' '}
            on <code class="rc-code">{c.where.slice(0, 3).join(', ')}</code>
          </>
        )}
      </span>
      {c.detail && (
        <span class="rc-change-detail">
          <Codey text={c.detail} />
        </span>
      )}
      <span class="rc-change-was">{c.was}</span>
    </div>
  );
}

function LastRun(props: { site: string; last: RunRecord; good: RunRecord | null; cmp: Comparison | null; now: number; onAgain: () => void }) {
  const { last, good, cmp } = props;
  const mask = useMask();
  const isGood = !!good && good.id === last.id;
  let led: LedKind = 'none';
  let title: string;
  let sub: string;
  if (cmp) {
    const n = cmp.changes.length;
    led = n ? 'differs' : 'ok';
    title = n ? plural(n, 'change') : 'No changes';
    sub = `since the good run ${whenText(cmp.good.started, props.now)}`;
  } else if (isGood) {
    led = 'ok';
    title = 'The good run';
    sub = `later ${last.mode} checks are compared with it`;
  } else {
    title = last.complete ? 'Not compared' : 'Stopped before the end';
    sub = last.complete ? 'no good run yet' : 'so it isn’t the good run';
  }
  const failedSteps = last.steps.filter((s) => s.status === 'failed' || s.status === 'skipped');
  const everythingElse = cmp && cmp.compared > 0;
  return (
    <Section title="Last run" aside={runHead(last, props.now)}>
      <div class="card rc-last">
        <div class="rc-last-head">
          <Led kind={led} />
          <span class="rc-last-title">{title}</span>
          <span class="rc-last-sub">{sub}</span>
        </div>
        {cmp?.changes.map((c) => <ChangeCard key={`${c.area}|${c.kind}|${c.key}`} c={c} />)}
        {cmp && cmp.better.length > 0 && (
          <>
            <span class="dsi-label">Now as expected</span>
            {cmp.better.map((c) => (
              <ChangeCard key={`b|${c.area}|${c.kind}|${c.key}`} c={c} />
            ))}
          </>
        )}
        <ul class="rc-notes">
          {cmp?.controlGroup && (
            <NoteLine icon="info">
              Every Choose came back NO_DECISION, though the good run’s decided: this visitor may be in DY’s global control group.{' '}
              <button type="button" class="link" onClick={props.onAgain}>
                Run again as a new visitor
              </button>
            </NoteLine>
          )}
          {!cmp && last.allNoDecision && last.chooses > 0 && (
            <NoteLine icon="info">
              Every Choose came back NO_DECISION: this visitor may be in DY’s global control group.{' '}
              <button type="button" class="link" onClick={props.onAgain}>
                Run again as a new visitor
              </button>
            </NoteLine>
          )}
          {cmp?.failed.map((f) => (
            <NoteLine key={f} icon="differs">
              Didn’t run: {mask.text(f)}
            </NoteLine>
          ))}
          {cmp?.notCounted.map((n) => (
            <NoteLine key={n} icon="info" tone="muted">
              Not counted: {n}.
            </NoteLine>
          ))}
          {last.steps
            .filter((s) => s.status === 'swapped' && s.note)
            .map((s) => (
              <NoteLine key={`s${s.key}`} icon="info">
                {mask.text(s.note!)}
              </NoteLine>
            ))}
          {last.pauses.map((x, i) => (
            <NoteLine key={`p${i}`} icon="hand">
              {mask.text(x)}
            </NoteLine>
          ))}
          {(last.notes ?? []).map((x, i) => (
            <NoteLine key={`n${i}`} icon="info">
              {x}
            </NoteLine>
          ))}
          {cmp && (cmp.unmatched.missing > 0 || cmp.unmatched.added > 0) && (
            <NoteLine icon="info" tone="muted">
              {[
                cmp.unmatched.missing ? `${plural(cmp.unmatched.missing, 'step')} of the good run weren’t in this run` : '',
                cmp.unmatched.added ? `${plural(cmp.unmatched.added, 'step')} had nothing to compare with` : '',
              ]
                .filter(Boolean)
                .join(', and ')}
              : the replay set changed since. Mark this run as good to compare the next one with it.
            </NoteLine>
          )}
          {everythingElse && (
            <NoteLine icon="ok">
              {cmp!.changes.length ? 'Everything else matched' : 'Everything matched'} on {plural(cmp!.compared, 'step')}: page types and data, events and their property
              types, Choose decisions, identity and consent.
            </NoteLine>
          )}
          {isGood && (
            <NoteLine icon="ok">
              {plural(last.steps.filter((s) => s.shape).length, 'step')} kept as the good run{last.newVisitor ? ', as a new visitor' : ''}.
            </NoteLine>
          )}
        </ul>
        {failedSteps.length > 0 && (
          <details class="rc-left">
            <summary>{plural(failedSteps.length, 'step')} skipped or failed</summary>
            <ul class="rc-steps">
              {failedSteps.map((s) => (
                <li key={s.key} class="rc-step">
                  <span class="rc-step-body">
                    <span class="rc-step-label">{s.label}</span>
                    <span class="rc-step-path dsi-mono">{mask.text(s.note ?? s.status)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
        <div class="rc-last-actions">
          <CopyButton class="btn" label="Copy changes" title="Copy what changed since the good run, for the site’s developers" text={() => mask.text(changesNote(props.site, last, cmp, VERSION))} />
          {!isGood && (
            <button type="button" class="btn" onClick={() => void markGood(props.site, last.id)} title="Later runs of this kind are compared with this one">
              <Icon d={ICON.star} />
              Mark as good run
            </button>
          )}
        </div>
        {!isGood && good === null && last.complete === false && <p class="note">The first complete run of each kind becomes its good run.</p>}
        <p class="note rc-when">
          Ran {dayText(last.started, props.now)} {hhmm(last.started)} to {hhmm(last.ended)}
          {last.newVisitor ? ' as a new visitor' : ''}.
        </p>
      </div>
    </Section>
  );
}

// ---- Test login ------------------------------------------------------------------------------------------

function LoginNotepad({ site, login }: { site: string; login: TestLogin | null }) {
  const mask = useMask();
  const [form, setForm] = useState<{ user: string; password: string } | null>(null);
  const [show, setShow] = useState(false);
  const key = loginKey(site);
  const save = async (e: Event) => {
    e.preventDefault();
    if (!form?.user.trim() || !form.password) return;
    const value: TestLogin = { user: form.user.trim(), password: form.password, saved: Date.now() };
    await chrome.storage.local.set({ [key]: value });
    setForm(null);
    setShow(false);
  };
  const editing = form !== null || !login;
  const f = form ?? { user: '', password: '' };
  return (
    <Section title="Test login">
      <p class="note">
        For {site}’s test account only. Kept in this browser alone: never synced, never in an exported log. The full check types it into the sign-in form you recorded.
      </p>
      {editing ? (
        <form class="card rc-login" onSubmit={(e) => void save(e)} autocomplete="off">
          <label class="rc-field">
            <span class="dsi-label">User or email</span>
            <input type="text" value={f.user} autocomplete="off" spellcheck={false} onInput={(e) => setForm({ ...f, user: (e.target as HTMLInputElement).value })} />
          </label>
          <div class="rc-field">
            <label class="dsi-label" for="rc-test-password">
              Password
            </label>
            <span class="rc-secret-row">
              <input
                id="rc-test-password"
                type="text"
                class={show ? '' : 'rc-secret'}
                value={f.password}
                autocomplete="off"
                spellcheck={false}
                onInput={(e) => setForm({ ...f, password: (e.target as HTMLInputElement).value })}
              />
              <button type="button" class="btn" aria-pressed={show} aria-label={show ? 'Hide the password' : 'Show the password'} onClick={() => setShow(!show)}>
                {show ? 'Hide' : 'Show'}
              </button>
            </span>
          </div>
          <div class="actions">
            <button type="submit" class="btn btn--primary" disabled={!f.user.trim() || !f.password}>
              Save test login
            </button>
            {login && (
              <button type="button" class="btn" onClick={() => setForm(null)}>
                Cancel
              </button>
            )}
          </div>
        </form>
      ) : (
        <div class="card rc-login">
          <div class="rc-login-row">
            <span class="dsi-label">User</span>
            <span class="dsi-mono rc-login-value">{mask.on ? '••••••' : login.user}</span>
            <CopyButton label="Copy" title="Copy the test user" text={() => login.user} />
          </div>
          <div class="rc-login-row">
            <span class="dsi-label">Password</span>
            <span class="dsi-mono rc-login-value">••••••••</span>
            <CopyButton label="Copy" title="Copy the test password" text={() => login.password} />
          </div>
          <div class="actions">
            <button type="button" class="btn" onClick={() => setForm({ user: login.user, password: login.password })}>
              Change
            </button>
            <button type="button" class="btn" onClick={() => void chrome.storage.local.remove(key)}>
              Delete
            </button>
          </div>
        </div>
      )}
    </Section>
  );
}
