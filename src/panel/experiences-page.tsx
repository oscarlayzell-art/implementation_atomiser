// The Experiences page: campaigns and variations served on each page load, from DY's script and
// from Choose, the visitor's global control group bucket, and what DY stores of its experiment
// selections, from src/checks/experiences.ts.

import { useMemo, useState } from 'preact/hooks';
import { returnedText } from '../checks/api.ts';
import { experiencesReport, type ExperienceLoad, type ExperiencesReport, type StoredValue } from '../checks/experiences.ts';
import type { LogEntry } from '../shared/log.ts';
import { hostOf, siteOf } from '../shared/site.ts';
import { KindName } from './api-page.tsx';
import { Led, PageHeader, Section, useFile } from './parts.tsx';
import { clock, pathOf } from './view.ts';

export function ExperiencesPage({ log, report }: { log: LogEntry[]; report?: ExperiencesReport }) {
  const r = useMemo(() => report ?? experiencesReport(log), [report, log]);
  const file = useFile();
  const latest = r.loads[0];
  const host = latest?.url ? hostOf(latest.url) : null;
  return (
    <>
      <PageHeader title="Experiences" where={host ? siteOf(host) : null}>
        Campaigns and variations served on each page, from DY&rsquo;s script and from Choose, newest first.
      </PageHeader>

      <Bucket r={r} />

      {r.loads.length ? r.loads.map((l, i) => <LoadServed key={`${l.index}:${l.t}`} load={l} first={i === 0} />) : <p class="empty">Waiting for the page to load…</p>}

      <Section title="Stored by DY" aside="dyexps">
        {r.stored.length ? (
          <div class="stored">
            {r.stored.map((s) => (
              <Stored key={`${s.where}:${s.name}`} s={s} />
            ))}
            <p class="note">
              {r.stored.some((s) => s.exps)
                ? 'DY keeps the visitor\u2019s experiment selections (_dyexps) and what it credits with conversions (_dy_att_exps) here. DY doesn\u2019t document the format: the tables read it by the order of its fields, which carry the same campaign, version and variation IDs as the script\u2019s impression beacons.'
                : 'DY keeps the visitor\u2019s experiment selections and attribution here. It doesn\u2019t document the format, so it is shown as stored.'}
            </p>
          </div>
        ) : (
          <p class="note">
            {r.storedWatched
              ? 'DY stored no experiment selections (dyexps) on this site in the page loads watched.'
              : file?.summary.kind === 'har'
                ? 'A HAR doesn’t hold DY’s local storage, where it keeps the experiment selections (dyexps).'
                : 'Reload the page with this build to read what DY stores of its experiment selections (dyexps).'}
          </p>
        )}
      </Section>
    </>
  );
}

