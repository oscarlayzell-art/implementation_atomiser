// The Errors and speed page: errors DY's code raised or logged, DY requests that failed or were
// blocked, how long DY's scripts and the first Choose took, and what DY kept to send again. No
// limits for slow loads yet: timings are shown, not judged. From src/checks/errors.ts.

import { FIX_CONSOLE, FIX_FAILED_REQUEST, type ErrorsReport, type LoadSpeed } from '../checks/errors.ts';
import { formatMs, sizeLabel } from '../shared/text.ts';
import { Capsule, CheckRow, CopyNote, PageHeader, Section, useMask } from './parts.tsx';
import { clock, pathOf } from './view.ts';

function ms(n: number | null): string {
  return n === null ? '—' : `${Math.round(n).toLocaleString('en-GB')} ms`;
}

/** Earlier page loads, one per row: a list rather than a table, so it fits a narrow panel. */
function SpeedList({ rows }: { rows: LoadSpeed[] }) {
  const files: Array<[string, string]> = [['api_dynamic.js', 'dynamic'], ['api_static.js', 'static']];
  return (
    <ul class="err-list speed-list">
      {rows.map((s) => (
        <li key={`${s.t}`} class="err">
          <div class="speed-head">
            <span class="speed-path" title={s.url}>
              {pathOf(s.url)}
            </span>
            <time class="muted speed-time">{clock(s.t)}</time>
          </div>
          <div class="speed-bits">
            {files.map(([f, name]) => {
              const x = s.scripts.find((y) => y.file === f);
              return (
                <span key={f} class="speed-bit">
                  <span class="muted">{name}</span> {!x ? '—' : x.cache === 'memory' ? 'from memory' : ms(x.ms)}
                </span>
              );
            })}
            <span class="speed-bit">
              <span class="muted">first Choose</span> {s.choose ? (s.choose.answered !== null ? formatMs(s.choose.answered) : 'no answer') : '—'}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ErrorsPage({ r }: { r: ErrorsReport }) {
  const mask = useMask();
  const here = (x: { load: number }) => r.current !== null && x.load === r.current;
  const errors = r.errors.filter(here);
  const failed = r.failed.filter(here);
  const earlierErrors = r.errors.filter((x) => !here(x));
  const earlierFailed = r.failed.filter((x) => !here(x));
  const count = errors.filter((x) => x.level === 'error').length + failed.length;
  // The capsule agrees with the checks: a CSP that blocks DY is broken before a request fails, and
  // "Nothing broken" needs the console, which a HAR doesn't hold.
  const cspBlocks = r.checks.some((c) => c.id === 'errors.csp' && c.status === 'differs');
  const consoleUnknown = r.checks.some((c) => c.id === 'errors.console' && c.status === 'unknown');
  const summary = r.current === null ? 'Not known yet' : count ? `${count} on this page` : cspBlocks ? 'Blocked by the CSP' : consoleUnknown ? 'No failed requests' : 'Nothing broken';
  const speed = r.speed.find((s) => s.load === r.current) ?? null;
  const url = r.current !== null ? r.loads[r.current]?.url ?? null : null;
  return (
    <>
      <PageHeader
        title="Errors and speed"
        where={url ? pathOf(url) : null}
        aside={<Capsule kind={r.current === null ? 'none' : count || cspBlocks ? 'differs' : 'ok'}>{summary}</Capsule>}
      >
        Errors from DY’s code, DY requests that failed or were blocked, and how long DY took on this page load.
      </PageHeader>

      <Section title="On this page load">
        <ul class="checks">
          {r.checks.map((c) => (
            <CheckRow key={c.id} c={c} />
          ))}
        </ul>
      </Section>

      {errors.length > 0 && (
        <Section title="Errors from DY’s code" aside={`${errors.length}`}>
          <ul class="err-list">
            {errors.map((e, i) => (
              <li key={`${e.t}:${i}`} class={`err err--${e.level}`}>
                <div class="err-head">
                  <span class={`dsi-tag ${e.level === 'error' ? 'dsi-tag--click' : ''}`}>{e.level === 'warn' ? 'warning' : e.source === 'console' ? 'console' : e.source === 'rejection' ? 'promise' : 'uncaught'}</span>
                  <time class="dsi-mono muted">{e.at !== null ? formatMs(e.at) : clock(e.t)}</time>
                  {e.file && <span class="dsi-mono muted">{e.file}</span>}
                </div>
                <p class="err-text dsi-mono">{mask.text(e.message)}</p>
                {e.byText && <p class="note">Found by DY’s name in the message: no DY script was on its stack.</p>}
                <CopyNote
                  c={{ label: e.level === 'warn' ? 'A warning from DY’s code' : 'An error from DY’s code', status: 'differs', detail: `${e.message}${e.file ? ` (in ${e.file})` : ''}`, fix: FIX_CONSOLE }}
                  evidence={{ t: e.t, url: url ?? '', what: e.source === 'console' ? `console.${e.level}` : e.source === 'rejection' ? 'Unhandled promise rejection' : 'Uncaught error' }}
                />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {failed.length > 0 && (
        <Section title="Failed or blocked requests" aside={`${failed.length}`}>
          <ul class="err-list">
            {failed.map((f, i) => (
              <li key={`${f.t}:${i}`} class="err">
                <div class="err-head">
                  <span class="dsi-tag">{f.how === 'csp' ? 'CSP' : f.how === 'blocked' ? 'blocked' : f.how === 'http' ? 'HTTP' : f.how === 'script' ? 'script' : 'network'}</span>
                  <time class="dsi-mono muted">{f.at !== null ? formatMs(f.at) : clock(f.t)}</time>
                  <span class="err-what">{f.what}</span>
                </div>
                <p class="err-text">{f.reason}</p>
                {f.url && <p class="dsi-mono muted err-url">{f.url}</p>}
                <CopyNote c={{ label: 'Every DY request went through', status: 'differs', detail: `${f.what}: ${f.reason}`, fix: FIX_FAILED_REQUEST }} evidence={{ t: f.t, url: f.url, what: f.what }} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {r.hidden > 0 && (
        <p class="note">
          Chrome hid the details of {r.hidden} {r.hidden === 1 ? 'error' : 'errors'} from scripts on other hosts loaded without crossorigin, DY’s usual way. They may or may not be DY’s.
        </p>
      )}

      <Section title="Speed" aside="no limits yet">
        {speed ? (
          <table class="dsi-table kv">
            <tbody>
              {speed.scripts.map((s) => (
                <tr key={s.file}>
                  <th scope="row" class="dsi-mono">
                    {s.file}
                  </th>
                  <td>
                    <span class="nw">{s.cache === 'memory' ? 'From the memory cache' : ms(s.ms)}</span>
                    {s.start !== null && s.cache !== 'memory' && <> <span class="muted nw">· started {formatMs(s.start)}</span></>}
                    {s.bytes ? <> <span class="muted nw">· {sizeLabel(s.bytes)}</span></> : null}
                    {s.cache === 'disk' && <> <span class="muted nw">· disk cache</span></>}
                  </td>
                </tr>
              ))}
              <tr>
                <th scope="row">First Choose</th>
                <td>
                  {speed.choose ? (
                    <>
                      <span class="nw">Answered {speed.choose.answered !== null ? formatMs(speed.choose.answered) : '—'}</span>{' '}
                      <span class="muted nw">· sent {formatMs(speed.choose.sent)}</span>
                      {speed.choose.answered !== null && <> <span class="muted nw">· took {ms(speed.choose.answered - speed.choose.sent)}</span></>}
                    </>
                  ) : (
                    <span class="muted">No Choose from the browser on this page load</span>
                  )}
                </td>
              </tr>
              <tr>
                <th scope="row">Page view</th>
                <td>{speed.pageView !== null ? `Sent ${formatMs(speed.pageView)}` : <span class="muted">Not sent yet</span>}</td>
              </tr>
            </tbody>
          </table>
        ) : (
          <p class="empty">Waiting for the page to load…</p>
        )}
        <p class="note">Times from the page load’s start. There are no limits for a slow load yet, so nothing here is judged.</p>
      </Section>

      {r.speed.length > 1 && (
        <Section title="Earlier page loads" aside="newest first">
          <SpeedList rows={r.speed} />
        </Section>
      )}

      <Section title="Kept to send again">
        {r.retry.length ? (
          <table class="dsi-table kv">
            <tbody>
              {r.retry.map((k) => (
                <tr key={k.name}>
                  <th scope="row" class="dsi-mono">
                    {k.name}
                  </th>
                  <td>
                    {k.items !== null ? `${k.items} ${k.items === 1 ? 'item' : 'items'}` : 'Present'} <span class="muted">· {sizeLabel(k.bytes)} in local storage</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p class="note">
            {r.retryWatched ? 'Nothing in _dyrc or _dybatch: DY had nothing waiting to send again.' : 'DY keeps engagements that failed to send in _dyrc and _dybatch. This build reads them from the next page load.'}
          </p>
        )}
      </Section>

      {(earlierErrors.length > 0 || earlierFailed.length > 0) && (
        <p class="note">
          Earlier in this tab:{' '}
          {[
            earlierErrors.length ? `${earlierErrors.length} ${earlierErrors.length === 1 ? 'error' : 'errors'} from DY’s code` : null,
            earlierFailed.length ? `${earlierFailed.length} failed or blocked ${earlierFailed.length === 1 ? 'request' : 'requests'}` : null,
          ].filter(Boolean).join(' and ')}
          . The Log keeps every one.
        </p>
      )}
    </>
  );
}
