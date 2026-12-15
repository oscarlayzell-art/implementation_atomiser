// Share on Go-live QA and Home: the fix list (checks/fixes.ts) handed to the site's team without
// integrations, by clipboard or file. Copy for email puts rich text and plain text on the clipboard;
// tickets and the AI brief are Markdown; the report is one HTML file that prints to PDF. DY's IDs
// are shared as they are (decided 13 Dec 2026); the test login is never in the fix list.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { FixList } from '../checks/fixes.ts';
import { aiJson, aiMarkdown, emailHtml, emailText, reportFileName, reportHtml, ticketsMarkdown, type FixEdits } from '../checks/share.ts';
import { validationTicketHtml, validationTicketText, type TicketOptions, type ValidationTicket } from '../checks/validation-ticket.ts';
import { writeClipboard } from './parts.tsx';

/** Rich text with a plain-text copy, so mail apps keep headings and tickets get clean text. */
export async function copyRich(html: string, text: string): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) }),
      ]);
      return true;
    }
  } catch {
    // Falls through to the copy event below.
  }
  let ok = false;
  const onCopy = (e: ClipboardEvent) => {
    e.clipboardData?.setData('text/html', html);
    e.clipboardData?.setData('text/plain', text);
    e.preventDefault();
    ok = true;
  };
  document.addEventListener('copy', onCopy);
  try {
    document.execCommand('copy');
  } finally {
    document.removeEventListener('copy', onCopy);
  }
  return ok;
}

