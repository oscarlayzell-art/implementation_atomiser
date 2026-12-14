// Review and share (14 Dec 2026): Go-live QA's third stage, in place of the Share menu there. The
// account manager picks who it is for, reads what is still open before sending, sees what that
// reader gets, and copies or downloads it. Every output comes from the same fix list (checks/
// share.ts); nothing is sent anywhere by the tool. The test login goes into the validation ticket
// only.

import { useEffect, useState } from 'preact/hooks';
import type { FixList } from '../checks/fixes.ts';
import type { QaStep } from '../checks/qa.ts';
import {
  aiJson, aiMarkdown, emailHtml, emailText, reportFileName, reportHtml, reviewMeta, reviewTitle, sharedPriority, summaryOf, testedBlock, ticketHtml, ticketMarkdown, ticketsHtml,
  ticketsMarkdown, whenText,
} from '../checks/share.ts';
import { ticketLines, validationTicketHtml, validationTicketText, type TicketOptions, type ValidationTicket } from '../checks/validation-ticket.ts';
import { CopyButton, useMask, useRemembered, writeClipboard } from './parts.tsx';
import { copyRich, downloadFile } from './share-menu.tsx';

type Audience = 'business' | 'developers' | 'ai' | 'qa';

const AUDIENCES: Array<{ id: Audience; title: string; text: string; gets: string }> = [
  { id: 'business', title: 'Business contact', text: 'Email or report, in plain language', gets: 'the business contact gets' },
  { id: 'developers', title: 'Developers', text: 'One ticket per fix', gets: 'developers get' },
  { id: 'ai', title: 'AI assistant', text: 'Brief with checks to pass', gets: 'the AI assistant gets' },
  { id: 'qa', title: 'DY’s QA team', text: 'Validation ticket', gets: 'DY’s QA team gets' },
];

const PRIORITY = { high: 'High', medium: 'Medium', low: 'Low' } as const;
const n = (k: number, one: string, many = `${one}s`): string => `${k} ${k === 1 ? one : many}`;

interface SendItem {
  kind: 'ok' | 'warn' | 'open';
  title: string;
  text: string;
  action?: { label: string; run: () => void };
}

function SendIcon({ kind }: { kind: SendItem['kind'] }) {
  return (
    <span class={`send-ico send-ico--${kind}`} aria-hidden="true">
      {kind === 'ok' ? '✓' : kind === 'warn' ? '!' : ''}
    </span>
  );
}

