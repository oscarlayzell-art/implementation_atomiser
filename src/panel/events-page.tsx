// The Events page: every dpx event and uia page view in this tab, newest first, each checked
// against DY's schema and DY's other signals, from src/checks/events.ts.

import { useMemo, useState } from 'preact/hooks';
import { useLiveHold } from './live-hold.ts';
import { eventsReport, isCustom, shows, type EventFilter, type EventGroup, type EventRow, type EventsReport, type EventStatus, type PropRow } from '../checks/events.ts';
import type { LogEntry } from '../shared/log.ts';
import { Capsule, CheckRow, CopyNote, MidPath, PageHeader, reportAttrs, StatusIcon, useFile, useMask, useRemembered } from './parts.tsx';
import { eventPropCheck, eventRowCheck } from '../checks/report-pack.ts';
import { clock, detailText } from './view.ts';

const FILTERS: Array<{ id: EventFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'dpx', label: 'dpx' },
  { id: 'uia', label: 'uia' },
  { id: 'differs', label: 'Differs' },
];

export function EventsPage({ log, report, onClear }: { log: LogEntry[]; report?: EventsReport; onClear: () => void }) {
  const latest = useMemo(() => report ?? eventsReport(log), [report, log]);
  const file = useFile();
  // New events land together, and wait behind a pill while the list's top is out of view.
  const { shown: r, waiting, list, showNew } = useLiveHold(latest, (x) => x.counts.all, !file);
  const [filter, setFilter] = useState<EventFilter>('all');
  const [custom, setCustom] = useRemembered<boolean>('ia.events.custom', true);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const customRows = r.groups.flatMap((g) => g.rows.filter(isCustom));
  const hidden = custom ? 0 : customRows.length;
  const hiddenDiffer = custom ? 0 : customRows.filter((x) => x.status === 'differs').length;
  const counts: Record<EventFilter, number> = { all: r.counts.all - hidden, dpx: r.counts.dpx - hidden, uia: r.counts.uia, differs: r.counts.differs };
  const toggle = (id: string): void =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const groups = r.groups.map((g) => ({ g, rows: g.rows.filter((x) => shows(x, filter, custom)) })).filter((x) => x.rows.length || (filter === 'all' && x.g.checks.some((c) => c.status === 'differs')));
  return (
    <>
      <PageHeader
        title="Events"
        aside={r.counts.differs > 0 ? <Capsule kind="differs">{r.counts.differs} differ</Capsule> : r.counts.all > 0 ? <Capsule kind="ok">All pass</Capsule> : undefined}
        action={
          !file && (
            <button type="button" class="icon-btn" aria-label="Clear the log" title="Clear the log" onClick={onClear}>
              <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
              </svg>
            </button>
          )
        }
      >
        Every dpx event and uia page view in this tab, newest first.
      </PageHeader>

      <div class="filters" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button type="button" key={f.id} class="dsi-filter" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.label} <span class="dsi-mono">{counts[f.id]}</span>
          </button>
        ))}
        {/* Always there, so the row never rewraps when the first custom event arrives (0.7.40). */}
        {(
          <button
            type="button"
            class="dsi-filter filter-toggle"
            disabled={!customRows.length}
            aria-pressed={custom && customRows.length > 0}
            title={custom ? 'Hide custom events (the site’s own events, not DY’s standard ones)' : 'Show custom events again'}
            onClick={() => setCustom(!custom)}
          >
            {custom ? 'Custom' : 'Custom hidden'} <span class="dsi-mono">{customRows.length}</span>
          </button>
        )}
      </div>

      {r.checks.length > 0 && (
        <section class="block" aria-label="Across this visit" data-flip="across">
          <div class="block-head">
            <h2>Across this visit</h2>
          </div>
          <ul class="checks flip-card" data-flip="across-checks">
            {r.checks.map((c) => (
              <CheckRow key={c.id} c={c} />
            ))}
          </ul>
        </section>
      )}

      <div class="ev-list" ref={list as never}>
        {groups.length ? (
          groups.map(({ g, rows }) => <Group key={`${g.t}:${g.path}`} g={g} rows={rows} open={open} onToggle={toggle} />)
        ) : (
          <p class="empty">{r.counts.all ? `Nothing for this filter${file ? '' : ' yet'}.` : file ? 'No DY events or page views in this file.' : 'No DY events or page views in this tab yet.'}</p>
        )}
      </div>

      <button type="button" class={`ev-pill${waiting ? ' ev-pill--on' : ''}`} aria-hidden={!waiting} tabIndex={waiting ? 0 : -1} onClick={showNew}>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 19V5M5 12l7-7 7 7" />
        </svg>
        {waiting} new {waiting === 1 ? 'event' : 'events'}
      </button>

      {hidden > 0 && filter !== 'uia' && (
        <p class="note events-hidden">
          {hidden} custom {hidden === 1 ? 'event' : 'events'} hidden
          {hiddenDiffer > 0 && (
            <span class="differs-ink">
              , {hiddenDiffer} {hiddenDiffer === 1 ? 'differs' : 'differ'} (still under Differs)
            </span>
          )}
          .{' '}
          <button type="button" class="link" onClick={() => setCustom(true)}>
            Show
          </button>
        </p>
      )}

      {r.counts.all > 0 && r.since !== null && (
        <p class="note events-foot">
          {r.counts.all} {r.counts.all === 1 ? 'event' : 'events'} on {r.pages} {r.pages === 1 ? 'page' : 'pages'} since {clock(r.since)}.
        </p>
      )}
    </>
  );
}