export function downloadFile(text: string, fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const Icon = ({ d }: { d: string }) => (
  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" dangerouslySetInnerHTML={{ __html: d }} />
);
const ICONS = {
  share: '<path d="M12 15V3M7.5 7.5L12 3l4.5 4.5"/><path d="M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  ticket: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M4 17v1a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1"/>',
  chip: '<rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4"/>',
  text: '<path d="M5 6h14M5 10h14M5 14h10M5 18h7"/>',
  clipboard: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9.5 4V3h5v1"/><path d="M9 11.5l2 2 4-4M9 17h6"/>',
};

const n = (k: number, one: string) => `${k} ${k === 1 ? one : `${one}s`}`;

export function ShareMenu(props: {
  /** Built on the click, from the log as it is then. */
  list: () => FixList;
  /** What Copy as plain text copies; the email's plain text when absent. */
  plainText?: () => string;
  plainLabel?: string;
  /** Go-live QA's implementation validation ticket, for DY's QA team. */
  ticket?: (() => ValidationTicket) | null;
  /** The site's saved test login: in the validation ticket only. */
  ticketLogin?: TicketOptions['login'];
  /** The account manager's edits to fixes on QA's Fixes tab: in the tickets only. */
  edits?: FixEdits;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [status, setStatus] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(''), 6000);
    return () => clearTimeout(t);
  }, [status]);

  const o = { timeZone: tz, note, edits: props.edits };
  const done = (ok: boolean, text: string) => {
    setStatus(ok ? text : 'Copy failed. Try again, or use Download report.');
    setOpen(false);
  };
  // Questions go out only once asked on QA's Fixes tab: say how many were held back.
  const held = (l: FixList) => (l.review?.unasked ? ` (${n(l.review.unasked, 'question')} held back until you ask ${l.review.unasked === 1 ? 'it' : 'them'} on QA › Fixes)` : '');
  const what = (l: FixList) => `${n(l.fixes.length, 'fix').replace('fixs', 'fixes')}${l.questions.length ? ` and ${n(l.questions.length, 'question')}` : ''}${held(l)}`;

  const actions = [
    {
      icon: ICONS.mail,
      title: 'Copy for email',
      text: 'The review for the site’s team: summary, what’s working, fixes, questions. Pastes into Outlook, Gmail or Google Docs.',
      run: async () => {
        const l = props.list();
        done(await copyRich(emailHtml(l, o), emailText(l, o)), `Copied for email: the review, with ${what(l)}. Paste it into your message.`);
      },
    },
    {
      icon: ICONS.ticket,
      title: 'Copy fixes as tickets',
      text: 'Markdown, one ticket per fix in the order to do them, then the questions. For Jira Cloud, GitHub or Linear.',
      run: async () => {
        const l = props.list();
        done(await writeClipboard(ticketsMarkdown(l, o)), `Copied ${n(l.fixes.length, 'ticket')} as Markdown. Each starts at its ## line.`);
      },
    },
    {
      icon: ICONS.download,
      title: 'Download report',
      text: 'The same review as one HTML file, with each fix’s developer details. Opens in any browser, prints to PDF.',
      run: async () => {
        const l = props.list();
        const name = reportFileName(l);
        downloadFile(reportHtml(l, o), name, 'text/html');
        done(true, `Saved ${name} to your Downloads folder.`);
      },
    },
    {
      icon: ICONS.chip,
      title: 'Copy for an AI assistant',
      text: 'Markdown with context, DY rules, tasks and acceptance checks, for the developers’ coding assistant.',
      run: async () => {
        const l = props.list();
        done(await writeClipboard(aiMarkdown(l)), `Copied the brief: ${n(l.fixes.length, 'task')}. Paste it into the assistant, or download it below.`);
      },
    },
  ];

  const copyTicket = async () => {
    const t = props.ticket!();
    const login = props.ticketLogin ?? null;
    const yours = t.fields.filter((f) => f.source === 'you' && !(f.name === 'Username/Password' && login)).length;
    const check = t.fields.filter((f) => f.source === 'check').length;
    const to = { timeZone: tz, login };
    done(
      await copyRich(validationTicketHtml(t, to), validationTicketText(t, to)),
      `Copied for a Jira description: ${t.fields.length - yours} of ${t.fields.length} fields filled${login ? ', the test login included' : ''}. Fill in the ${yours} marked [Add yourself]${check ? `, and confirm the ${check} marked [check]` : ''}.`,
    );
  };

  const downloadAi = (kind: 'md' | 'json') => {
    const l = props.list();
    const base = reportFileName(l).replace(/^dy-review-/, 'dy-fixes-').replace(/\.html$/, '');
    if (kind === 'md') downloadFile(aiMarkdown(l), `${base}.md`, 'text/markdown');
    else downloadFile(`${JSON.stringify(aiJson(l), null, 2)}\n`, `${base}.json`, 'application/json');
    done(true, `Saved ${base}.${kind} to your Downloads folder.`);
  };

  return (
    <div class="share" ref={root}>
      <button type="button" class="btn share-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon d={ICONS.share} />
        Share
      </button>
      {open && (
        <div class="share-menu" role="menu" aria-label="Share with the site’s team">
          <span class="share-head">Share with the site’s team</span>
          {actions.map((a) => (
            <button key={a.title} type="button" role="menuitem" class="share-item" onClick={() => void a.run()}>
              <span class="share-icon">
                <Icon d={a.icon} />
              </span>
              <span class="share-words">
                <span class="share-title">{a.title}</span>
                <span class="share-text">{a.text}</span>
              </span>
            </button>
          ))}
          <span class="share-sub">
            Download the brief as{' '}
            <button type="button" class="link" onClick={() => downloadAi('md')}>.md</button>
            {' or '}
            <button type="button" class="link" onClick={() => downloadAi('json')}>.json</button>
          </span>
          <span class="share-rule" aria-hidden="true" />
          <button
            type="button"
            role="menuitem"
            class="share-item share-item--plain"
            onClick={() => void writeClipboard(props.plainText ? props.plainText() : emailText(props.list(), o)).then((ok) => done(ok, 'Copied as plain text.'))}
          >
            <span class="share-icon share-icon--plain">
              <Icon d={ICONS.text} />
            </span>
            <span class="share-title">{props.plainLabel ?? 'Copy as plain text'}</span>
          </button>
          {noteOpen ? (
            <label class="share-note">
              <span>Your note, at the top of the email and the report</span>
              <textarea rows={3} value={note} onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)} placeholder="What this review covers, any deadline, and an offer to walk the team through it." />
            </label>
          ) : (
            <button type="button" class="link share-add-note" onClick={() => setNoteOpen(true)}>
              {note ? 'Edit your note' : 'Add a note for their team'}
            </button>
          )}
          {props.ticket && (
            <>
              <span class="share-rule" aria-hidden="true" />
              <span class="share-head">For DY’s QA team</span>
              <button type="button" role="menuitem" class="share-item share-item--ticket" onClick={() => void copyTicket()}>
                <span class="share-icon">
                  <Icon d={ICONS.clipboard} />
                </span>
                <span class="share-words">
                  <span class="share-title">Copy validation ticket</span>
                  <span class="share-text">The implementation validation request for a Jira description, filled from this run{props.ticketLogin ? ' and the saved test login' : ''}. Lines marked [Add yourself] are yours to fill in.</span>
                </span>
              </button>
            </>
          )}
          <p class="share-foot">DY IDs such as _dyid are included. The test login never is.</p>
        </div>
      )}
      {status && (
        <p class="share-status" role="status">
          {status}
        </p>
      )}
    </div>
  );
}
