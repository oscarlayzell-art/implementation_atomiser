// The API calls page: Experience API calls from the browser, the setup found and the identity
// checks, from src/checks/api.ts, laid out as in the approved mockup: counts, the setup found, the
// checks across the visit, then each page load's Choose cards and Engagement rows, newest first.

import { useMemo, useState } from 'preact/hooks';
import { apiPages, apiReport, campaignKind, idTail, returnedText, type ApiCall, type ApiLoad, type ApiPageView, type ApiReport, type DyClick, type IdRow, type ServerChoice } from '../checks/api.ts';
import type { Choice } from '../shared/api.ts';
import type { LogEntry } from '../shared/log.ts';
import { hostOf, siteOf } from '../shared/site.ts';
import { lifeLabel, sizeLabel } from '../shared/text.ts';
import { CheckRow, loadsWord, PageHeader, StatusIcon, useFile, useMask, type PageId } from './parts.tsx';
import { clock, pathOf } from './view.ts';

const SETUP_SHORT: Record<ApiLoad['setup'], string> = {
  none: 'no DY',
  script: 'script only',
  'api-first': 'Choose first',
  'script-first': 'script first',
  'api-only': 'API only',
};

export function ApiPage({ log, report, onNavigate }: { log: LogEntry[]; report?: ApiReport; onNavigate: (p: PageId) => void }) {
  const r = useMemo(() => report ?? apiReport(log), [report, log]);
  const latest = r.loads.at(-1);
  const host = latest?.url ? hostOf(latest.url) : null;
  const watched = r.loads.filter((l) => l.full).length;
  const file = useFile();
  const loads = r.loads.flatMap(apiPages).filter((l) => l.calls.length || l.checks.length || l.server.length || l.clicks.length).reverse();
  return (
    <>
      <PageHeader title="API calls" where={host ? `${siteOf(host)} · ${watched} page load${watched === 1 ? '' : 's'} ${loadsWord(file)}` : null}>
        Experience API calls made from the browser, with what was sent and what came back.
      </PageHeader>

      <div class="facts" aria-label="Calls in this tab">
        <span class="dsi-fact">
          choose <b>{r.counts.choose}</b>
        </span>
        <span class="dsi-fact">
          engagement <b>{r.counts.engagement}</b>
        </span>
        <span class="dsi-fact">
          failed <b>{r.counts.failed}</b>
        </span>
        {r.counts.server > 0 && (
          <span class="dsi-fact">
            chosen on the server <b>{r.counts.server}</b>
          </span>
        )}
      </div>

      <div class="setup-found">
        <div class="setup-row">
          <span class="muted-2">Setup found</span>
          <span class="dsi-tag dsi-tag--api">{r.setup.label}</span>
        </div>
        <p class="setup-detail">
          {r.setup.detail}{' '}
          <button type="button" class="link setup-link" onClick={() => onNavigate('identity')}>
            See the identity flow
          </button>
        </p>
      </div>

      {r.checks.length > 0 && (
        <section class="block" aria-label="Across this visit">
          <div class="block-head">
            <h2>Across this visit</h2>
          </div>
          <ul class="checks">
            {r.checks.map((c) => (
              <CheckRow key={c.id} c={c} />
            ))}
          </ul>
        </section>
      )}

      {loads.length ? (
        loads.map((l) => <LoadCalls key={`${l.index}:${l.t}`} load={l} />)
      ) : (
        <p class="empty">{file ? 'No Experience API call from the browser in this file.' : 'No Experience API call from the browser in this tab yet.'}</p>
      )}
    </>
  );
}

function LoadCalls({ load }: { load: ApiPageView }) {
  const chooses = load.calls.filter((c) => c.kind === 'choose');
  const engagements = load.calls.filter((c) => c.kind === 'engagement');
  const others = load.calls.filter((c) => c.kind === 'other');
  const path = load.url ? pathOf(load.url) : 'Before a page load';
  return (
    <section class="api-load" aria-label={`API calls on ${path}`}>
      <div class="api-load-head">
        <span class="api-load-path dsi-mono" title={load.url}>
          {path}
        </span>
        <span class="api-load-meta dsi-mono">
          {load.first ? SETUP_SHORT[load.setup] : 'no reload'}
          {load.first && load.server.length ? ' + server' : ''} · {load.full || load.moved ? clock(load.t) : 'start not in the log'}
        </span>
      </div>
      {load.checks.length > 0 && (
        <ul class="checks api-load-checks">
          {load.checks.map((c) => (
            <CheckRow key={c.id} c={c} />
          ))}
        </ul>
      )}
      {load.server.length > 0 && <ServerCard choices={load.server} />}
      {chooses.map((c) => (
        <ChooseCard key={c.id} call={c} />
      ))}
      {load.clicks.length > 0 && <ClicksCard clicks={load.clicks} />}
      {engagements.length > 0 && <EngagementCard calls={engagements} />}
      {others.map((c) => (
        <OtherCard key={c.id} call={c} />
      ))}
    </section>
  );
}