/** A line of the preview with its `code` marks as code. */
function Marked({ text }: { text: string }) {
  const parts = text.split(/`([^`]+)`/g);
  return (
    <>
      {parts.map((p, i) => (i % 2 ? <code key={i}>{p}</code> : p))}
    </>
  );
}

export function QaShareSheet(props: {
  /** What goes out: the fix list with the account manager's choices applied. Built once as the sheet opens. */
  list: FixList;
  /** The API engagement step, for clicks still to check in DY's API logs. */
  engagement: Pick<QaStep, 'status' | 'text'> | null;
  ticket: (() => ValidationTicket) | null;
  ticketLogin: TicketOptions['login'];
  /** The run's checklist as plain text. */
  checklist: () => string;
  /** Back to the Fixes tab, to set priorities or ask a question. */
  onFixes: () => void;
  onOpenApi?: () => void;
}) {
  const l = props.list;
  const mask = useMask();
  const [who, setWho] = useRemembered<Audience>('ia.qa.audience', 'developers');
  const audience = AUDIENCES.find((a) => a.id === who) ?? AUDIENCES[1];
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [status, setStatus] = useState('');
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const o = { timeZone: tz, note };
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(''), 6000);
    return () => clearTimeout(t);
  }, [status]);
  const said = (ok: boolean, text: string) => setStatus(ok ? text : 'Copy failed. Try again, or use Download report.');

  const block = testedBlock(l);
  const fixes = l.fixes.length;
  const qs = l.questions.length;
  const unasked = l.review?.unasked ?? 0;
  const anyPriority = l.fixes.some((f) => f.priority);
  const unset = l.fixes.filter((f) => !f.priority).length;
  const ticket = who === 'qa' && props.ticket ? props.ticket() : null;
  const login = props.ticketLogin ?? null;
  const ticketOptions: TicketOptions = { timeZone: tz, login, fixes: l.fixes.map((f) => ({ title: f.developer.title, priority: sharedPriority(l, f) })) };
  const yours = ticket ? ticket.fields.filter((f) => f.source === 'you' && !(f.name === 'Username/Password' && login)).length : 0;
  const toCheck = ticket ? ticket.fields.filter((f) => f.source === 'check').length : 0;

  const items: SendItem[] = [];
  items.push(
    fixes || qs
      ? {
          kind: 'ok',
          title: `${n(fixes, 'fix', 'fixes')}${qs ? ` and ${n(qs, 'question')}` : ''}`,
          text: [qs ? `You confirmed the ${qs === 1 ? 'question' : 'questions'}.` : 'In the order shown on Fixes.', l.review?.left ? `${n(l.review.left, 'fix', 'fixes')} left out.` : null, l.review?.fixed.length ? `${l.review.fixed.length} done.` : null].filter(Boolean).join(' '),
        }
      : { kind: 'ok', title: 'Nothing to fix in this run', text: 'The outputs say what was tested and what passed.' },
  );
  if (unasked) items.push({ kind: 'warn', title: `${n(unasked, 'question')} not asked`, text: `${unasked === 1 ? 'It stays' : 'They stay'} out until you choose Ask them.`, action: { label: 'Review questions', run: props.onFixes } });
  if (fixes && anyPriority && unset) items.push({ kind: 'warn', title: `${n(unset, 'fix has', 'fixes have')} no priority`, text: `${unset === 1 ? 'It' : 'They'} will read as Medium.`, action: { label: 'Set priorities', run: props.onFixes } });
  if (fixes > 1 && !anyPriority) items.push({ kind: 'open', title: 'No priorities set', text: 'The fixes go out in the order shown, and no output names a priority.', action: { label: 'Set priorities', run: props.onFixes } });
  if (props.engagement?.status === 'missed') {
    items.push({ kind: 'warn', title: 'Check the API clicks in DY’s API logs first', text: 'Not in the logs adds a fix; found there adds it to what’s working.', ...(props.onOpenApi ? { action: { label: 'Open the API page', run: props.onOpenApi } } : {}) });
  }
  for (const x of block.open) items.push({ kind: 'open', title: `${x.title} not tested: ${x.why}`, text: x.covers ? `Every output will say ${x.covers} was not covered.` : 'Every output will say so.' });
  if (ticket && yours) items.push({ kind: 'open', title: `${n(yours, 'field')} marked [Add yourself]`, text: `Yours to fill in once pasted${toCheck ? `, and ${toCheck} marked [check] to confirm` : ''}.` });

  const copyTicket = (i: number) => async () => copyRich(ticketHtml(l, l.fixes[i], o), ticketMarkdown(l, l.fixes[i], o));
  const report = () => {
    const name = reportFileName(l);
    downloadFile(reportHtml(l, o), name, 'text/html');
    said(true, `Saved ${name} to your Downloads folder.`);
  };
  const brief = (kind: 'md' | 'json') => {
    const base = reportFileName(l).replace(/^dy-review-/, 'dy-fixes-').replace(/\.html$/, '');
    if (kind === 'md') downloadFile(aiMarkdown(l), `${base}.md`, 'text/markdown');
    else downloadFile(`${JSON.stringify(aiJson(l), null, 2)}\n`, `${base}.json`, 'application/json');
    said(true, `Saved ${base}.${kind} to your Downloads folder.`);
  };
  const head = (title: string, meta: string) => (
    <>
      <p class="paper-title">{mask.text(title)}</p>
      <p class="paper-meta">{mask.text(meta)}</p>
    </>
  );
  const tested = (label = 'What we tested') => (
    <>
      <p class="paper-label">{label}</p>
      <ul class="paper-list">
        {block.lines.map((x) => (
          <li key={x.label}>
            <b>{x.label}:</b> <Marked text={mask.text(x.text)} />
          </li>
        ))}
      </ul>
    </>
  );
  const devMeta = [`Checked ${whenText(l, tz, false)}`, n(l.loads, 'page load'), block.conditions || null].filter(Boolean).join(' · ');

  return (
    <div class="sheet">
      <section class="sheet-block" aria-label="Who is it for?">
        <h2 class="fix-group-title">Who is it for?</h2>
        <div class="aud" role="radiogroup" aria-label="Who is it for?">
          {AUDIENCES.filter((a) => a.id !== 'qa' || props.ticket).map((a) => (
            <button key={a.id} type="button" role="radio" aria-checked={who === a.id} class="aud-card" onClick={() => setWho(a.id)}>
              <span class="aud-dot" aria-hidden="true" />
              <span class="aud-words">
                <span class="aud-title">{a.title}</span>
                <span class="aud-text">{a.text}</span>
              </span>
            </button>
          ))}
        </div>
      </section>

      <section class="sheet-block" aria-label="Before you send">
        <h2 class="fix-group-title">Before you send</h2>
        <ul class="send">
          {items.map((it) => (
            <li key={it.title} class={`send-row send-row--${it.kind}`}>
              <SendIcon kind={it.kind} />
              <span class="send-words">
                <span class="send-title">{mask.text(it.title)}</span>
                <span class="send-text">{it.text}</span>
              </span>
              {it.action && (
                <button type="button" class="btn btn--small" onClick={it.action.run}>
                  {it.action.label}
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section class="sheet-block" aria-label={`Preview: what ${audience.gets}`}>
        <h2 class="fix-group-title">Preview: what {audience.gets}</h2>
        <div class="paper">
          {who === 'developers' && (
            <>
              {head(`DY implementation fixes: ${l.host ?? 'this site'}`, devMeta)}
              {tested()}
              <p class="paper-label">
                {n(fixes, 'ticket')}
                {qs ? ` and ${n(qs, 'question')}` : ''}
              </p>
              {fixes > 0 && (
                <ol class="paper-tickets">
                  {l.fixes.map((f, i) => (
                    <li key={f.id + i}>
                      <span class="paper-ticket-title">
                        <Marked text={mask.text(f.developer.title)} />
                      </span>
                      <CopyButton label="Copy" title={`Copy ticket ${i + 1} as formatted text`} text={() => ''} run={copyTicket(i)} />
                    </li>
                  ))}
                </ol>
              )}
              {l.questions.map((q) => (
                <p key={q.id} class="paper-q">
                  Question: {q.title}
                </p>
              ))}
            </>
          )}
          {who === 'business' && (
            <>
              {head(reviewTitle(l), reviewMeta(l, o))}
              {note.trim() && <p class="paper-note">{note.trim()}</p>}
              <p class="paper-label">Summary</p>
              <p>
                <Marked text={mask.text(summaryOf(l, tz))} />
              </p>
              {tested()}
              {fixes > 0 && (
                <>
                  <p class="paper-label">What to fix</p>
                  <ol class="paper-tickets">
                    {l.fixes.map((f, i) => (
                      <li key={f.id + i}>
                        <span class="paper-ticket-title">
                          <Marked text={mask.text(f.business.title)} />
                        </span>
                        {sharedPriority(l, f) && <span class="paper-pill">{PRIORITY[sharedPriority(l, f)!]}</span>}
                      </li>
                    ))}
                  </ol>
                </>
              )}
              {l.questions.map((q) => (
                <p key={q.id} class="paper-q">
                  Question: {q.title}
                </p>
              ))}
            </>
          )}
          {who === 'ai' && (
            <>
              {head(`Dynamic Yield fixes for ${l.host ?? 'this site'}`, `${n(fixes, 'task')}${qs ? `, ${n(qs, 'open question')}` : ''} · DY rules that apply to every task · acceptance criteria per task`)}
              {tested('What was tested')}
              {fixes > 0 && (
                <>
                  <p class="paper-label">Tasks</p>
                  <ol class="paper-tickets">
                    {l.fixes.map((f, i) => (
                      <li key={f.id + i}>
                        <span class="paper-ticket-title">
                          <Marked text={mask.text(f.ai.title)} />
                        </span>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </>
          )}
          {who === 'qa' && ticket && (
            <>
              {head(`Implementation validation: ${ticket.host ?? 'this site'}`, 'For a Jira description, in your team’s field order')}
              <ul class="paper-list paper-list--fields">
                {ticketLines(ticket, { ...ticketOptions, login: login ? { user: login.user, password: '••••••••' } : null }).map((x) => (
                  <li key={x.name}>
                    <b>{x.name}:</b> {mask.text(x.text)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </section>

      <div class="sheet-actions">
        {who === 'developers' && (
          <>
            <button type="button" class="btn btn--primary" disabled={!fixes && !qs} onClick={async () => said(await copyRich(ticketsHtml(l, o), ticketsMarkdown(l, o)), `Copied ${n(fixes, 'ticket')} as formatted text. Paste them into the tracker.`)}>
              Copy all {n(fixes, 'ticket')}
            </button>
            <button type="button" class="btn" onClick={report}>
              Download report
            </button>
          </>
        )}
        {who === 'business' && (
          <>
            <button type="button" class="btn btn--primary" onClick={async () => said(await copyRich(emailHtml(l, o), emailText(l, o)), 'Copied for email. Paste it into your message.')}>
              Copy for email
            </button>
            <button type="button" class="btn" onClick={report}>
              Download report
            </button>
          </>
        )}
        {who === 'ai' && (
          <>
            <button type="button" class="btn btn--primary" onClick={async () => said(await writeClipboard(aiMarkdown(l)), `Copied the brief: ${n(fixes, 'task')}. Paste it into the assistant.`)}>
              Copy the brief
            </button>
            <button type="button" class="btn" onClick={() => brief('md')}>
              Download .md
            </button>
            <button type="button" class="btn" onClick={() => brief('json')}>
              Download .json
            </button>
          </>
        )}
        {who === 'qa' && ticket && (
          <button
            type="button"
            class="btn btn--primary"
            onClick={async () =>
              said(
                await copyRich(validationTicketHtml(ticket, ticketOptions), validationTicketText(ticket, ticketOptions)),
                `Copied for a Jira description: ${ticket.fields.length - yours} of ${ticket.fields.length} fields filled${login ? ', the test login included' : ''}.`,
              )
            }
          >
            Copy validation ticket
          </button>
        )}
      </div>
      {who === 'developers' && (
        <p class="note sheet-foot">
          Copies formatted text, so a tracker keeps the headings and code.{' '}
          <button type="button" class="link" onClick={async () => said(await writeClipboard(ticketsMarkdown(l, o)), `Copied ${n(fixes, 'ticket')} as Markdown. Each starts at its ## line.`)}>
            Copy as Markdown instead
          </button>
        </p>
      )}
      {who === 'business' &&
        (noteOpen ? (
          <label class="share-note sheet-note">
            <span>Your note, at the top of the email and the report</span>
            <textarea rows={3} value={note} onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)} placeholder="What this review covers, any deadline, and an offer to walk the team through it." />
          </label>
        ) : (
          <p class="note sheet-foot">
            <button type="button" class="link" onClick={() => setNoteOpen(true)}>
              Add a note for their team
            </button>
            {' · '}
            <button type="button" class="link" onClick={async () => said(await writeClipboard(emailText(l, o)), 'Copied as plain text.')}>
              Copy as plain text
            </button>
          </p>
        ))}
      {who === 'qa' && <p class="note sheet-foot">Lines marked [Add yourself] are yours to fill in.{login ? ' The saved test login goes into this ticket, and nowhere else.' : ''}</p>}
      <p class="note sheet-foot">
        DY IDs such as _dyid are included. The test login never is{who === 'qa' && login ? ', except in this ticket' : ''}.{' '}
        <button type="button" class="link" onClick={async () => said(await writeClipboard(props.checklist()), 'Copied the checklist as plain text.')}>
          Copy the checklist as plain text
        </button>
      </p>
      {status && (
        <p class="share-status" role="status">
          {status}
        </p>
      )}
    </div>
  );
}
