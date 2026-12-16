// Home, where the panel opens (rebuilt in 0.7.25): the implementation in four large answers (DY
// scripts, type, Active Consent, the visitor's consent), one line on whether DY is tracking the
// visitor, the section with its admin links, then this page a line each, the visit by page type and
// where Go-live QA stands. Large values and few words: the detail is one tap away, on the page each
// answer opens. A Purchase still leads the values whenever one fires. Read from
// src/checks/dashboard.ts.

import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { mediumOf, type Counts } from '../checks/accounts.ts';
import type { TypeTile } from '../checks/context-summary.ts';
import { differingIn, type Body, type DashboardReport, type ImplTile, type PageLine, type Verdict } from '../checks/dashboard.ts';
import type { CheckStatus } from '../checks/types.ts';
import { adminUrl, apiLogsUrl, regionOfSection } from '../shared/dy.ts';
import { stampOf } from '../checks/notes.ts';
import type { FixList } from '../checks/fixes.ts';
import { CopyButton, ExternalIcon, FileIcon, Led, PageHeader, RailIcon, reportAttrs, StatusIcon, useFile, useMask, type LedKind, type PageId } from './parts.tsx';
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
    <svg class="dsi-card__chevron" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/** One of the four large answers. A fact (no status) carries no mark. */
function Tile({ t, onOpen }: { t: ImplTile; onOpen: () => void }) {
  const differs = t.status === 'differs';
  return (
    <button
      type="button"
      class={`home-tile${differs ? ' home-tile--differs' : ''}`}
      data-tile={t.id}
      onClick={onOpen}
      {...reportAttrs({ kind: 'tile', id: `home.${t.id}`, label: t.label, status: t.status, detail: [t.value, t.note, t.raw ? `${t.raw.key} ${t.raw.value}` : null].filter(Boolean).join('. ') })}
    >
      <span class="home-label">{t.label}</span>
      <span class="home-value">
        {t.status && <Led kind={LED[t.status]} />}
        <span>{t.value}</span>
      </span>
      {/* One line under the value, always there, so the four tiles keep one height as answers arrive. */}
      <span class="home-under">
        {t.raw ? (
          <span class="home-raw dsi-mono">
            {t.raw.key}
            <b>{t.raw.value}</b>
          </span>
        ) : (
          <span class={differs ? 'home-note home-note--differs' : 'home-note'}>{t.note ?? '\u00a0'}</span>
        )}
      </span>
      {/* DY's own value keeps its line: what differs goes under it. */}
      {t.raw && t.note && differs && <span class="home-note home-note--differs">{t.note}</span>}
    </button>
  );
}

function VerdictLine({ v, onOpen }: { v: Verdict | null; onOpen: (p: PageId) => void }) {
  if (!v) {
    return (
      <div class="home-verdict home-verdict--pending">
        <Led kind="none" />
        <span class="home-verdict-text">Tracking not known yet</span>
      </div>
    );
  }
  return (
    <button type="button" class="home-verdict" onClick={() => onOpen(v.page)} {...reportAttrs({ kind: 'tile', id: 'home.verdict', label: 'Is DY tracking this visitor?', status: v.status, detail: [v.text, v.sub].filter(Boolean).join('. ') })}>
      <Led kind={LED[v.status]} />
      <span class="home-verdict-body">
        <span class="home-verdict-text">{v.text}</span>
        {v.sub && <span class={v.status === 'differs' ? 'home-note home-note--differs' : 'home-note'}>{v.sub}</span>}
      </span>
    </button>
  );
}

function Line({ l, onOpen }: { l: PageLine; onOpen: () => void }) {
  const mask = useMask();
  return (
    <button type="button" class={`home-line home-line--${l.status}`} data-line={l.id} onClick={onOpen} {...reportAttrs({ kind: 'tile', id: `home.${l.id}`, label: l.topic, status: l.status, detail: [l.value, l.note].filter(Boolean).join('. ') })}>
      <span class="home-label home-line-topic">{l.topic}</span>
      <Led kind={LED[l.status]} />
      <span class="home-line-body">
        <span class="home-line-value">{mask.text(l.value)}</span>
        {l.note && <span class={l.status === 'differs' ? 'home-note home-note--differs' : 'home-note'}>{mask.text(l.note)}</span>}
      </span>
      <Chevron />
    </button>
  );
}

