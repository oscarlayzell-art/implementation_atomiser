// The go-live QA journey: a checklist that fills itself as the TAM browses a test journey. Each
// step ticks once the tool has seen it pass. From src/checks/qa.ts.

import { useState } from 'preact/hooks';
import { stampOf } from '../checks/notes.ts';
import { QA_STATUS_WORDS, QA_STEPS, qaNote, type QaReport, type QaStatus, type QaStep, type QaStepId } from '../checks/qa.ts';
import type { FixList } from '../checks/fixes.ts';
import { Capsule, CheckRow, PageHeader, ShareContext, StatusIcon, useFile, useMask } from './parts.tsx';
import { ShareMenu } from './share-menu.tsx';
import { clock, pathOf } from './view.ts';

function StepIcon({ status }: { status: QaStatus }) {
  if (status === 'ok' || status === 'differs') return <StatusIcon status={status} size={14} />;
  if (status === 'missed') return <span class="qa-missed" role="img" aria-label="Tried, DY saw nothing">!</span>;
  if (status === 'na') return <StatusIcon status="na" size={14} />;
  return <span class="qa-todo" role="img" aria-label="Not seen yet" />;
}

function Step({ s, onSkip }: { s: QaStep; onSkip: (skip: boolean) => void }) {
  const [open, setOpen] = useState(s.status === 'differs' || s.status === 'missed');
  const mask = useMask();
  return (
    <li class={`qa-step qa-step--${s.status}`}>
      <button type="button" class="qa-step-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <StepIcon status={s.status} />
        <span class="qa-step-body">
          <span class="qa-step-title">
            {s.title}
            <span class="qa-step-word">{QA_STATUS_WORDS[s.status]}</span>
          </span>
          <span class="qa-step-text">{mask.text(s.text)}</span>
        </span>
      </button>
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

export function QaPage(props: {
  report: QaReport | null;
  site: string | null;
  onStart: () => void;
  onStop: () => void;
  onSkip: (id: QaStepId, skip: boolean) => void;
  /** The fix list for this journey only, for Share and each finding's Copy as ticket. */
  share: (() => FixList) | null;
}) {
  const q = props.report;
  const mask = useMask();
  const file = useFile();
  if (!q) {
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
                  <span class="qa-step-title">{s.title}</span>
                  <span class="qa-step-text">{s.wants}</span>
                </span>
              </div>
            </li>
          ))}
        </ol>
      </>
    );
  }
  const complete = q.total > 0 && q.done === q.total;
  const checklist = () => mask.text(qaNote(q, props.site, stampOf));
  return (
    <ShareContext.Provider value={props.share}>
      <PageHeader
        title="Go-live QA"
        where={file ? `${file.name} · ${q.loads} page ${q.loads === 1 ? 'load' : 'loads'}` : `Started ${clock(q.since)} · ${q.loads} page ${q.loads === 1 ? 'load' : 'loads'}`}
        aside={
          <span class="title-aside">
            <Capsule kind={q.steps.some((s) => s.status === 'differs' || s.status === 'missed') ? 'differs' : complete ? 'ok' : 'none'}>{q.done} of {q.total}</Capsule>
            {props.share && <ShareMenu list={props.share} plainText={checklist} plainLabel="Copy the checklist as plain text" />}
          </span>
        }
      >
        {file
          ? 'The journey in this file, step by step. A step it doesn’t cover says what to do when recording one.'
          : 'Browse the journey: home, a category, a product with an Add to Cart, the cart, a test order, and a login. Each step ticks once the tool has seen it pass.'}
      </PageHeader>
      <div class="qa-bar qa-bar--big" aria-hidden="true">
        <i style={{ width: `${q.total ? Math.round((q.done / q.total) * 100) : 0}%` }} />
      </div>
      <ol class="qa-steps">
        {q.steps.map((s) => (
          <Step key={s.id} s={s} onSkip={(skip) => props.onSkip(s.id, skip)} />
        ))}
      </ol>
      {!file && (
        <div class="actions qa-actions">
          <button type="button" class="btn" onClick={props.onStop}>
            End the journey
          </button>
        </div>
      )}
    </ShareContext.Provider>
  );
}
