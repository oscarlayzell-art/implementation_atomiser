// The Context page: what DY was told about this page, when the page set it, whether it is in
// DY's format, and how it fits the rest of the visit, from src/checks/context.ts.

import { useMemo } from 'preact/hooks';
import { contextReport, type CategoryNode, type ContextReport, type HistoryRow, type TimelineStep } from '../checks/context.ts';
import type { Ctx } from '../checks/signals.ts';
import type { LogEntry } from '../shared/log.ts';
import { formatMs, formatOffset } from '../shared/text.ts';
import { Capsule, CheckRow, PageHeader, Section, StatusIcon } from './parts.tsx';
import { clock } from './view.ts';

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

export function ContextPage({ log, report }: { log: LogEntry[]; report?: ContextReport }) {
  const r = useMemo(() => report ?? contextReport(log), [report, log]);
  const ctx = r.ctx;
  const timingOk = r.timing.length > 0 && r.timing.every((c) => c.status === 'ok');
  return (
    <>
      <PageHeader
        title="Context"
        where={r.url ? whereOf(r.url) : null}
        aside={ctx?.type ? <span class="type-capsule dsi-mono">{ctx.type}</span> : <Capsule kind="none">No context yet</Capsule>}
      >
        What DY was told about this page, when it was set, and how it fits the rest of the visit.
      </PageHeader>

      {!ctx && !r.timeline.length && <p class="card muted">No context and no DY page view on this page yet.</p>}

      {r.timeline.length > 0 && (
        <Section title="During this load" aside="from page start">
          <div class="card ctx-timeline">
            <ol class="steps">
              {r.timeline.map((s, i) => (
                <Step key={i} s={s} />
              ))}
            </ol>
            {r.timing.length > 0 && (
              <>
                <div class="rule" aria-hidden="true" />
                {timingOk ? (
                  <p class="inline-check inline-check--ok">
                    <StatusIcon status="ok" />
                    <span>{timingSummary(r.timing.map((c) => c.detail))}</span>
                  </p>
                ) : (
                  <ul class="checks checks--bare">
                    {r.timing.map((c) => (
                      <CheckRow key={c.id} c={c} />
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        </Section>
      )}

      {r.format.length > 0 && (
        <Section title="Format">
          <ul class="checks">
            {r.format.map((c) => (
              <CheckRow key={c.id} c={c} />
            ))}
          </ul>
        </Section>
      )}

      {ctx && (
        <Section title={r.watched ? 'As set on the page' : 'As DY received it'} aside={r.by ?? undefined}>
          <pre class="dsi-code ctx-code">{codeOf(ctx)}</pre>
        </Section>
      )}

      {(r.signals.length > 0 || r.reachedFrom) && (
        <Section title="Checked against DY's other signals">
          {r.signals.length > 0 && (
            <ul class="checks">
              {r.signals.map((c) => (
                <CheckRow key={c.id} c={c} />
              ))}
            </ul>
          )}
          {r.reachedFrom && (
            <p class="note reached">
              This SKU was opened from <b>{r.reachedFrom.join(' › ')}</b> in this visit.
            </p>
          )}
        </Section>
      )}

      <Section title="Category map" aside={r.categories ? `${r.categories} category ${r.categories === 1 ? 'path' : 'paths'}` : undefined}>
        {r.map.length ? (
          <div class="card tree-card">
            <ol class="tree">
              {r.map.map((n) => (
                <TreeNode key={n.name} n={n} depth={0} tag={ctx?.type === 'CATEGORY' ? 'this page' : 'this SKU'} />
              ))}
            </ol>
            <p class="note">Built from the category pages DY was told about as you browse, with each product page opened from them. Names must match the feed, capitals included.</p>
          </div>
        ) : (
          <p class="card muted">Open a category page and the map starts here.</p>
        )}
      </Section>

      <Section title="For reference, from the page">
        <table class="dsi-table kv">
          <tbody>
            <tr>
              <th scope="row">Breadcrumb</th>
              <td>{r.reference.breadcrumb ? r.reference.breadcrumb.join(' › ') : <span class="muted">Not found on this page</span>}</td>
            </tr>
            <tr>
              <th scope="row">html lang</th>
              <td class="dsi-mono">{r.reference.lang ?? <span class="muted">Not set</span>}</td>
            </tr>
            {r.reference.lng && (
              <tr>
                <th scope="row">lng sent</th>
                <td class="dsi-mono">{r.reference.lng}</td>
              </tr>
            )}
          </tbody>
        </table>
        <p class="note">Read from the page only to compare by eye. The checks above compare DY with DY.</p>
      </Section>

      {r.history.length > 0 && (
        <Section title="Context changes in this tab">
          <ol class="history">
            {r.history.map((h, i) => (
              <History key={`${h.t}:${i}`} h={h} />
            ))}
          </ol>
        </Section>
      )}
    </>
  );
}

/** One line for timing that is all as expected: "Set at +350 ms, 2 ms before api_dynamic.js ran. DY assigned no OTHER." */
function timingSummary(details: string[]): string {
  return details.join(' ');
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

/** The context as code, type first, as the page set it. */
function codeOf(c: Ctx): string {
  const order = ['type', 'data', 'lng'];
  const keys = [...order.filter((k) => k in c.raw), ...Object.keys(c.raw).filter((k) => !order.includes(k))];
  const lines = keys.map((k) => `  ${k}: ${JSON.stringify(c.raw[k])}`);
  return `DY.recommendationContext = {\n${lines.join(',\n')}\n}`;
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