/** A page type's latest settled page this visit, as on the Context page, in a word. */
function TypeBox({ t, onOpen }: { t: TypeTile; onOpen: () => void }) {
  const page = t.latest;
  const status: LedKind | null = page ? LED[page.status] : t.checking ? 'checking' : null;
  const sub = page
    ? t.differed && page.status !== 'differs' ? `${t.differed} of ${t.count} differed` : page.status === 'differs' ? (t.count > 1 ? `${t.differed} of ${t.count} differ` : 'Differs') : `${t.count} ${t.count === 1 ? 'page' : 'pages'}`
    : t.checking ? 'Checking' : 'Not seen';
  return (
    <button type="button" class={`home-type${page ? '' : ' home-type--empty'}${page?.status === 'differs' ? ' home-type--differs' : ''}`} onClick={onOpen}>
      {status ? <Led kind={status} /> : <span class="home-type-dash" aria-hidden="true">–</span>}
      <span class="home-type-name dsi-mono">{t.type}</span>
      <span class="home-type-sub">{sub}</span>
    </button>
  );
}

/** Open fixes by priority, as My accounts counts them: no priority counts as Medium. */
function Pills({ c }: { c: Counts }) {
  const m = mediumOf(c);
  if (!c.high && !m && !c.low) return <span class="acct-none">No open fixes</span>;
  return (
    <span class="acct-pills home-pills">
      {c.high > 0 && (
        <span class="acct-pill acct-pill--high">
          High <b>{c.high}</b>
        </span>
      )}
      {m > 0 && (
        <span class="acct-pill acct-pill--medium" title={c.unset ? `${c.unset} with no priority yet count as Medium` : undefined}>
          Medium <b>{m}</b>
        </span>
      )}
      {c.low > 0 && (
        <span class="acct-pill acct-pill--low">
          Low <b>{c.low}</b>
        </span>
      )}
    </span>
  );
}

