// The Context page: how the context is set across the site and the latest known status of each
// page type (src/checks/context-summary.ts), then this page, or a page type's latest page when its
// tile is tapped, with the checks from src/checks/context.ts.
//
// Steady while a page loads: the page shown stays the last one until the new page's context is
// seen; checks that can't change show at once, the rest say Checking until the load settles; the
// summary, the dots and the toolbar count change only once it has.

import { useMemo, useState } from 'preact/hooks';
import { contextSummary, type ContextSummary, type TypeTile } from '../checks/context-summary.ts';
import { contextReport, FORMAT_IDS, TIMING_IDS, type CategoryNode, type ContextPage as JudgedPage, type ContextReport, type HistoryRow, type TimelineStep } from '../checks/context.ts';
import type { Ctx } from '../checks/signals.ts';
import type { Check, CheckStatus } from '../checks/types.ts';
import type { LogEntry } from '../shared/log.ts';
import { formatGap, formatMs, formatOffset } from '../shared/text.ts';
import { Atomise, Capsule, CheckRow, Led, PageHeader, Section, StatusIcon, type LedKind } from './parts.tsx';
import { clock } from './view.ts';

const LED: Record<CheckStatus, LedKind> = { ok: 'ok', differs: 'differs', unknown: 'none', na: 'none' };

/** The time of a step: to the millisecond while the page loads, in seconds after. */
function stepTime(at: number): string {
  return Math.abs(at) < 10_000 ? formatMs(at) : formatOffset(at);
}

