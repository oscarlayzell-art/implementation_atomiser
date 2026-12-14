// The dashboard, where the panel opens: five answers about the page in view, each linking to the
// page that explains it, under a header of facts, then what this page type is checked for. A
// Purchase leads whenever one fires. Read from src/checks/dashboard.ts.

import type { ComponentChildren } from 'preact';
import type { Answer, Body, DashboardReport } from '../checks/dashboard.ts';
import type { CheckStatus } from '../checks/types.ts';
import { adminUrl } from '../shared/dy.ts';
import { formatMs } from '../shared/text.ts';
import { stampOf } from '../checks/notes.ts';
import type { FixList } from '../checks/fixes.ts';
import { ExternalIcon, FileIcon, Led, MaskButton, reportAttrs, StatusIcon, useFile, useMask, type LedKind, type PageId } from './parts.tsx';
import { ShareMenu } from './share-menu.tsx';
import { pathOf } from './view.ts';

const LED: Record<CheckStatus, LedKind> = { ok: 'ok', differs: 'differs', unknown: 'none', na: 'none' };

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`;
}

function Chevron() {
  return (
    <svg class="dsi-card__chevron" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

function AnswerCard({ a, onOpen }: { a: Answer; onOpen: () => void }) {
  return (
    <button type="button" class={`dsi-card answer answer--${a.status}`} onClick={onOpen} {...reportAttrs({ kind: 'tile', id: `home.${a.id}`, label: a.question, status: a.status, detail: `${a.answer}. ${a.sub}` })}>
      <Led kind={LED[a.status]} />
      <span class="dsi-card__body">
        <span class="answer-q">{a.question}</span>
        <span class="dsi-card__answer">{a.answer}</span>
        <span class={a.status === 'differs' ? 'dsi-card__detail dsi-card__detail--differs' : 'dsi-card__detail'}>{a.sub}</span>
      </span>
      <Chevron />
    </button>
  );
}

function BodyTable({ body }: { body: Body }) {
  const mask = useMask();
  return (
    <section class="block" aria-label={body.title}>
      <div class="block-head">
        <h2>{body.title}</h2>
        <span class="block-aside">{body.aside}</span>
      </div>
      <table class="dsi-table kv dash-table">
        <tbody>
          {body.rows.map((row) => (
            <tr key={row.label} {...(row.check ? reportAttrs({ kind: 'tile', id: `home.${body.title}.${row.label}`, label: `${body.title}: ${row.label}`, status: row.check.status, detail: `${row.value}. ${row.check.text}` }) : {})}>
              <th scope="row">{row.label}</th>
              <td>
                <span class="stack">
                  <span class="dsi-mono dash-value">{row.secret ? mask.id(row.value) : mask.text(row.value)}</span>
                  {row.check && (
                    <span class={`inline-check inline-check--${row.check.status}`}>
                      <StatusIcon status={row.check.status} size={11} />
                      <span>{mask.text(row.check.text)}</span>
                    </span>
                  )}
                  {row.note && <span class="muted dash-note">{row.note}</span>}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export interface QaSummary {
  done: number;
  total: number;
}

export function DashboardPage(props: {
  d: DashboardReport;
  site: string | null;
  now: number;
  masked: boolean;
  onMask: (on: boolean) => void;
  onNavigate: (page: PageId) => void;
  qa: QaSummary | null;
  /** The fix list for everything in the log, for Share. */
  share: (() => FixList) | null;
  /** Shown above the foot: the site's earlier visits, while following the tab. */
  children?: ComponentChildren;
  /** New visitor, on its own (from 0.7.8): in the header, while following the tab. */
  visitor?: ComponentChildren;
  /** My accounts' new-site line (0.7.26), right under the header, while following the tab. */
  account?: ComponentChildren;
}) {
  const { d, now } = props;
  const mask = useMask();
  const file = useFile();
  const path = d.url ? pathOf(d.url) : null;
  return (
    <>
      <header class="dash-head">
        <div class="dash-site">
          <span class="dash-initial" aria-hidden="true">
            {(props.site ?? '?').charAt(0).toUpperCase()}
          </span>
          <div class="site">
            <h1>{props.site ?? 'This tab'}</h1>
            {path && <span title={path}>{mask.text(path)}</span>}
          </div>
          {file ? (
            <span class="file-pill" title={file.name}>
              <FileIcon size={12} />
              {file.visit ? 'Visit' : file.summary.kind === 'har' ? 'HAR' : 'Log'}
            </span>
          ) : (
            <span class="dsi-live">Live</span>
          )}
          <MaskButton on={props.masked} onToggle={props.onMask} />
        </div>
        {props.visitor && <div class="dash-visitor">{props.visitor}</div>}
        <div class="facts">
          {d.sectionId ? (
            <a class="dsi-fact fact-link fact-id" href={adminUrl(d.sectionId)} target="_blank" rel="noreferrer" aria-label={`Open section ${d.sectionId} in DY's admin`}>
              section <b>{d.sectionId}</b>
              <ExternalIcon />
            </a>
          ) : (
            <span class="dsi-fact fact-link fact-id fact-pending" title="Section not seen yet">
              section <b>–</b>
              <ExternalIcon />
            </span>
          )}
          {/* Always shown, with a dash until known, so the facts hold their place as they arrive. */}
          <span class="dsi-fact">
            data centre <b>{d.region ?? '–'}</b>
          </span>
          <span class="dsi-fact fact-loaded">
            loaded <b>{d.loadedAt === null ? '–' : file ? stampOf(d.loadedAt) : ago(now - d.loadedAt)}</b>
          </span>
          <span class="dsi-fact">
            setup <b>{d.setup}</b>
          </span>
        </div>
        <div class="dash-pair">
          <div class="tile">
            <span class="dsi-label">DY was told</span>
            <span class="tile-value dsi-mono">{d.type ?? 'No context yet'}</span>
          </div>
          <div class="tile">
            <span class="dsi-label">Context set</span>
            {d.context ? (
              <>
                <span class="tile-value dsi-mono tile-line">
                  {d.context.at !== null ? formatMs(d.context.at) : d.context.inHtml ? 'in the HTML' : 'by DY'}
                  {d.context.status !== 'unknown' && <StatusIcon status={d.context.status} size={14} />}
                </span>
                <span class="tile-sub">{d.context.text}</span>
              </>
            ) : (
              <span class="tile-value dsi-mono muted">Not yet</span>
            )}
          </div>
        </div>
        <div class="dash-counts">
          <div class="tile">
            <span class="count-value dsi-mono">{d.counts.events}</span>
            <span class="tile-sub">{d.counts.events === 1 ? 'event' : 'events'}</span>
          </div>
          <div class="tile">
            <span class="count-value dsi-mono">{d.counts.api}</span>
            <span class="tile-sub">API {d.counts.api === 1 ? 'call' : 'calls'}</span>
          </div>
          <div class="tile">
            <span class="count-value dsi-mono">{d.counts.errors}</span>
            {/* A HAR has no console: its count is of failed requests only. */}
            <span class="tile-sub">{file?.summary.kind === 'har' ? `failed ${d.counts.errors === 1 ? 'request' : 'requests'}` : `DY ${d.counts.errors === 1 ? 'error' : 'errors'}`}</span>
          </div>
        </div>
      </header>
      {props.account}

      {props.qa && (
        <button type="button" class="qa-strip" onClick={() => props.onNavigate('qa')}>
          <span class="dsi-label">Go-live QA</span>
          <span class="qa-strip-text">
            {props.qa.done} of {props.qa.total} steps seen pass
          </span>
          <span class="qa-bar" aria-hidden="true">
            <i style={{ width: `${props.qa.total ? Math.round((props.qa.done / props.qa.total) * 100) : 0}%` }} />
          </span>
          <Chevron />
        </button>
      )}

      <section class="block answers" aria-label="At a glance">
        <div class="block-head block-head--share">
          <h2>At a glance</h2>
          {/* Beside the answers rather than in the header, where the site's name needs the room. */}
          {props.share && d.sectionId && <ShareMenu list={props.share} />}
        </div>
        {d.answers.map((a) => (
          <AnswerCard key={a.id} a={a} onOpen={() => props.onNavigate(a.page)} />
        ))}
      </section>

      {d.purchase && <BodyTable body={d.purchase} />}
      {d.body && <BodyTable body={d.body} />}

      {d.identity && (
        <button type="button" class="dsi-card answer" onClick={() => props.onNavigate('identity')}>
          <Led kind={LED[d.identity.status]} />
          <span class="dsi-card__body">
            <span class="answer-q">Identity</span>
            <span class="dsi-card__answer">{d.identity.title}</span>
            {d.identity.value && <span class="dsi-mono dash-id">{mask.id(d.identity.value)}</span>}
            <span class={d.identity.status === 'differs' ? 'dsi-card__detail dsi-card__detail--differs' : 'dsi-card__detail'}>{d.identity.sub}</span>
          </span>
          <Chevron />
        </button>
      )}

      {file?.summary.kind === 'har' && (
        <section class="block" aria-label="Not in a HAR">
          <div class="block-head">
            <h2>Not in a HAR</h2>
            <span class="block-aside">shown as not known</span>
          </div>
          <div class="card har-gaps">
            <p>A HAR holds the network requests only. These checks need what ran inside the page:</p>
            <ul>
              <li>Console errors from DY’s scripts</li>
              <li>DY.userActiveConsent and when it was set</li>
              <li>The context the page set, where DY received another</li>
              <li>Which click led to each event</li>
              <li>DY’s local storage{file.summary.noCookies ? ', and cookies: this file was saved without them' : ''}</li>
            </ul>
          </div>
        </section>
      )}

      {props.children}

      <p class="note dash-foot">{file?.visit ? 'Kept in this browser. Nothing leaves it.' : file ? 'Read from the file in this browser. Nothing leaves it.' : 'Watching only. Nothing leaves this browser.'}</p>
    </>
  );
}