/** A page's values. Alone in its fold, the fold's own line is its heading. */
function BodyTable({ body, head }: { body: Body; head: boolean }) {
  const mask = useMask();
  return (
    <section class="block" aria-label={body.title}>
      {head && (
        <div class="block-head">
          <h2>{body.title}</h2>
          <span class="block-aside">{body.aside}</span>
        </div>
      )}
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

/** Where Go-live QA stands on this site: the newest saved run, with its open fixes. */
export interface QaCard {
  latest: { id: string; when: string; counts: Counts } | null;
  onOpenFixes: (runId: string) => void;
  onStart: () => void;
}

/** The account this site belongs to, under the site's name. */
export interface AccountLine {
  name: string;
  sites: number;
  onOpen: () => void;
}

/** A section ID typed by hand, for a site whose pages never name one (Pure API). */
export interface SectionEntry {
  typed: string | null;
  /** Saves it; false when it isn't a section ID. */
  onSave: (raw: string) => boolean;
}

function SectionForm({ entry, onDone }: { entry: SectionEntry; onDone: () => void }) {
  const [value, setValue] = useState(entry.typed ?? '');
  const [bad, setBad] = useState(false);
  return (
    <form
      class="home-section-form"
      onSubmit={(ev) => {
        ev.preventDefault();
        if (entry.onSave(value)) onDone();
        else setBad(true);
      }}
    >
      <label class="home-label" for="home-section-id">
        Section ID
      </label>
      <input id="home-section-id" class="home-input dsi-mono" inputMode="numeric" autoComplete="off" placeholder="9876543" value={value} aria-invalid={bad} onInput={(ev) => { setValue((ev.currentTarget as HTMLInputElement).value); setBad(false); }} />
      <button type="submit" class="btn btn--small">
        Save
      </button>
      <button type="button" class="btn btn--small" onClick={onDone}>
        Cancel
      </button>
      {bad && <span class="home-note home-note--differs home-form-note">A section ID is digits only, such as 9876543.</span>}
    </form>
  );
}

export function DashboardPage(props: {
  d: DashboardReport;
  site: string | null;
  now: number;
  masked: boolean;
  onMask: (on: boolean) => void;
  onNavigate: (page: PageId) => void;
  /** A Go-live QA run going on in this tab: its progress. */
  qa: QaSummary | null;
  /** The fix list for everything in the log, for Share. */
  share: (() => FixList) | null;
  /** The visit by page type, from the Context page's summary. */
  types?: TypeTile[];
  /** Go-live QA's saved runs on this site, while following the tab. */
  qaCard?: QaCard;
  /** The account this site is in, under its name. */
  inAccount?: AccountLine | null;
  /** Under the header: My accounts' one-line prompt for a new site (0.7.26). */
  account?: ComponentChildren;
  section?: SectionEntry;
  /** Shown above the foot: the site's earlier visits, while following the tab. */
  children?: ComponentChildren;
  /** New visitor, on its own (from 0.7.8): in the header, while following the tab. */
  visitor?: ComponentChildren;
  /** While the site's account is still being read (at most 300 ms): the frame only, so the lines
   * under it arrive together instead of pushing the page down one by one (0.7.40). */
  holding?: boolean;
}) {
  const { d } = props;
  const mask = useMask();
  const file = useFile();
  const path = d.url ? pathOf(d.url) : null;
  return (
    <>
      <PageHeader
        title="Home"
        where={
          <>
            {props.site ?? 'This tab'}
            {path && <span title={path}> · {mask.text(path)}</span>}
          </>
        }
        aside={
          file ? (
            <span class="file-pill" title={file.name}>
              <FileIcon size={12} />
              {file.visit ? 'Visit' : file.summary.kind === 'har' ? 'HAR' : 'Log'}
            </span>
          ) : (
            <span class="dsi-live">Live</span>
          )
        }
        action={props.visitor && <span class="dash-visitor">{props.visitor}</span>}
      >
        DY on this site at a glance. Tap any row to open its page.
      </PageHeader>
      {props.holding ? <div class="home-holding" aria-busy="true" /> : <HomeBody {...props} />}
    </>
  );
}

function HomeBody(props: Parameters<typeof DashboardPage>[0]) {
  const { d, now } = props;
  const file = useFile();
  const [adding, setAdding] = useState(false);
  // The section in DY's script, else the one typed for a site whose pages never name it.
  const typed = !d.sectionId ? props.section?.typed ?? null : null;
  const sectionId = d.sectionId ?? typed;
  const region = d.region ?? (sectionId ? regionOfSection(sectionId) : null);
  const pureApi = d.tiles.find((t) => t.id === 'type')?.value === 'Pure API';
  const canAdd = !d.sectionId && pureApi && !!props.section;
  const differing = differingIn([d.purchase, d.body]);
  const both = !!d.purchase && !!d.body;
  const one = d.purchase ?? d.body;
  const values = [d.purchase, d.body].flatMap((b) => b?.rows ?? []).length;
  const loaded = d.loadedAt === null ? null : file ? stampOf(d.loadedAt) : ago(now - d.loadedAt);
  return (
    <>
      {props.inAccount && (
        <div class="home-under-site">
          <button type="button" class="home-account" onClick={props.inAccount.onOpen} title="Open this account in My accounts">
            <RailIcon id="accounts" />
            <span>
              {props.inAccount.name}
              {props.inAccount.sites > 1 ? ` · ${props.inAccount.sites} sites` : ''}
            </span>
            <Chevron />
          </button>
        </div>
      )}
      {props.account}

      <section class="block home-impl" aria-label="Implementation">
        <div class="block-head block-head--share">
          <h2>Implementation</h2>
          {sectionId ? (
            <a class="btn btn--small home-admin" href={adminUrl(sectionId)} target="_blank" rel="noreferrer" aria-label={`Open section ${sectionId} in DY's admin`}>
              Open DY admin
              <ExternalIcon />
            </a>
          ) : canAdd ? (
            <button type="button" class="btn btn--small" onClick={() => setAdding(true)}>
              Add section ID
            </button>
          ) : (
            <span class="btn btn--small home-admin home-admin--pending" aria-disabled="true" title="Section not seen yet">
              Open DY admin
              <ExternalIcon />
            </span>
          )}
        </div>
        <div class="home-tiles">
          {d.tiles.map((t) => (
            <Tile key={t.id} t={t} onOpen={() => props.onNavigate(t.page)} />
          ))}
        </div>
        <VerdictLine v={d.verdict} onOpen={props.onNavigate} />
        {adding && props.section ? (
          <SectionForm entry={props.section} onDone={() => setAdding(false)} />
        ) : (
          <div class="home-section">
            <span class="home-label">Section</span>
            {sectionId ? (
              <>
                <span class="home-section-id dsi-mono">{sectionId}</span>
                <span class="home-section-region">
                  {region ?? ''}
                  {typed ? `${region ? ' · ' : ''}typed in` : ''}
                </span>
                <span class="home-section-links">
                  {typed && props.section && (
                    <button type="button" class="link home-section-edit" onClick={() => setAdding(true)}>
                      Change
                    </button>
                  )}
                  <CopyButton class="btn btn--small home-copy" text={() => sectionId} label="Copy" title="Copy the section ID" />
                  <a class="btn btn--small" href={apiLogsUrl(sectionId)} target="_blank" rel="noreferrer" aria-label={`Open DY's API logs for section ${sectionId}`}>
                    API logs
                    <ExternalIcon />
                  </a>
                </span>
              </>
            ) : (
              <span class="home-section-id home-section-id--none">{canAdd ? 'Not in API calls' : '–'}</span>
            )}
          </div>
        )}
      </section>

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

      <section key={`${d.url}:${d.loadedAt}`} class="block home-page page-swap" aria-label="This page">
        <div class="block-head block-head--share">
          <h2>This page</h2>
          <span class="home-page-aside dsi-mono">
            {d.type ?? 'No context yet'}
            {loaded ? ` · ${loaded}` : ''}
          </span>
          {/* Beside the lines rather than in the header, where the site's name needs the room. */}
          {props.share && d.sectionId && <ShareMenu list={props.share} />}
        </div>
        <div class="home-lines">
          {d.lines.map((l) => (
            <Line key={l.id} l={l} onOpen={() => props.onNavigate(l.page)} />
          ))}
        </div>
      </section>

      {props.types && props.types.length > 0 && (
        <section class="block" aria-label="This visit, by page type">
          <div class="block-head">
            <h2>This visit, by page type</h2>
          </div>
          <div class="home-types">
            {props.types.map((t) => (
              <TypeBox key={t.type ?? 'none'} t={t} onOpen={() => props.onNavigate('context')} />
            ))}
          </div>
        </section>
      )}

      {props.qaCard && !props.qa && (
        <section class="block" aria-label="Go-live QA">
          <div class="block-head">
            <h2>Go-live QA</h2>
          </div>
          <div class="home-qa">
            {props.qaCard.latest ? (
              <>
                <div class="home-qa-top">
                  <span class="home-qa-line">Validated {props.qaCard.latest.when}</span>
                  <Pills c={props.qaCard.latest.counts} />
                </div>
                <div class="home-qa-actions">
                  <button type="button" class="btn btn--small" onClick={() => props.qaCard!.onOpenFixes(props.qaCard!.latest!.id)}>
                    Open fixes
                  </button>
                  <button type="button" class="btn btn--small" onClick={props.qaCard.onStart}>
                    Start a new run
                  </button>
                </div>
              </>
            ) : (
              <>
                <span class="home-qa-line">No run on this site yet</span>
                <div class="home-qa-actions">
                  <button type="button" class="btn btn--primary home-qa-start" onClick={props.qaCard.onStart}>
                    Start Go-live QA
                  </button>
                </div>
              </>
            )}
          </div>
        </section>
      )}

      {values > 0 && (
        <div class="folds home-values">
          {/* Opens by itself when a value differs or a Purchase fires, and stays as the reader leaves it after that. */}
          <details class="fold" open={differing > 0 || !!d.purchase}>
            <summary>
              <svg class="fold-chevron" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M9 6l6 6-6 6" />
              </svg>
              <span class="fold-title">{both ? 'Purchase and values on this page' : one!.title.startsWith('On ') ? `Values ${one!.title.charAt(0).toLowerCase()}${one!.title.slice(1)}` : one!.title}</span>
              <span class={differing ? 'fold-aside home-note--differs' : 'fold-aside'}>{differing ? `${differing} ${differing === 1 ? 'differs' : 'differ'}` : both ? `${values} values` : one!.aside}</span>
            </summary>
            <div class="fold-body">
              {d.purchase && <BodyTable body={d.purchase} head={both} />}
              {d.body && <BodyTable body={d.body} head={both} />}
            </div>
          </details>
        </div>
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
