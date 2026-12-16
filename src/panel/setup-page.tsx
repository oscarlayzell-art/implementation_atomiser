// The Setup page: how DY is installed on the page load shown, from the checks in src/checks/setup.ts.

import { useMemo, useState } from 'preact/hooks';
import { beforeText, setupReport, type HeadPosition, type LoadTiming, type ScriptRow, type SetupReport, type TimingEvent } from '../checks/setup.ts';
import { adminUrl } from '../shared/dy.ts';
import { accountSites, comparison, LOAD_TIMES_KEY, type LoadTimes } from '../shared/load-times.ts';
import type { PageGroup } from '../shared/log.ts';
import { hostOf, siteOf } from '../shared/site.ts';
import { sizeLabel } from '../shared/text.ts';
import { useAccounts } from './accounts-data.ts';
import { Capsule, CheckRow, ExternalIcon, PageHeader, Section, StatusIcon, useStored, type LedKind } from './parts.tsx';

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

      {r.timing.events.length > 0 && (
        <Section title="Load timeline" aside={r.timing.fromNavigation ? 'this page, ms from navigation start' : 'this page, ms from page start'}>
          <LoadTimeline t={r.timing} />
        </Section>
      )}

      {url && hostOf(url) && <CompareSites site={siteOf(hostOf(url)!)} ready={r.timing.fromNavigation ? r.timing.ready : null} />}

      {r.scripts.length > 0 && (
        <Section title="Scripts">
          <ScriptsTable scripts={r.scripts} events={r.timing.events} />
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

const num = (ms: number) => ms.toLocaleString('en-GB');
const msText = (ms: number) => `${num(ms)} ms`;
const clampPct = (x: number, scale: number) => Math.min(100, Math.max(0, (x / scale) * 100));

/** What each row's dot and mark look like, and what its name means. */
const ROW_LOOK: Record<Exclude<TimingEvent['id'], 'script'>, { kind: string; hint: string; page?: boolean }> = {
  pre: { kind: 'pre', hint: 'When the panel saw the preconnect tags, not when the browser connected.' },
  ctx: { kind: 'ctx', hint: 'When the page set DY.recommendationContext.' },
  consent: { kind: 'consent', hint: 'When the page set DY.userActiveConsent. Shown because DYO.sectionFeatures.ACTIVE_CONSENT is on.' },
  dom: { kind: 'page', hint: "The browser's DOMContentLoaded event.", page: true },
  load: { kind: 'page', hint: "The browser's load event.", page: true },
  uia: { kind: 'uia', hint: "DY's uia page view request left the browser." },
  api: { kind: 'api', hint: "The page's first Choose call to DY's API." },
};

const scriptKind = (e: TimingEvent) => (e.file === 'api_static.js' ? 'static' : 'dynamic');

/**
 * This page load on one clock: DY ready (both scripts had run) first and largest, against page load;
 * then each moment in time order, the scripts as bars from asked for to run, download in teal.
 */
export function LoadTimeline({ t }: { t: LoadTiming }) {
  const ends = t.events.map((e) => Math.max(e.at, e.ran ?? 0, e.downloaded ?? 0));
  const max = Math.max(...ends, 1);
  const scale = SCALES.find((s) => s >= max * 1.04) ?? Math.ceil(max / 10_000) * 10_000;
  const pct = (ms: number) => `${clampPct(ms, scale)}%`;
  const staticStart = t.events.find((e) => e.id === 'script' && e.file === 'api_static.js')?.at ?? null;
  return (
    <div class="card load-timing">
      <div class="lt-tiles">
        <ReadyTile t={t} />
        <div class="lt-tile">
          <span class="lt-tile-label">DY starts</span>
          <span class="lt-tile-value dsi-mono lt-ink-dl">{t.starts !== null ? msText(t.starts) : 'Not seen'}</span>
          <span class="lt-tile-sub">first DY script asked for</span>
        </div>
        <div class="lt-tile">
          <span class="lt-tile-label">Page load</span>
          <span class="lt-tile-value dsi-mono lt-ink-muted">{t.pageLoad !== null ? msText(t.pageLoad) : 'Not seen'}</span>
          <span class="lt-tile-sub">{t.pageLoad !== null ? 'load event' : 'not fired yet, or left first'}</span>
        </div>
      </div>
      <div class="lt-rows">
        <div class="lt-row lt-head">
          <span>What happened</span>
          <span />
          <span class="lt-at">At</span>
        </div>
        <ol>
          {t.events.map((e, i) => {
            const script = e.id === 'script';
            const look = script ? null : ROW_LOOK[e.id as Exclude<TimingEvent['id'], 'script'>];
            const kind = script ? scriptKind(e) : look!.kind;
            const guideStatic = (e.id === 'ctx' || e.id === 'consent') && staticStart !== null;
            const guideLoad = script && t.pageLoad !== null;
            const end = e.ran ?? e.downloaded ?? e.at;
            const dl = e.downloaded ?? e.at;
            return (
              <li key={i} class="lt-row">
                <span class={look?.page ? 'lt-name lt-name--page' : 'lt-name'} title={script ? 'Asked for, downloaded, then ran (its load event).' : look!.hint}>
                  <span class={`lt-dot lt--${kind}`} />
                  <span class={script ? 'lt-text dsi-mono' : 'lt-text'}>{e.label}</span>
                </span>
                <span class="lt-track">
                  {guideStatic && <span class="lt-guide lt-guide--static" style={{ left: pct(staticStart!) }} />}
                  {guideLoad && <span class="lt-guide lt-guide--load" style={{ left: pct(t.pageLoad!) }} />}
                  {script ? (
                    <>
                      <span class={`lt-bar lt--${kind}`} style={{ left: pct(e.at), width: `max(3px, ${clampPct(Math.max(0, end - e.at), scale)}%)` }} />
                      {dl > e.at && <span class="lt-bar lt--dl" style={{ left: pct(e.at), width: `max(2px, ${clampPct(dl - e.at, scale)}%)` }} />}
                    </>
                  ) : (
                    <span class={`lt-mark lt--${kind}`} style={{ left: pct(e.at) }} />
                  )}
                </span>
                <span class={look?.page ? 'lt-at dsi-mono lt-ink-muted' : 'lt-at dsi-mono'}>{script ? (e.ran !== null && e.ran !== undefined ? num(e.ran) : '—') : num(e.at)}</span>
              </li>
            );
          })}
        </ol>
        <div class="lt-row lt-axis dsi-mono" aria-hidden="true">
          <span />
          <span class="lt-ticks">
            <span>0</span>
            <span>{num(scale / 2)}</span>
            <span>{msText(scale)}</span>
          </span>
          <span />
        </div>
      </div>
      <div class="lt-legend">
        <span>
          <i class="lt-key lt--dl" />
          downloading
        </span>
        <span>
          <i class="lt-key lt--dynamic" />
          waiting to run, then running
        </span>
        {staticStart !== null && (
          <span>
            <i class="lt-key-line lt-guide--static" />
            api_static.js asked for
          </span>
        )}
        {t.pageLoad !== null && (
          <span>
            <i class="lt-key-line lt-guide--load" />
            page load
          </span>
        )}
      </div>
    </div>
  );
}

/** DY ready, the number that matters most, with how far it was from page load drawn under it. */
function ReadyTile({ t }: { t: LoadTiming }) {
  const ready = t.ready;
  const load = t.pageLoad;
  const gap = ready !== null && load !== null ? (() => {
    const mx = Math.max(ready, load) * 1.08 || 1;
    const lo = Math.min(ready, load);
    const hi = Math.max(ready, load);
    return { after: ready > load, left: (lo / mx) * 100, width: ((hi - lo) / mx) * 100, loadAt: (load / mx) * 100, readyAt: (ready / mx) * 100, ms: hi - lo };
  })() : null;
  return (
    <div class="lt-ready">
      <span class="lt-ready-label">DY ready</span>
      <span class="lt-ready-value dsi-mono">
        {ready !== null ? num(ready) : '—'}
        {ready !== null && <span class="lt-ready-unit"> ms</span>}
      </span>
      <span class="lt-tile-sub">{ready !== null ? 'both scripts had run' : 'waiting for both scripts to run'}</span>
      {gap && (
        <>
          <span class="lt-gap" role="img" aria-label={`DY ready ${num(gap.ms)} ms ${gap.after ? 'after' : 'before'} page load`}>
            <span class={gap.after ? 'lt-gap-fill lt-gap-fill--after' : 'lt-gap-fill lt-gap-fill--before'} style={{ left: `${gap.left}%`, width: `${gap.width}%` }} />
            <span class="lt-gap-load" style={{ left: `${gap.loadAt}%` }} />
            <span class="lt-gap-ready" style={{ left: `${gap.readyAt}%` }} />
          </span>
          <span class={gap.after ? 'lt-gap-text lt-gap-text--after' : 'lt-gap-text lt-gap-text--before'}>
            {num(gap.ms)} ms {gap.after ? 'after' : 'before'} page load
          </span>
        </>
      )}
    </div>
  );
}

/** Each DY script, on the same clock as the timeline: where it came from, when asked, download, when it had run. */
export function ScriptsTable({ scripts, events }: { scripts: ScriptRow[]; events: TimingEvent[] }) {
  return (
    <table class="dsi-table scripts">
      <thead>
        <tr>
          <th scope="col">Script</th>
          <th scope="col" class="from-col">From</th>
          <th scope="col" class="num">Asked</th>
          <th scope="col" class="num">Download</th>
          <th scope="col" class="num">Ready at</th>
        </tr>
      </thead>
      <tbody>
        {scripts.map((s) => {
          const e = events.find((x) => x.id === 'script' && x.file === s.file);
          const [from, ink] = fromText(s);
          const asked = e && s.start !== null ? num(e.at) : '—';
          const download = s.loaded === false ? '—' : s.cache === 'memory' ? '0 ms' : s.start !== null && s.end !== null ? msText(Math.max(0, s.end - s.start)) : '—';
          const ready = e?.ran !== null && e?.ran !== undefined ? num(e.ran) : '—';
          return (
            <tr key={s.file}>
              <th scope="row" class="dsi-mono">
                {s.file}
                {s.bytes ? <span class="script-size">{sizeLabel(s.bytes)}</span> : null}
                <span class={`from-inline ${ink}`}>
                  {from}
                  {s.status ? ` · ${s.status}` : ''}
                </span>
              </th>
              <td class="from-col">
                <span class="from">
                  <span class={ink}>{from}</span>
                  {s.status ? <span class="from-tag dsi-mono">{s.status}</span> : null}
                </span>
              </td>
              <td class="num dsi-mono muted">{asked}</td>
              <td class="num dsi-mono lt-ink-dl">{download}</td>
              <td class="num dsi-mono lt-ink-run">{ready}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function fromText(s: ScriptRow): [string, string] {
  if (s.loaded === false) return [s.error?.replace(/^net::/, '') ?? 'Failed', 'differs-ink'];
  if (s.cache === 'memory') return ['Memory cache', 'ok-ink'];
  if (s.cache === 'disk') return ['Disk cache', 'ok-ink'];
  if (s.loaded || s.status) return ['Downloaded', 'ok-ink'];
  return ['Waiting', 'muted'];
}

/**
 * This site's median page load against the other sites looked at in this browser: each site's
 * middle load by DY ready, with that load's own wait / download / run. "Hide other accounts" swaps
 * other accounts' names for Other site A, B… so the picture can go to the customer; it starts off
 * each time and isn't saved.
 */
export function CompareSites({ site, ready }: { site: string; ready: number | null }) {
  const store = useStored<LoadTimes>('local', LOAD_TIMES_KEY);
  const { accounts } = useAccounts();
  const [hide, setHide] = useState(false);
  const view = useMemo(() => {
    if (!store || !site || !store[site]) return null;
    const own = accounts?.find((a) => a.sections.some((sec) => sec.hosts.some((h) => siteOf(h.host) === site)));
    const joined = own ? own.sections.flatMap((sec) => sec.hosts.map((h) => siteOf(h.host))) : null;
    const c = comparison(store, site, accountSites(store, site, joined));
    return c.rows.length > 1 ? c : null;
  }, [store, site, accounts]);
  if (!view) return null;
  const me = view.rows.find((r) => r.me);
  const axisRaw = Math.max(...view.rows.map((r) => r.median.total), 1) * 1.05;
  const axis = Math.ceil(axisRaw / 250) * 250;
  let k = 0;
  return (
    <Section
      title="Median load vs other sites"
      aside={
        <label class="hide-names">
          <input type="checkbox" checked={hide} onChange={(ev) => setHide((ev.target as HTMLInputElement).checked)} />
          Hide other accounts
        </label>
      }
    >
      <div class="card compare">
        <p class="compare-caption">
          Median, per site, from navigation start until both DY scripts had run.
          {me && ` ${site}: ${msText(me.median.total)}`}
          {me && ready !== null ? `; on this page ${msText(ready)}.` : me ? '.' : ''}
        </p>
        <ol class="compare-rows">
          {view.rows.map((r) => {
            const sum = r.median.wait + r.median.download + r.median.run || 1;
            const name = hide && !r.mine ? `Other site ${String.fromCharCode(65 + k++)}` : r.site;
            return (
              <li key={r.site} class={r.me ? 'cmp-row cmp-row--me' : r.mine ? 'cmp-row cmp-row--mine' : 'cmp-row'}>
                <span class="cmp-name" title={hide && !r.mine ? undefined : `${r.loads} page load${r.loads === 1 ? '' : 's'}`}>
                  {name}
                </span>
                <span class="cmp-track">
                  {view.allMedian !== null && <span class="cmp-median" style={{ left: `${clampPct(view.allMedian, axis)}%` }} />}
                  <span class="cmp-bar" style={{ width: `${clampPct(r.median.total, axis)}%` }}>
                    <span class="cmp-wait" style={{ width: `${(r.median.wait / sum) * 100}%` }} />
                    <span class="cmp-dl" style={{ width: `${(r.median.download / sum) * 100}%` }} />
                    <span class="cmp-run" style={{ width: `${(r.median.run / sum) * 100}%` }} />
                  </span>
                </span>
                <span class="cmp-total dsi-mono">{num(r.median.total)}</span>
              </li>
            );
          })}
        </ol>
        {view.hidden > 0 && (
          <p class="cmp-more">
            +{view.hidden} more site{view.hidden === 1 ? '' : 's'} not shown
          </p>
        )}
        <div class="cmp-axis dsi-mono" aria-hidden="true">
          <span />
          <span class="lt-ticks">
            <span>0</span>
            <span>{axis >= 1000 ? `${axis / 1000} s` : `${axis} ms`}</span>
          </span>
          <span />
        </div>
        <div class="lt-legend cmp-legend">
          <span>
            <i class="lt-key cmp-wait" />
            waiting
          </span>
          <span>
            <i class="lt-key lt--dl" />
            downloading
          </span>
          <span>
            <i class="lt-key lt--dynamic" />
            running
          </span>
          {view.allMedian !== null && (
            <span>
              <i class="lt-key-line cmp-median-key" />
              median of all {view.sites} sites, {msText(view.allMedian)}
            </span>
          )}
        </div>
      </div>
    </Section>
  );
}