/** One stored value: as a table when it reads as DY's script writes it, else as stored. */
function Stored({ s }: { s: StoredValue }) {
  const [open, setOpen] = useState(false);
  return (
    <div class="stored-item">
      <div class="stored-head">
        <span class="dsi-mono ink">{s.name}</span>
        <span class="muted">
          {s.where} · {clock(s.t)}
        </span>
      </div>
      {s.exps ? (
        <div class="api-card served">
          <table class="dsi-table api-table served-table stored-table">
            <thead>
              <tr>
                <th scope="col">Campaign</th>
                <th scope="col">Variation</th>
                <th scope="col">Served</th>
              </tr>
            </thead>
            <tbody>
              {s.exps.map((x) => (
                <tr key={`${x.campaign}|${x.variations.join(',')}`}>
                  <th scope="row" class="dsi-mono">
                    {x.campaign}
                    {x.version && <span class="stored-sub">version {x.version}</span>}
                  </th>
                  <td class="dsi-mono">{x.variations.join(', ')}</td>
                  <td class="dsi-mono muted-2">
                    {x.first !== null ? clock(x.first) : '\u2014'}
                    {x.last !== null && x.last !== x.first && <span class="stored-sub">to {clock(x.last)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div class="api-foot">
            <span class="muted-2 stored-match">
              {s.matched} of {s.exps.length} match a campaign and variation the script reported in this visit
            </span>
            <button type="button" class="link" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Hide' : 'Show'} as stored
            </button>
          </div>
          {open && (
            <div class="api-raw">
              <pre class="dsi-code stored-value">{s.value}</pre>
            </div>
          )}
        </div>
      ) : (
        <pre class="dsi-code stored-value">{s.decoded !== null ? JSON.stringify(s.decoded, null, 2) : s.value}</pre>
      )}
    </div>
  );
}

function Bucket({ r }: { r: ExperiencesReport }) {
  const b = r.bucket;
  return (
    <section class="card bucket" aria-label="Global control group">
      <div class="bucket-head">
        <Led kind={b ? (b.control ? 'none' : 'ok') : 'none'} />
        <span class="bucket-title">{b ? (b.control ? `Bucket ${b.bucket}: global control group` : `Bucket ${b.bucket}: DY Experiences`) : 'Global control group bucket not known yet'}</span>
      </div>
      <p class="bucket-text">
        {b
          ? b.control
            ? `The visitor’s ID (${b.from}) falls in buckets 0–4, the global control group when it is DY’s usual 5%. Expect NO_DECISION from Choose and no personalisation.`
            : `The visitor’s ID (${b.from}) falls outside buckets 0–4, the global control group when it is DY’s usual 5%, so DY should personalise for them.`
          : 'It comes from the visitor’s DYID, which isn’t in the log yet.'}
      </p>
      <p class="note">
        Worked out from the DYID the way DY&rsquo;s Impact Report evaluator does (100 buckets). If this section&rsquo;s global control group is another size, compare the bucket with its range.
      </p>
    </section>
  );
}

function LoadServed({ load, first }: { load: ExperienceLoad; first: boolean }) {
  const path = load.url ? pathOf(load.url) : 'Before a page load';
  const nothing = !load.script.length && !load.choose.length;
  return (
    <section class="api-load" aria-label={`Served on ${path}`}>
      <div class="api-load-head">
        <span class="api-load-path dsi-mono" title={load.url}>
          {path}
        </span>
        <span class="api-load-meta dsi-mono">
          {load.moved ? 'no reload · ' : ''}{load.type ?? 'no context'} · {load.full || load.moved ? clock(load.t) : 'start not in the log'}
        </span>
      </div>
      {nothing && <p class="note served-none">Nothing served on this page load yet.</p>}
      {load.script.length > 0 && (
        <div class="api-card served">
          <div class="api-head api-head--row">
            <span class="api-title">From DY&rsquo;s script</span>
            <span class="api-time dsi-mono">
              {load.script.length} campaign{load.script.length === 1 ? '' : 's'}
            </span>
          </div>
          <table class="dsi-table api-table served-table">
            <thead>
              <tr>
                <th scope="col">Campaign</th>
                <th scope="col">Variation</th>
                <th scope="col">Shown as</th>
              </tr>
            </thead>
            <tbody>
              {load.script.map((s) => (
                <tr key={`${s.campaign}|${s.variations.join(',')}`}>
                  <th scope="row" class="dsi-mono">
                    {s.campaign}
                  </th>
                  <td class="dsi-mono">{s.variations.join(', ') || '—'}</td>
                  <td class="muted-2">
                    {s.recs ? `Recommendation${s.products ? ` · ${s.products} products` : ''}` : 'Impression'}
                    {s.times > 1 && <span class="muted"> ×{s.times}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {first && <p class="note served-note">DY&rsquo;s script reports campaign and variation IDs only. Names come with Choose answers that ask for analytics metadata.</p>}
        </div>
      )}
      {load.choose.map(({ call, served, missing }) => (
        <div class="api-card served" key={call.id}>
          <div class="api-head api-head--row">
            <span class="api-title">From Choose</span>
            <span class="api-time dsi-mono">{clock(call.t)}</span>
          </div>
          {missing ? (
            <p class="note served-none">{missing}</p>
          ) : served.length ? (
            <table class="dsi-table api-table served-table">
              <thead>
                <tr>
                  <th scope="col">Campaign</th>
                  <th scope="col">Type</th>
                  <th scope="col">Variation</th>
                </tr>
              </thead>
              <tbody>
                {served.map(({ choice }, i) => {
                  const text = returnedText(choice);
                  const v = choice.variations[0];
                  return (
                    <tr key={`${choice.name}:${i}`}>
                      <th scope="row">
                        {choice.name || 'No name'}
                        {choice.id && <span class="api-val">{choice.id}</span>}
                      </th>
                      <td class="dsi-mono api-type">
                        <KindName choice={choice} />
                      </td>
                      <td class={text === 'nothing' ? 'muted' : undefined}>
                        {text}
                        {v?.id && text !== `variation ${v.id}` && <span class="api-val">{v.id}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <p class="note served-none">Choose returned no campaigns.</p>
          )}
        </div>
      ))}
    </section>
  );
}