/** recs or custom code, with DY's own type (such as RECS_DECISION) under it. */
export function KindName({ choice }: { choice: Choice }) {
  const kind = campaignKind(choice);
  return (
    <span title={`DY's type: ${choice.type}`}>
      {kind ?? <TypeName type={choice.type} />}
    </span>
  );
}

/** A type such as RECS_DECISION, free to wrap after each underscore in a narrow column. */
export function TypeName({ type }: { type: string }) {
  const parts = type.split('_');
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {p}
          {i < parts.length - 1 && (
            <>
              _<wbr />
            </>
          )}
        </span>
      ))}
    </>
  );
}

const succeeded = (c: ApiCall) => !c.error && c.status !== null && c.status >= 200 && c.status < 300;

function CallStatus({ call }: { call: ApiCall }) {
  return <span class={`api-status dsi-mono ${succeeded(call) ? 'ok-ink' : call.status === null && !call.error ? 'muted' : 'differs-ink'}`}>{call.error ?? call.status ?? '…'}</span>;
}

function timing(call: ApiCall): string {
  const ms = call.tEnd !== null ? `${Math.round(call.tEnd - call.t)} ms · ` : '';
  return `${ms}${clock(call.t)}`;
}

function endpoint(call: ApiCall): string {
  try {
    const u = new URL(call.entry.url);
    return `${call.entry.method} ${u.host}${u.pathname}`;
  } catch {
    return `${call.entry.method} ${call.entry.url}`;
  }
}