function Group({ g, rows, open, onToggle }: { g: EventGroup; rows: EventRow[]; open: Set<string>; onToggle: (id: string) => void }) {
  const loadChecks = g.checks.filter((c) => c.status !== 'ok');
  return (
    <section class="ev-group flip-card" data-flip={`g:${g.t}:${g.path}`} aria-label={`${g.path}, ${g.type ?? 'no context'}`}>
      <div class="ev-group-head">
        <MidPath class="ev-path dsi-mono" text={g.path} title={g.moved ? `${g.url}\nThe site moved here without loading a page` : g.url} />
        <span class="ev-meta dsi-mono">
          {g.moved ? 'no reload · ' : ''}{g.type ?? '—'} · {g.cut ? 'start not in the log' : clock(g.t)}
        </span>
      </div>
      {loadChecks.length > 0 && (
        <ul class="checks checks--bare ev-load-checks">
          {loadChecks.map((c) => (
            <CheckRow key={c.id} c={c} />
          ))}
        </ul>
      )}
      <ul class="ev-rows">
        {rows.map((row) => (
          <Row key={row.id} row={row} page={g.url} open={open.has(row.id)} onToggle={() => onToggle(row.id)} />
        ))}
      </ul>
    </section>
  );
}

const STATUS_TEXT: Record<EventStatus, string> = { ok: 'as expected', differs: 'differs', custom: 'custom', unknown: 'not checked' };

function Row({ row, page, open, onToggle }: { row: EventRow; page: string; open: boolean; onToggle: () => void }) {
  const mask = useMask();
  const r = eventRowCheck({ name: row.label ?? row.name, status: row.status, summary: row.summary });
  // The properties' labels, so an opened report pack can unfold this row to show the one reported.
  const holds = row.props.flatMap((p) => (p.status ? [eventPropCheck(r.label, { key: p.key, sent: p.sent, check: p.check, status: p.status }).label] : [])).join('\n');
  return (
    <li class="ev-row-wrap" data-flip={`r:${row.id}`} data-fresh="" data-report-holds={holds || undefined} {...reportAttrs({ kind: 'check', id: r.id, label: r.label, status: row.status, detail: r.detail, load: { url: page, t: row.t } })}>
      <button type="button" class="ev-row" aria-expanded={open} onClick={onToggle}>
        <time class="ev-time dsi-mono">{clock(row.t)}</time>
        <span class={`dsi-tag dsi-tag--${row.source}`}>{row.source}</span>
        <span class="ev-name">
          <span class="ev-title">{row.label ?? row.name}</span>
          <span class="ev-summary dsi-mono">
            <time class="ev-time-inline">{clock(row.t)} · </time>
            {mask.text(row.summary)}
          </span>
        </span>
        <span class={`ev-status ev-status--${row.status}`}>
          {(row.status === 'ok' || row.status === 'differs') && <StatusIcon status={row.status} size={11} />}
          <span class="ev-status-word">{STATUS_TEXT[row.status]}</span>
        </span>
      </button>
      {open && <Detail row={row} page={page} />}
    </li>
  );
}

