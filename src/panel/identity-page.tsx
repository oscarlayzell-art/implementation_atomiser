// The Identity page: _dyid against _dyid_server, and consent timing, from src/checks/identity.ts.

import { useMemo } from 'preact/hooks';
import { consentStory, COOKIES_UNREAD, identityReport, type IdCookie, type IdentityReport, type LocalCopy } from '../checks/identity.ts';
import type { LogEntry } from '../shared/log.ts';
import { lifeLabel, maskId } from '../shared/text.ts';
import { CheckResult, Led, MaskButton, PageHeader, Section, StatusIcon } from './parts.tsx';

export function IdentityPage(props: { log: LogEntry[]; report?: IdentityReport; masked: boolean; onMask: (masked: boolean) => void }) {
  const r = useMemo(() => props.report ?? identityReport(props.log), [props.report, props.log]);
  const { masked } = props;
  const show = (v: string) => (masked ? maskId(v) : v);
  const story = consentStory(r.consent.steps);
  const before = r.har ? 'set before the HAR began' : 'set before watching began';
  return (
    <>
      <PageHeader
        title="Identity"
        where={r.site ? `${r.site} · ${r.loads} page load${r.loads === 1 ? '' : 's'} ${r.har ? 'in this HAR' : 'watched'}` : null}
        aside={<MaskButton on={masked} onToggle={props.onMask} withText />}
      >
        How DY recognises this visitor, and whether the site's server keeps that ID alive.
      </PageHeader>

      {r.cookiesUnread && <p class="api-warn ids-unread">{COOKIES_UNREAD}</p>}

      <section class="block ids" aria-label="The two IDs">
        <IdCard name="_dyid" who={r.dyidBy ?? (r.dyid ? before : null)} cookie={r.dyid} local={r.local._dyid} now={r.now} show={show} />
        <Connector r={r} />
        <IdCard name="_dyid_server" who={r.dyidServerBy ?? (r.dyidServer ? before : null)} cookie={r.dyidServer} local={r.local._dyid_server} now={r.now} show={show} maxAge={lastMaxAge(r)} />
      </section>

      <Section title="_dyid_server checks">
        {r.before && (
          <p class="note ids-before">{`As it was before the visitor opted out at ${new Date(r.before.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}: the opt-out removed it.`}</p>
        )}
        <table class="dsi-table checks-table">
          <thead>
            <tr>
              <th scope="col">Check</th>
              <th scope="col">Result</th>
            </tr>
          </thead>
          <tbody>
            {r.checks.map((c) => (
              <tr key={c.id}>
                <th scope="row">{c.label}</th>
                <td>
                  <CheckResult c={c} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Consent">
        <div class="card consent">
          <div class="consent-head">
            <Led kind={!r.consent.used ? 'none' : r.consent.checks.some((c) => c.status === 'differs') ? 'differs' : 'ok'} />
            <span>{r.har ? 'A HAR can’t show active cookie consent' : r.consent.used ? 'Active cookie consent is in use' : "Active cookie consent isn't used on this site"}</span>
          </div>
          {r.har ? (
            <ul class="consent-checks">
              {r.consent.checks.map((c) => (
                <li key={c.id}>
                  <CheckResult c={c} />
                </li>
              ))}
            </ul>
          ) : r.consent.used ? (
            <>
              <span class="dsi-mono code-line">
                DY.userActiveConsent = {jsLike(r.consent.value)}
                {r.consent.by && !story && <span class="muted"> · {r.consent.by}</span>}
              </span>
              {story && <p class="consent-story">{story}</p>}
              <ul class="consent-checks">
                {r.consent.checks.map((c) => (
                  <li key={c.id}>
                    <CheckResult c={c} />
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p class="note">DY.userActiveConsent wasn't set on any page watched. Some sites don't use it.</p>
          )}
        </div>
      </Section>

      <Section title="Other DY storage">
        {r.storage.length ? (
          <table class="dsi-table storage">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Stored in</th>
                <th scope="col">Expires</th>
              </tr>
            </thead>
            <tbody>
              {r.storage.map((s) => (
                <tr key={`${s.where}:${s.name}`}>
                  <th scope="row" class="dsi-mono">
                    {s.name}
                  </th>
                  <td class="muted">{s.where}</td>
                  <td class="muted">{s.expires}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p class="note">{r.har ? 'No other DY cookies in this HAR.' : 'None seen yet.'}</p>
        )}
        {r.har && <p class="note">Local and session storage aren’t in a HAR.</p>}
      </Section>
    </>
  );
}

/** A value as it would be written in the page's script: { accepted: true }. */
export function jsLike(v: unknown): string {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const parts = Object.entries(v as Record<string, unknown>).map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${JSON.stringify(x)}`);
    const text = parts.length ? `{ ${parts.join(', ')} }` : '{}';
    return text.length > 80 ? `${text.slice(0, 77)}…` : text;
  }
  return JSON.stringify(v) ?? String(v);
}

function lastMaxAge(r: IdentityReport): number | undefined {
  return r.serverSets.filter((x) => !x.deleted && x.maxAge !== undefined).at(-1)?.maxAge;
}

function IdCard(props: { name: string; who: string | null; cookie: IdCookie | null; local?: LocalCopy; now: number; show: (v: string) => string; maxAge?: number }) {
  const { cookie, local } = props;
  if (!cookie) {
    return (
      <div class="card id-card id-card--missing">
        <div class="id-head">
          <span class="dsi-mono id-name">{props.name}</span>
        </div>
        <span class="muted">Not set as a cookie on this site</span>
        {local && (
          <span class="id-local">
            <StatusIcon status="unknown" size={12} />
            <span>
              In local storage{local.value !== null && <>: <span class="dsi-mono">{props.show(local.value)}</span></>}
            </span>
          </span>
        )}
      </div>
    );
  }
  const left = cookie.unknown ? 'Expiry not in the HAR' : cookie.expires === null ? 'Session cookie' : `${lifeLabel(cookie.expires - props.now)} left`;
  return (
    <div class="card id-card">
      <div class="id-head">
        <span class="dsi-mono id-name">{props.name}</span>
        {props.who && <span class="id-who">{props.who}</span>}
      </div>
      <span class="dsi-mono id-value">{props.show(cookie.value)}</span>
      <span class="id-life">
        {left}
        {props.maxAge !== undefined && ` · max-age ${props.maxAge}`}
      </span>
      {local && <LocalLine local={local} show={props.show} />}
    </div>
  );
}

/** DY's copy of the ID in local storage, against the cookie. */
function LocalLine({ local, show }: { local: LocalCopy; show: (v: string) => string }) {
  const status = local.same === null ? 'unknown' : local.same ? 'ok' : 'differs';
  return (
    <span class="id-local">
      <StatusIcon status={status} size={12} />
      <span>
        {local.same === true && 'Also in local storage, same value'}
        {local.same === false && (
          <>
            In local storage with another value: <span class="dsi-mono">{show(local.value!)}</span>
          </>
        )}
        {local.same === null && (local.value === null ? 'Also in local storage (reload with this build to compare values)' : 'Also in local storage')}
      </span>
    </span>
  );
}

function Connector({ r }: { r: IdentityReport }) {
  const [status, text] =
    r.match === null
      ? (['unknown', r.dyidServer ? 'No _dyid to compare with' : 'Nothing to compare yet'] as const)
      : r.match
        ? (['ok', 'Values match'] as const)
        : (['differs', 'Values differ'] as const);
  return (
    <div class={`connector connector--${status}`}>
      <span class="connector-line" aria-hidden="true" />
      <StatusIcon status={status} size={13} />
      <span>{text}</span>
    </div>
  );
}