function IdTable({ rows }: { rows: IdRow[] }) {
  return (
    <table class="dsi-table api-table">
      <thead>
        <tr>
          <th scope="col">In the request</th>
          <th scope="col">Cookie on the page</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.field}>
            <th scope="row" class="dsi-mono">
              {r.field}
              {r.sent && <span class="api-val">{idTail(r.sent)}</span>}
            </th>
            <td>
              <span class={`inline-check inline-check--${r.status}`}>
                <StatusIcon status={r.status} size={11} />
                <span>{r.text}</span>
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** "Asked for Hero banner, PDP recs · context PRODUCT 12345": what the call requested. */
function asked(call: ApiCall): string | null {
  const q = call.request;
  if (!q) return call.readable ? null : 'The request body was too long to read.';
  const parts: string[] = [];
  const names = [...q.names, ...q.groups.map((g) => `group ${g}`)];
  if (names.length) parts.push(`Asked for ${names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ')}`);
  if (q.pageType) parts.push(`context ${q.pageType}${q.pageData.length ? ` ${q.pageData.slice(0, 3).join(', ')}${q.pageData.length > 3 ? '…' : ''}` : ''}`);
  if (q.listed) parts.push(`${q.listed} listed item${q.listed === 1 ? '' : 's'}`);
  if (q.implicitPageview) parts.push('counts as a page view');
  return parts.join(' · ') || null;
}

function pretty(text: string | null): string {
  if (!text) return '';
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** An answer with its IDs masked: as JSON when it parses, else as text (an answer cut short). */
function prettyMasked(text: string, json: <T>(v: T) => T): string {
  try {
    return JSON.stringify(json(JSON.parse(text)), null, 2);
  } catch {
    return json(text);
  }
}

function ChooseCard({ call }: { call: ApiCall }) {
  const [open, setOpen] = useState(false);
  const mask = useMask();
  const what = asked(call);
  const choices = call.answer?.choices ?? [];
  const requestText = call.entry.body ? (call.entry.body.format === 'json' ? JSON.stringify(mask.json(call.entry.body.value), null, 2) : mask.text(call.entry.body.text)) : '';
  const size = (call.entry.body?.bytes ?? 0) + (call.answerBytes ?? 0);
  return (
    <section class="api-card" aria-label="Choose call">
      <div class="api-head">
        <div class="api-title-row">
          <span class="dsi-tag dsi-tag--api">choose</span>
          <span class="api-title">Choose</span>
          <CallStatus call={call} />
          <span class="api-time dsi-mono">{timing(call)}</span>
        </div>
        <span class="api-url dsi-mono">{endpoint(call)}</span>
        {what && <span class="api-asked">{what}</span>}
      </div>

      <div class="api-part">
        <h3 class="api-h">Identity sent</h3>
        <IdTable rows={call.idRows} />
      </div>

      <div class="api-part">
        <h3 class="api-h">Campaigns returned</h3>
        {choices.length ? (
          <table class="dsi-table api-table api-campaigns">
            <thead>
              <tr>
                <th scope="col">Campaign</th>
                <th scope="col">Type</th>
                <th scope="col">Returned</th>
              </tr>
            </thead>
            <tbody>
              {choices.map((c, i) => {
                const text = returnedText(c);
                return (
                  <tr key={`${c.name}:${i}`}>
                    <th scope="row">
                      {c.name || 'No name'}
                      {c.id && <span class="api-val">{c.id}</span>}
                    </th>
                    <td class="dsi-mono api-type">
                      <KindName choice={c} />
                    </td>
                    <td class={text === 'nothing' ? 'muted' : undefined}>{text}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p class="note">
            {call.answer
              ? 'Choose returned no campaigns.'
              : call.answerCut
                ? 'The answer was cut short in this log, so its campaigns can’t be read. Builds from 0.3.0 keep whole answers.'
                : call.status === null && !call.error
                  ? 'Waiting for the answer…'
                  : 'The answer isn’t in the log.'}
          </p>
        )}
        {(call.answer?.warnings ?? []).map((w) => (
          <p key={w} class="api-warn">
            DY warned: {w}
          </p>
        ))}
      </div>

      {call.cookieRows.length > 0 && (
        <div class="api-part">
          <h3 class="api-h">Cookies returned</h3>
          <table class="dsi-table api-table">
            <thead>
              <tr>
                <th scope="col">Cookie</th>
                <th scope="col">On the page after</th>
              </tr>
            </thead>
            <tbody>
              {call.cookieRows.map((r) => (
                <tr key={r.cookie.name}>
                  <th scope="row" class="dsi-mono">
                    {r.cookie.name}
                    {r.cookie.maxAge !== null && <span class="api-val">maxAge {lifeLabel(r.cookie.maxAge * 1000)}</span>}
                  </th>
                  <td>
                    <span class={`inline-check inline-check--${r.status}`}>
                      <StatusIcon status={r.status} size={11} />
                      <span>{r.text}</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div class="api-foot">
        <button type="button" class="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Show'} request and response
        </button>
        {size > 0 && <span class="api-size dsi-mono">{sizeLabel(size)}</span>}
      </div>
      {open && (
        <div class="api-raw">
          <h4 class="detail-label">Request</h4>
          <pre class="dsi-code">{requestText || 'No body was read.'}</pre>
          <h4 class="detail-label">Response</h4>
          <pre class="dsi-code">{call.answerText ? (mask.on ? prettyMasked(call.answerText, mask.json) : pretty(call.answerText)) : 'Not in the log.'}</pre>
          {call.answerText && call.answerBytes !== null && call.answerBytes > call.answerText.length && (
            <p class="note">The first {sizeLabel(call.answerText.length)} of {sizeLabel(call.answerBytes)}. The checks read all of it as it arrived.</p>
          )}
        </div>
      )}
    </section>
  );
}

function EngagementCard({ calls }: { calls: ApiCall[] }) {
  return (
    <section class="api-card" aria-label="Engagement calls">
      <div class="api-head api-head--row">
        <span class="api-title">Engagement</span>
        <span class="api-time dsi-mono">
          {calls.length} call{calls.length === 1 ? '' : 's'}
        </span>
      </div>
      {calls.map((call) => (
        <EngagementRows key={call.id} call={call} />
      ))}
    </section>
  );
}

function EngagementRows({ call }: { call: ApiCall }) {
  const [open, setOpen] = useState(false);
  const mask = useMask();
  const idIssue = call.idRows.find((r) => r.status === 'differs');
  const rows = call.engagementRows.length ? call.engagementRows : null;
  return (
    <div class="eng">
      {(rows ?? [null]).map((row, i) => (
        <div class="eng-row" key={i}>
          <div class="eng-line">
            <span class="dsi-tag dsi-tag--api">{row?.item.type ?? 'engagement'}</span>
            <span class="eng-target">{row ? (row.campaign ?? (row.status === 'ok' ? 'A Choose campaign' : 'Unknown campaign')) : 'Nothing reported'}</span>
            <CallStatus call={call} />
            <span class="api-time dsi-mono">{clock(call.t)}</span>
          </div>
          {row && (
            <span class={`inline-check inline-check--${row.status}`}>
              <StatusIcon status={row.status} size={11} />
              <span>{row.text}</span>
            </span>
          )}
        </div>
      ))}
      {idIssue && (
        <span class="inline-check inline-check--differs eng-ids">
          <StatusIcon status="differs" size={11} />
          <span>
            {idIssue.field}: {idIssue.text}
          </span>
        </span>
      )}
      <button type="button" class="link eng-raw-link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide' : 'Show'} request
      </button>
      {open && <pre class="dsi-code api-raw-one">{call.entry.body ? (call.entry.body.format === 'json' ? JSON.stringify(mask.json(call.entry.body.value), null, 2) : mask.text(call.entry.body.text)) : 'No body was read.'}</pre>}
    </div>
  );
}

function OtherCard({ call }: { call: ApiCall }) {
  return (
    <section class="api-card" aria-label="Other API call">
      <div class="api-head">
        <div class="api-title-row">
          <span class="dsi-tag dsi-tag--api">api</span>
          <span class="api-title">{call.entry.kind === 'collect-api' ? 'Collect' : 'API'}</span>
          <CallStatus call={call} />
          <span class="api-time dsi-mono">{timing(call)}</span>
        </div>
        <span class="api-url dsi-mono">{endpoint(call)}</span>
      </div>
    </section>
  );
}

/** Content a Choose on the customer's server picked: the decisions whose IDs the page held. */
function ServerCard({ choices }: { choices: ServerChoice[] }) {
  const n = choices.length;
  return (
    <section class="api-card" aria-label="Chosen on the server">
      <div class="api-head">
        <div class="api-title-row">
          <span class="dsi-tag dsi-tag--api">server</span>
          <span class="api-title">Chosen on the server</span>
          <span class="api-time dsi-mono">{clock(choices[0].t)}</span>
        </div>
        <span class="api-asked">
          The page held the IDs of {n === 1 ? 'a Choose decision' : `${n} Choose decisions`} that no Choose in the browser returned.
        </span>
      </div>
      <div class="eng">
        {choices.map((c) => {
          const skus = c.slots.map((x) => x.sku).filter((x): x is string => !!x);
          const where = [...c.where, ...c.answers.map((u) => `answer ${pathOf(u)}`)];
          return (
            <div class="eng-row" key={c.decision}>
              <div class="eng-line">
                <span class="dsi-tag dsi-tag--api">{c.slots.length ? 'recs' : 'custom code'}</span>
                <span class="eng-target">{c.variations.length ? `Variation ${c.variations.join(', ')}` : `Decision ${idTail(c.decision)}`}</span>
              </div>
              {c.slots.length > 0 && (
                <span class="srv-what">
                  {c.slots.length} product{c.slots.length === 1 ? '' : 's'}
                  {skus.length ? `: ${skus.slice(0, 6).join(', ')}${skus.length > 6 ? ` and ${skus.length - 6} more` : ''}` : ''}
                </span>
              )}
              {where.length > 0 && <span class="srv-where dsi-mono">{where.join(' · ')}</span>}
            </div>
          );
        })}
      </div>
      <p class="note srv-note">Read from the IDs’ shape: a decision ID names its variations, and a slot ID its product’s SKU.</p>
    </section>
  );
}

/** The TAM's clicks on content Choose picked, and whether a CLICK or SLOT_CLICK followed. */
function ClicksCard({ clicks }: { clicks: DyClick[] }) {
  return (
    <section class="api-card" aria-label="Your clicks on content Choose picked">
      <div class="api-head api-head--row">
        <span class="api-title">Your clicks on it</span>
        <span class="api-time dsi-mono">
          {clicks.length} click{clicks.length === 1 ? '' : 's'}
        </span>
      </div>
      <div class="eng">
        {clicks.map((c) => {
          const status = c.reported ? 'ok' : 'unknown';
          const text = c.reported
            ? `${c.reported.type} went out from the browser ${Math.max(0, Math.round(c.reported.call.t - c.t))} ms later`
            : c.server
              ? 'No CLICK or SLOT_CLICK from the browser: the customer’s server may report it'
              : 'No CLICK or SLOT_CLICK from the browser';
          return (
            <div class="eng-row" key={c.t}>
              <div class="eng-line">
                <span class="dsi-tag dsi-tag--api">click</span>
                <span class="eng-target">{c.opened ? `Opened ${c.opened}` : c.text ? `“${c.text}”` : 'A click'}</span>
                <span class="api-time dsi-mono">{clock(c.t)}</span>
              </div>
              <span class={`inline-check inline-check--${status}`}>
                <StatusIcon status={status} size={11} />
                <span>{text}</span>
              </span>
              {c.where && <span class="srv-where dsi-mono">{c.opened ? `a slot in ${c.where} named it` : c.where}</span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