function Detail({ row, page }: { row: EventRow; page: string }) {
  const [raw, setRaw] = useState(false);
  const mask = useMask();
  const evidence = { t: row.t, url: row.entry.url, what: `${row.label ?? row.name} (${row.source})` };
  // The properties that differ make one note; each check below has its own.
  const differs = row.props.filter((p) => p.status === 'differs');
  // The table's next step sits under the table; each check below it carries its own.
  const firstFix = row.props.find((x) => x.status === 'differs' && x.fix);
  return (
    <div class="ev-detail">
      <div class="ev-detail-head">
        <span class="dsi-mono muted-2">
          {row.source === 'uia' ? (
            <>
              ctx <span class="ink">{row.props.find((p) => p.key === 'type')?.sent.replace(/"/g, '') ?? 'none'}</span>
            </>
          ) : row.dyType ? (
            <>
              dyType <span class="ink">{row.dyType}</span>
            </>
          ) : (
            <>
              Custom event <span class="ink">{row.name}</span>
            </>
          )}
        </span>
        <span class={row.differs ? 'differs-ink' : 'muted'}>
          {row.checked ? (row.differs ? `${row.differs} of ${row.checked} differ${row.differs === 1 ? 's' : ''}` : `All ${row.checked} as expected`) : 'Nothing to check'}
        </span>
      </div>
      {row.props.length > 0 ? (
        <table class="dsi-table props">
          <thead>
            <tr>
              <th scope="col">Property</th>
              <th scope="col">Sent</th>
              <th scope="col">Check</th>
            </tr>
          </thead>
          <tbody>
            {row.props.map((p, i) => (
              <Prop key={`${p.key}:${i}`} p={p} event={row.label ?? row.name} load={{ url: page, t: row.t }} />
            ))}
          </tbody>
        </table>
      ) : (
        <p class="note">{row.source === 'uia' ? 'This page view carried no context.' : 'This event carried no properties.'}</p>
      )}
      {firstFix && (
        <p class="ev-next">
          <span class="dsi-label">Next step</span> {firstFix.fix}
        </p>
      )}
      {differs.length > 0 && (
        <p class="ev-copy">
          <CopyNote
            c={{
              label: `${row.label ?? row.name} in DY’s format`,
              status: 'differs',
              detail: differs.map((p) => `${p.key} was sent as ${p.sent}: ${p.check}`).join('; '),
              fix: firstFix?.fix,
            }}
            evidence={evidence}
          />
        </p>
      )}
      {row.checks.length > 0 && (
        <ul class="checks checks--bare">
          {row.checks.map((c, i) => (
            <CheckRow key={`${c.id}:${i}`} c={c} evidence={evidence} />
          ))}
        </ul>
      )}
      <button type="button" class="link" aria-expanded={raw} onClick={() => setRaw(!raw)}>
        {raw ? 'Hide' : 'Show'} raw {row.source} request
      </button>
      {raw && <pre class="dsi-code ev-raw">{detailText(mask.json(row.entry))}</pre>}
    </div>
  );
}

function Prop({ p, event, load }: { p: PropRow; event: string; load: { url: string; t: number } }) {
  const mask = useMask();
  const r = p.status ? eventPropCheck(event, { key: p.key, sent: p.sent, check: p.check, status: p.status, fix: p.fix }) : null;
  return (
    <tr class={p.sub ? 'prop--sub' : undefined} {...(r ? reportAttrs({ kind: 'check', id: r.id, label: r.label, status: r.status, detail: r.detail, fix: r.fix, load }) : {})}>
      <th scope="row" class="dsi-mono">
        {p.key}
      </th>
      <td class={`dsi-mono${p.status === 'differs' ? ' differs-ink' : ''}`}>{mask.on && (p.key === 'cuid' || p.key === 'hashedEmail' || p.key === 'uniqueTransactionId') ? mask.id(p.sent) : mask.text(p.sent)}</td>
      <td>
        {p.status ? (
          <span class={`inline-check inline-check--${p.status}`}>
            <StatusIcon status={p.status} size={11} id={r?.id} />
            <span>{p.check}</span>
          </span>
        ) : (
          <span class="muted">{p.check}</span>
        )}
      </td>
    </tr>
  );
}
