// The Setup page: how DY is installed on the page load shown, from the checks in src/checks/setup.ts.

import { useMemo } from 'preact/hooks';
import { beforeText, setupReport, type HeadPosition, type ScriptRow, type SetupReport, type TimelineRow } from '../checks/setup.ts';
import { adminUrl } from '../shared/dy.ts';
import type { PageGroup } from '../shared/log.ts';
import { sizeLabel } from '../shared/text.ts';
import { Capsule, CheckRow, ExternalIcon, PageHeader, Section, StatusIcon, type LedKind } from './parts.tsx';

const INSTALLED: Record<SetupReport['installed'], [LedKind, string]> = {
  yes: ['ok', 'Installed'],
  partly: ['differs', 'Partly installed'],
  no: ['differs', 'Not installed'],
  unknown: ['none', 'Not known yet'],
};

/** On the "How it loads" list; the data centre check sits in the Section table instead. */
const LIST_ORDER = ['setup.found', 'setup.loaded', 'setup.head', 'setup.preconnect', 'setup.context-first', 'setup.plain', 'setup.own-code', 'setup.once', 'setup.objects'];

export function SetupPage({ group, report }: { group: PageGroup; report?: SetupReport | null }) {
  const r = useMemo(() => report ?? setupReport(group), [report, group]);
  const [led, word] = INSTALLED[r.installed];
  const url = group.page?.url ?? null;
  const dataCentre = r.checks.find((c) => c.id === 'setup.data-centre');
  const listed = LIST_ORDER.map((id) => r.checks.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c);
  return (
    <>
      <PageHeader title="Setup" where={url ? whereOf(url) : null} aside={<Capsule kind={led}>{word}</Capsule>}>
        How DY is installed on this page, and when each part ran.
      </PageHeader>

      <Section title="Section">
        <table class="dsi-table kv">
          <tbody>
            <tr>
              <th scope="row">Section ID</th>
              <td>
                {r.sectionId ? (
                  <span class="id-line">
                    <span class="dsi-mono">{r.sectionId}</span>
                    <a href={adminUrl(r.sectionId)} target="_blank" rel="noreferrer" aria-label={`Open section ${r.sectionId} in DY's admin`}>
                      Open in admin <ExternalIcon />
                    </a>
                  </span>
                ) : (
                  <span class="muted">Not seen yet</span>
                )}
              </td>
            </tr>
            <tr>
              <th scope="row">Data centre</th>
              <td>
                {r.region ? (
                  <>
                    {r.region} <span class="muted">· the section ID starts with {r.sectionId?.[0]}</span>
                  </>
                ) : (
                  <span class="muted">Not known yet</span>
                )}
              </td>
            </tr>
            <tr>
              <th scope="row">DY hosts</th>
              <td>
                <span class="stack">
                  <span class="dsi-mono muted">{r.hosts.length ? r.hosts.map((h) => h.split('.')[0]).join(' · ') : 'None seen yet'}</span>
                  {dataCentre && (
                    <span class={`inline-check inline-check--${dataCentre.status}`} title={dataCentre.detail}>
                      <StatusIcon status={dataCentre.status} />
                      {dataCentre.label}
                    </span>
                  )}
                  {dataCentre?.fix && <span class="result-fix">{dataCentre.fix}</span>}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </Section>

      <Section title="Snippet position">
        <Position position={r.position} />
      </Section>

      <Section title="How it loads">
        <ul class="checks">
          {listed.map((c) => (
            <CheckRow key={c.id} c={c} />
          ))}
        </ul>
      </Section>

      {r.timeline.length > 0 && (
        <Section title="Load timeline" aside="ms from page start">
          <Timeline rows={r.timeline} />
        </Section>
      )}

      {r.scripts.length > 0 && (
        <Section title="Scripts">
          <table class="dsi-table scripts">
            <thead>
              <tr>
                <th scope="col">Script</th>
                <th scope="col">Status</th>
                <th scope="col">Size</th>
                <th scope="col">Time</th>
              </tr>
            </thead>
            <tbody>
              {r.scripts.map((s) => (
                <tr key={s.file}>
                  <th scope="row" class="dsi-mono">
                    {s.file}
                  </th>
                  <td class={s.loaded === false ? 'differs-ink' : s.loaded ? 'ok-ink' : 'muted'}>{statusText(s)}</td>
                  <td>{s.bytes ? sizeLabel(s.bytes) : '—'}</td>
                  <td>{s.start !== null && s.end !== null ? `${Math.max(0, s.end - s.start)} ms` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </>
  );
}

function whereOf(url: string): string {
  try {
    const u = new URL(url);
    return u.hostname + u.pathname;
  } catch {
    return url;
  }
}

function statusText(s: ScriptRow): string {
  if (s.loaded === false) return s.error?.replace(/^net::/, '') ?? 'Failed';
  if (s.cache === 'memory') return 'Memory cache';
  if (s.status) return `${s.status}${s.cache === 'disk' ? ' · cache' : ''}`;
  return s.loaded ? 'Loaded' : 'Waiting';
}

/** Where DY's first tag sits in <head>: a tick for each tag, DY's in violet. */
function Position({ position }: { position: HeadPosition | null }) {
  if (!position) {
    return <p class="card muted">DY's tags weren't seen in the head of this page.</p>;
  }
  const { index, count, dyIndexes, label, before } = position;
  const dy = new Set(dyIndexes);
  return (
    <div class="card position">
      <div class="position-head">
        <span class="position-label">{label}</span>
        <span class="dsi-mono muted">{count ? `tag ${index} of ${count}` : `tag ${index}`}</span>
      </div>
      {count ? (
        count <= 60 ? (
          <div class="ticks" role="img" aria-label={`DY's first script is tag ${index} of ${count} in the head`}>
            {Array.from({ length: count }, (_, i) => (
              <span key={i} class={dy.has(i + 1) ? 'tick tick--dy' : 'tick'} />
            ))}
          </div>
        ) : (
          <div class="track" role="img" aria-label={`DY's first script is tag ${index} of ${count} in the head`}>
            {[...dy].map((i) => (
              <span key={i} class="track-mark" style={{ left: `${((i - 1) / count) * 100}%` }} />
            ))}
          </div>
        )
      ) : null}
      {count ? (
        <div class="ends">
          <span>
            top of <span class="dsi-mono">&lt;head&gt;</span>
          </span>
          <span>bottom</span>
        </div>
      ) : null}
      {before && <p class="note">{beforeText(before)}</p>}
      <p class="note">Anywhere in the head works. Higher is better, because campaigns can render sooner.</p>
    </div>
  );
}

const SCALES = [250, 500, 1000, 2000, 3000, 5000, 10_000, 20_000, 30_000, 60_000];

function scaleLabel(ms: number, unit = true): string {
  return ms >= 1000 ? `${ms / 1000}${unit ? ' s' : ''}` : `${ms}${unit ? ' ms' : ''}`;
}

function Timeline({ rows }: { rows: TimelineRow[] }) {
  const max = Math.max(...rows.map((r) => r.end ?? r.start), 1);
  const scale = SCALES.find((s) => s >= max * 1.04) ?? Math.ceil(max / 10_000) * 10_000;
  const pct = (ms: number) => `${Math.min(100, Math.max(0, (ms / scale) * 100))}%`;
  return (
    <div class="card timeline">
      <ol>
        {rows.map((r, i) => (
          <li key={i}>
            <span class="tl-label">{r.label}</span>
            <span class="tl-track">
              {r.end !== undefined ? (
                <span class={`tl-bar tl--${r.kind}`} style={{ left: pct(r.start), width: `max(3px, ${pct(Math.max(0, r.end - r.start))})` }} />
              ) : (
                <span class={`tl-mark tl--${r.kind}`} style={{ left: `calc(${pct(r.start)} - 1px)` }} />
              )}
            </span>
            <span class="tl-value dsi-mono">{r.end !== undefined ? `${Math.max(0, r.end - r.start)} ms` : `+${r.start}`}</span>
          </li>
        ))}
      </ol>
      <div class="tl-axis dsi-mono" aria-hidden="true">
        <span />
        <span class="tl-ticks">
          <span>0</span>
          <span>{scaleLabel(scale / 2, false)}</span>
          <span>{scaleLabel(scale)}</span>
        </span>
        <span />
      </div>
    </div>
  );
}