function whereOf(url: string): string {
  try {
    const u = new URL(url);
    return u.hostname + u.pathname;
  } catch {
    return url;
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

const keyOf = (p: JudgedPage) => `${p.load}:${p.index}`;

export function ContextPage({ log, report, now = Infinity, starting = null }: {
  log: LogEntry[];
  report?: ContextReport;
  /** The browser's clock: a page load settles against it. Opened files leave it out: all settled. */
  now?: number;
  /** A page load that has begun but the watcher hasn't seen start yet. */
  starting?: string | null;
}) {
  const r = useMemo(() => report ?? contextReport(log), [report, log]);
  const settled = now >= r.settleAt;
  const s = useMemo(() => contextSummary(log, settled ? Infinity : -Infinity), [log, settled]);
  // Until the new page's context is seen, keep showing the last page that had one.
  const previous = !settled && !r.ctx ? s.pages.filter((p) => p.ctx && p.load !== r.load).at(-1) ?? null : null;
  const shownReport = useMemo(() => (previous ? contextReport(log, previous.load) : r), [previous?.load, r, log]);
  const shownPage = previous ?? r.pages.at(-1) ?? null;
  const [open, setOpen] = useState<string | null>(null);
  const opened = open ? s.pages.find((p) => keyOf(p) === open) ?? null : null;
  const openedReport = useMemo(() => (opened ? contextReport(log, opened.load) : null), [opened?.load, log]);
  const loading = !settled ? r.url : starting;
  const ctx = shownPage?.ctx ?? shownReport.ctx;

  return (
    <>
      <PageHeader
        title="Context"
        where={shownPage ? whereOf(shownPage.url) : shownReport.url ? whereOf(shownReport.url) : null}
        aside={ctx?.type ? <span class="type-capsule dsi-mono">{ctx.type}</span> : <Capsule kind="none">{settled ? 'No context' : 'No context yet'}</Capsule>}
      >
        The page context DY was told on each page type.
      </PageHeader>

      {loading && (
        <div class="ctx-checking" role="status">
          <Atomise kind="spin" size={26} glow={false} />
          <span>
            Checking <span class="dsi-mono">{pathOf(loading)}</span>. Settles once the page has loaded and DY’s page view is 2 s old.
          </span>
          <span class="ctx-checking-bar" aria-hidden="true">
            <i />
          </span>
        </div>
      )}

      <SiteCard s={s} />

      <Section title="Page types" aside={s.count ? 'latest load of each, tap to open' : undefined}>
        <div class="type-grid">
          {s.tiles.map((t) => (
            <Tile key={t.type} t={t} s={s} open={open} onOpen={setOpen} />
          ))}
        </div>
        {s.more.map((t) => (
          <Tile key={t.type ?? 'none'} t={t} s={s} open={open} onOpen={setOpen} slim />
        ))}
      </Section>

      {opened && openedReport ? (
        <OpenedPage page={opened} report={openedReport} onBack={() => setOpen(null)} />
      ) : (
        <ThisPage page={shownPage} report={shownReport} settled={settled || !!previous} />
      )}

      {!opened && (ctx?.type === 'CATEGORY' || ctx?.type === 'PRODUCT') && <CategoryMap r={shownReport} ctx={ctx} />}

      <div class="folds">
        <details class="fold">
          <summary>
            <Chevron />
            <span class="fold-title">For reference, from the page</span>
            <span class="fold-aside">breadcrumb, lang</span>
          </summary>
          <div class="fold-body">
            <table class="dsi-table kv">
              <tbody>
                <tr>
                  <th scope="row">Breadcrumb</th>
                  <td>{shownReport.reference.breadcrumb ? shownReport.reference.breadcrumb.join(' › ') : <span class="muted">Not found on this page</span>}</td>
                </tr>
                <tr>
                  <th scope="row">html lang</th>
                  <td class="dsi-mono">{shownReport.reference.lang ?? <span class="muted">Not set</span>}</td>
                </tr>
                {shownReport.reference.lng && (
                  <tr>
                    <th scope="row">lng sent</th>
                    <td class="dsi-mono">{shownReport.reference.lng}</td>
                  </tr>
                )}
              </tbody>
            </table>
            <p class="note">Read from the page only to compare by eye. The checks compare DY with DY.</p>
          </div>
        </details>
        {r.history.length > 0 && (
          <details class="fold">
            <summary>
              <Chevron />
              <span class="fold-title">Every context change in this tab</span>
              <span class="fold-aside">{r.history.length === 1 ? '1 change' : `${r.history.length} changes`}</span>
            </summary>
            <div class="fold-body">
              <ol class="history">
                {r.history.map((h, i) => (
                  <History key={`${h.t}:${i}`} h={h} />
                ))}
              </ol>
            </div>
          </details>
        )}
      </div>
    </>
  );
}

function Chevron() {
  return (
    <svg class="fold-chevron" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/** How the context is set across the site: the headline, what differs, and four facts. */
function SiteCard({ s }: { s: ContextSummary }) {
  return (
    <section class="card site-card" aria-label="Context on this site">
      <div class="site-head">
        <Led kind={s.status === 'none' ? 'none' : LED[s.status]} />
        <span class="dsi-label">Context on this site</span>
        {s.count > 0 && <span class="site-count dsi-mono">{`${s.count} ${s.noun}`}</span>}
      </div>
      <h2 class="site-title">{s.headline}</h2>
      {s.issues.length > 0 && (
        <ul class="site-issues">
          {s.issues.map((i, n) => (
            <li key={n} class={`site-issue site-issue--${i.status}`}>
              <StatusIcon status={i.status} size={11} />
              <span>
                {i.type && <span class="dsi-mono">{i.type}: </span>}
                {i.text}
              </span>
            </li>
          ))}
        </ul>
      )}
      {s.facts.length > 0 && (
        <dl class="site-facts">
          {s.facts.map((f) => (
            <div key={f.label} class="site-fact">
              <dt>{f.label}</dt>
              <dd>
                <i class={`fact-dot fact-dot--${f.status}`} aria-label={f.status === 'ok' ? 'As expected' : f.status === 'differs' ? 'Differs' : f.status === 'na' ? 'Note' : 'Not known'} />
                <span>{f.text}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {s.status === 'none' && <p class="note">The summary fills in as each page settles, so it never changes while a page loads.</p>}
    </section>
  );
}

/** A page type's latest settled page: tap to open it below. */
function Tile({ t, s, open, onOpen, slim }: { t: TypeTile; s: ContextSummary; open: string | null; onOpen: (k: string | null) => void; slim?: boolean }) {
  const p = t.latest;
  const isOpen = !!p && open === keyOf(p);
  const isThis = !!p && !!s.current && s.settled && keyOf(p) === keyOf(s.current);
  const name = t.type ?? 'No context';
  let led: LedKind = 'none';
  let line = 'Not seen yet';
  let meta = '';
  if (p) {
    led = LED[p.status];
    line = p.line;
    meta = isThis ? `This page · ${clock(p.t)}` : `${clock(p.t)} · ${pathOf(p.url)}`;
  } else if (t.checking) {
    led = 'checking';
    line = `First ${name} page, checking…`;
    meta = `This page · ${clock(t.checking.t)}`;
  }
  const count = p ? `×${t.count}` : '';
  // The latest passes, but earlier pages of this type didn't: say so under its line.
  const earlier = p && t.differed && p.status !== 'differs' ? `Earlier, ${t.differed} of ${t.count} differed` : '';
  const cls = ['type-tile', slim ? 'type-tile--slim' : '', p ? `type-tile--${p.status}` : t.checking ? 'type-tile--checking' : 'type-tile--empty', isOpen ? 'is-open' : ''].filter(Boolean).join(' ');
  return (
    <button type="button" class={cls} disabled={!p} aria-pressed={isOpen} onClick={() => p && onOpen(isOpen ? null : keyOf(p))}>
      <span class="tile-head">
        <Led kind={led} />
        <span class="tile-type dsi-mono">{name}</span>
        {slim && <span class="tile-line">{line}</span>}
        {count && <span class="tile-count dsi-mono">{count}</span>}
      </span>
      {!slim && <span class="tile-line">{line}</span>}
      {!slim && earlier && <span class="tile-earlier">{earlier}</span>}
      {!slim && meta && <span class={isThis || (!p && t.checking) ? 'tile-meta dsi-mono tile-meta--this' : 'tile-meta dsi-mono'}>{meta}</span>}
    </button>
  );
}

/** The page shown: its checks in one card, then its context as code. */
function ThisPage({ page, report, settled }: { page: JudgedPage | null; report: ContextReport; settled: boolean }) {
  if (!page || (!page.ctx && !page.checks.length)) {
    return (
      <Section title="This page">
        <p class="card muted">{report.url ? 'No context and no DY page view on this page yet.' : 'Waiting for the page to load…'}</p>
      </Section>
    );
  }
  return (
    <Section
      title="This page"
      aside={settled ? <span class="dsi-mono">{`${clock(page.t)} · settled`}</span> : <Capsule kind="checking">Checking</Capsule>}
    >
      <PageChecks page={page} report={report} checking={!settled} />
      {page.ctx && <Code ctx={page.ctx} checks={page.checks} by={page.by} watched={report.watched} />}
    </Section>
  );
}

/** A page type's latest page, opened from its tile. */
function OpenedPage({ page, report, onBack }: { page: JudgedPage; report: ContextReport; onBack: () => void }) {
  return (
    <section class="block opened" aria-label={`${page.ctx?.type ?? 'No context'} page`}>
      <div class="block-head">
        <h2>
          {page.ctx?.type ?? 'No context'} page <span class="opened-when dsi-mono">{`${clock(page.t)} · ${pathOf(page.url)}`}</span>
        </h2>
        <button type="button" class="link back" onClick={onBack}>
          Back to this page
        </button>
      </div>
      <PageChecks page={page} report={report} checking={false} />
      {page.ctx && <Code ctx={page.ctx} checks={page.checks} by={page.by} watched={report.watched} />}
    </section>
  );
}

/** The checks a page can't lose once its context is known: they show while it still loads. */
function fixed(c: Check): boolean {
  return FORMAT_IDS.has(c.id) || (c.id === 'context.before' && c.status !== 'unknown');
}

/**
 * One card: timing as one line when all is as expected (with the run order behind Timeline),
 * format as one line, then each signal. Differs opens with its fix.
 */
function PageChecks({ page, report, checking }: { page: JudgedPage; report: ContextReport; checking: boolean }) {
  const [timeline, setTimeline] = useState(false);
  const wait = (c: Check) => checking && !fixed(c);
  const timing = page.checks.filter((c) => TIMING_IDS.has(c.id));
  const format = page.checks.filter((c) => FORMAT_IDS.has(c.id));
  const signals = page.checks.filter((c) => !TIMING_IDS.has(c.id) && !FORMAT_IDS.has(c.id));
  // A check that can't run before DY's page view: keep its row, so nothing jumps when it arrives.
  const waiting = checking && page.ctx && page.index === 0 && !signals.some((c) => c.id === 'context.received')
    ? [{ id: 'context.received', label: 'DY received the context the page set' }]
    : [];
  const timingOk = timing.length > 0 && timing.every((c) => c.status === 'ok' && !wait(c));
  const formatOk = format.length > 0 && format.every((c) => c.status === 'ok' || c.status === 'na');
  const toggle = report.timeline.length > 0 && (
    <button type="button" class={timeline ? 'btn btn--chip is-on' : 'btn btn--chip'} aria-expanded={timeline} onClick={() => setTimeline(!timeline)}>
      Timeline
      <svg aria-hidden="true" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
        <path d={timeline ? 'M6 15l6-6 6 6' : 'M9 6l6 6-6 6'} />
      </svg>
    </button>
  );
  return (
    <div class="card page-checks">
      <ul class="checks checks--bare">
        {timingOk ? (
          <li class="check check--ok check--line">
            <StatusIcon status="ok" />
            <span class="check-label">{timingLine(page, timing)}</span>
            {toggle}
          </li>
        ) : (
          <>
            {timing.map((c) => (wait(c) ? <Checking key={c.id} label={c.label} /> : <CheckRow key={c.id} c={c} />))}
            {toggle && <li class="check check--tools">{toggle}</li>}
          </>
        )}
        {timeline && (
          <li class="check check--timeline">
            <ol class="steps">
              {report.timeline.map((s, i) => (
                <Step key={i} s={s} />
              ))}
            </ol>
          </li>
        )}
        {formatOk ? (
          <li class="check check--ok check--line">
            <StatusIcon status="ok" />
            <span class="check-label">
              Format: {fieldList(format)} as DY expects
            </span>
          </li>
        ) : (
          format.map((c) => <CheckRow key={c.id} c={c} />)
        )}
        {signals.map((c) => (wait(c) ? <Checking key={c.id} label={c.label} /> : <CheckRow key={c.id} c={c} />))}
        {waiting.map((c) => (
          <Checking key={c.id} label={c.label} />
        ))}
      </ul>
    </div>
  );
}

function Checking({ label }: { label: string }) {
  return (
    <li class="check check--checking">
      <span class="spin" aria-hidden="true" />
      <span class="check-label">{label}</span>
      <span class="visually-hidden">: checking</span>
    </li>
  );
}

/** "type, data and lng", in code style. */
function fieldList(format: Check[]) {
  const names = format.map((c) => c.id.replace('context.', ''));
  return names.map((n, i) => (
    <span key={n}>
      {i > 0 && (i === names.length - 1 ? ' and ' : ', ')}
      <code>{n}</code>
    </span>
  ));
}

/** "Set 215 ms before api_dynamic.js, once. One page view." */
function timingLine(page: JudgedPage, timing: Check[]): string {
  if (page.index > 0 || page.ahead === null || !page.file) return timing.map((c) => c.detail).join(' ');
  const sets = page.sets <= 1 ? 'once' : `${page.sets} ways, and DY read the last`;
  const views = page.views === 1 ? 'One page view.' : page.views > 1 ? `${page.views} page views.` : 'No page view yet.';
  const later = page.changes ? ` It changed ${page.changes === 1 ? 'once' : `${page.changes} times`} after the page loaded.` : '';
  return `Set ${formatGap(page.ahead)} before ${page.file}, ${sets}. ${views}${later}`;
}

function Step({ s }: { s: TimelineStep }) {
  return (
    <li class={`step step--${s.kind}`}>
      <span class="step-time dsi-mono">{stepTime(s.at)}</span>
      <span class="step-dot" aria-hidden="true" />
      <span class="step-text">{s.text}</span>
    </li>
  );
}

/** The context as code, type first, as the page set it, with a value that differs underlined. */
function Code({ ctx, checks, by, watched }: { ctx: Ctx; checks: Check[]; by: string | null; watched: boolean }) {
  const bad = new Set(checks.filter((c) => c.status === 'differs' && FORMAT_IDS.has(c.id) && !c.detail.startsWith('On the ')).map((c) => c.id.replace('context.', '')));
  const order = ['type', 'data', 'lng'];
  const keys = [...order.filter((k) => k in ctx.raw), ...Object.keys(ctx.raw).filter((k) => !order.includes(k))];
  const value = (k: string) => {
    const v = ctx.raw[k];
    if (!bad.has(k)) return JSON.stringify(v);
    // In an array, only the items that aren't strings.
    if (k === 'data' && Array.isArray(v) && v.some((x) => typeof x !== 'string')) {
      return (
        <>
          [
          {v.map((x, i) => (
            <span key={i}>
              {i > 0 && ', '}
              {typeof x === 'string' ? JSON.stringify(x) : <span class="code-bad">{JSON.stringify(x)}</span>}
            </span>
          ))}
          ]
        </>
      );
    }
    return <span class="code-bad">{JSON.stringify(v) ?? 'undefined'}</span>;
  };
  return (
    <>
      <p class="code-caption">{watched ? `As set on the page${by ? `, ${by}` : ''}` : 'As DY received it'}</p>
      <pre class="dsi-code ctx-code">
        {'DY.recommendationContext = {\n'}
        {keys.map((k, i) => (
          <span key={k}>
            {`  ${k}: `}
            {value(k)}
            {i < keys.length - 1 ? ',\n' : '\n'}
          </span>
        ))}
        {'}'}
      </pre>
    </>
  );
}

function CategoryMap({ r, ctx }: { r: ContextReport; ctx: Ctx }) {
  return (
    <Section title="Category map" aside={r.categories ? `${r.categories} category ${r.categories === 1 ? 'path' : 'paths'}` : undefined}>
      {r.reachedFrom && (
        <p class="note reached">
          This SKU was opened from <b>{r.reachedFrom.join(' › ')}</b> in this visit.
        </p>
      )}
      {r.map.length ? (
        <div class="card tree-card">
          <ol class="tree">
            {r.map.map((n) => (
              <TreeNode key={n.name} n={n} depth={0} tag={ctx.type === 'CATEGORY' ? 'this page' : 'this SKU'} />
            ))}
          </ol>
          <p class="note">Built from the category pages DY was told about as you browse, with each product page opened from them. Names must match the feed, capitals included.</p>
        </div>
      ) : (
        <p class="card muted">Open a category page and the map starts here.</p>
      )}
    </Section>
  );
}

function TreeNode({ n, depth, tag }: { n: CategoryNode; depth: number; tag: string }) {
  return (
    <li>
      <div class={n.current ? 'node node--current' : 'node'} style={{ paddingLeft: `${12 + depth * 14}px` }}>
        <span class="node-name dsi-mono">
          {depth > 0 && (
            <span class="node-glyph" aria-hidden="true">
              └
            </span>
          )}
          {n.name}
          {n.current && <span class="node-tag dsi-mono">{tag}</span>}
        </span>
        {n.skus.length > 0 && (
          <span class="node-count dsi-mono" title={n.skus.join(', ')}>
            {n.skus.length <= 2 ? n.skus.join(', ') : `${n.skus.length} SKUs`}
          </span>
        )}
      </div>
      {n.children.length > 0 && (
        <ol class="tree">
          {n.children.map((c) => (
            <TreeNode key={c.name} n={c} depth={depth + 1} tag={tag} />
          ))}
        </ol>
      )}
    </li>
  );
}

function History({ h }: { h: HistoryRow }) {
  const data = Array.isArray(h.ctx.data) ? (h.ctx.data as unknown[]).map(String).join(h.ctx.type === 'CATEGORY' ? ' › ' : ', ') : '';
  return (
    <li class="history-row">
      <time class="dsi-mono">{clock(h.t)}</time>
      <span class="history-main">
        <span class="history-ctx dsi-mono">
          {h.ctx.type ?? '?'} {data && <span class="muted-2">{data}</span>}
        </span>
        <span class={`history-note history-note--${h.status}`}>
          {h.status === 'differs' && <StatusIcon status="differs" size={11} />}
          <span>
            {h.note} <span class="muted dsi-mono">{h.path}</span>
          </span>
        </span>
      </span>
    </li>
  );
}
