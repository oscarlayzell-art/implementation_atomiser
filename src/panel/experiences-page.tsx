// The Experiences page: one row per campaign DY ran this visit, by name where DY's script gave one
// (DYO, from 0.7.0), this page first, with what to check across the visit; a campaign opens in
// place with its experience, variation, place, admin link and the pages it ran on. What DY stores
// of its selections (dyexps) and the visitor's control group bucket fold away. Built from
// src/checks/experiences.ts, laid out as the Experiences proposal on the canvas.

import { useContext, useMemo, useState } from 'preact/hooks';
import { experiencesReport, type CampaignOnPage, type CampaignStatus, type CampaignView, type ExperienceLoad, type ExperiencesReport, type StoredValue } from '../checks/experiences.ts';
import { ctxText } from '../checks/signals.ts';
import { campaignAdminUrl } from '../shared/dy.ts';
import type { LogEntry } from '../shared/log.ts';
import type { ShowOnPage, ShowOnPageResult, ToBackground } from '../shared/messages.ts';
import { hostOf, siteOf } from '../shared/site.ts';
import { CopyButton, ExternalIcon, Led, NoteBase, PageHeader, useFile, Waiting, type LedKind } from './parts.tsx';
import { clock, pathOf } from './view.ts';

type Scope = 'page' | 'type' | 'visit';

const RANK: Record<CampaignStatus, number> = { missing: 0, shown: 1, waiting: 2, control: 3, nothing: 4 };
const STATUS_LED: Record<CampaignStatus, LedKind> = { shown: 'ok', missing: 'differs', waiting: 'none', control: 'none', nothing: 'none' };

export function ExperiencesPage({ log, report, tabId }: { log: LogEntry[]; report?: ExperiencesReport; tabId?: number | null }) {
  const r = useMemo(() => report ?? experiencesReport(log), [report, log]);
  const [scope, setScope] = useState<Scope>('page');
  const [open, setOpen] = useState<string | null>(null);
  const here = r.pages[0] ?? null;
  const host = here?.url ? hostOf(here.url) : null;
  const opened = open ? r.campaigns.find((c) => c.key === open) ?? null : null;
  const inScope = (p: ExperienceLoad) => (scope === 'visit' ? true : scope === 'type' ? p.type === here?.type : p === here);
  const onIn = (c: CampaignView) => c.on.find((o) => inScope(o.page)) ?? c.on[0];
  // What needs a look first: a missing spot, then what showed, then the rest; by name within each.
  const listed = r.campaigns.filter((c) => c.on.some((o) => inScope(o.page))).sort((a, b) => RANK[onIn(a).status] - RANK[onIn(b).status] || a.name.localeCompare(b.name));
  const elsewhere = scope === 'page' ? r.campaigns.filter((c) => !c.on.some((o) => o.page === here)) : [];
  const typeLabel = here?.type ? `${here.type} pages` : 'Same type';
  return (
    <>
      <PageHeader title="Experiences" where={host ? siteOf(host) : null}>
        Campaigns DY ran this visit, by name, this page first.
      </PageHeader>

      <VisitCard r={r} />

      {opened ? (
        <CampaignDetail c={opened} tabId={tabId ?? null} onBack={() => setOpen(null)} />
      ) : r.campaigns.length ? (
        <>
          <section class="block exp-list" aria-label="Campaigns">
            <div class="block-head api-list-head">
              <h2>{scope === 'page' ? 'This page' : scope === 'type' ? typeLabel : 'Whole visit'}</h2>
              <span class="dsi-mono muted-2">{`${here?.type ?? 'no context'} · ${listed.length} campaign${listed.length === 1 ? '' : 's'}`}</span>
            </div>
            <div class="exp-scope" role="group" aria-label="Which campaigns">
              {(
                [
                  ['page', 'This page'],
                  ['type', here?.type ? `${here.type} pages` : 'Same type'],
                  ['visit', 'Whole visit'],
                ] as Array<[Scope, string]>
              ).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={scope === id} class={scope === id ? 'on' : undefined} onClick={() => setScope(id)}>
                  {label}
                </button>
              ))}
            </div>
            {listed.length ? (
              <div class="exp-rows">
                {listed.map((c) => (
                  <CampaignRow key={c.key} c={c} on={onIn(c)} tabId={tabId ?? null} onOpen={() => setOpen(c.key)} />
                ))}
              </div>
            ) : (
              <p class="note">{here?.full === false && !here.moved ? 'This page loaded before the panel started watching. Reload it to see its campaigns.' : 'DY ran no campaign here that this panel saw.'}</p>
            )}
          </section>
          {elsewhere.length > 0 && (
            <section class="block" aria-label="Elsewhere this visit">
              <div class="block-head api-list-head">
                <h2>Elsewhere this visit</h2>
                <span class="dsi-mono muted-2">not on this page</span>
              </div>
              <div class="api-list">
                {elsewhere.map((c) => (
                  <button key={c.key} type="button" class={`api-line exp-line api-line--${c.on[0]?.status === 'missing' ? 'differs' : 'ok'}`} onClick={() => setOpen(c.key)}>
                    <Led kind={STATUS_LED[c.on[0]?.status ?? 'shown']} />
                    <span class="api-line-text">
                      <span class="exp-line-name">{c.name}</span>
                    </span>
                    <span class="api-line-time dsi-mono">{typesOf(c)}</span>
                    <span class="api-line-time dsi-mono">{`${c.on.length} page${c.on.length === 1 ? '' : 's'}`}</span>
                    <Chevron />
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      ) : (
        here ? <p class="empty">No campaign from DY’s script or Choose on the pages watched yet.</p> : <Waiting>Waiting for the page to load…</Waiting>
      )}
    </>
  );
}

const typesOf = (c: CampaignView): string => [...new Set(c.on.map((o) => o.page.type ?? 'no context'))].join(' · ');

function Chevron() {
  return (
    <svg class="fold-chevron" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

function SourceChip({ c }: { c: CampaignView }) {
  const label = c.source === 'script' ? (c.recs ? 'recs' : 'script') : c.source === 'api' ? 'api' : 'server';
  return <span class={`exp-chip exp-chip--${label}`}>{label}</span>;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** What a campaign did on one page, in a few words. */
function statusText(c: CampaignView, o: CampaignOnPage): string {
  switch (o.status) {
    case 'missing':
      return `Ran, but its spot ${c.selector ?? ''} isn’t on the page`;
    case 'waiting':
      return 'Ran, not on the page yet: it may wait for a trigger, such as exit intent or scroll';
    case 'control':
      return 'Your variation is the control: the original page';
    case 'nothing':
      return 'Choose returned nothing for it';
    default: {
      const parts = [c.experience, o.variations.join(', ') || null, o.products ? plural(o.products, 'product') : null].filter(Boolean);
      return parts.length ? parts.join(' · ') : 'Shown';
    }
  }
}

function useShow(c: CampaignView, tabId: number | null): { can: boolean; state: string | null; show: () => void } {
  const [state, setState] = useState<string | null>(null);
  // Script campaigns by the selector DY places them at; API campaigns by what their decision put there.
  const what: ShowOnPage | null = c.selector ? { selector: c.selector, label: c.name } : c.decision ? { key: c.decision, label: c.name } : null;
  const can = tabId !== null && what !== null;
  const show = () => {
    if (tabId === null || !what) return;
    setState('Looking…');
    chrome.runtime
      .sendMessage<ToBackground, ShowOnPageResult>({ type: 'show-on-page', tabId, ...what })
      .then((res) => setState(res?.found ? null : 'Not on the page now'))
      .catch(() => setState('Not on the page now'));
  };
  return { can, state, show };
}

function LocateIcon() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </svg>
  );
}

function CampaignRow({ c, on, tabId, onOpen }: { c: CampaignView; on: CampaignOnPage; tabId: number | null; onOpen: () => void }) {
  const base = useContext(NoteBase);
  const { can, state, show } = useShow(c, tabId);
  const admin = base.sectionId && c.campaignId ? campaignAdminUrl(base.sectionId, c.campaignId) : null;
  return (
    <div class={`exp-row exp-row--${on.status}`}>
      <Led kind={STATUS_LED[on.status]} />
      <button type="button" class="exp-row-main" onClick={onOpen}>
        <span class="exp-row-head">
          <span class="exp-row-name">{c.name}</span>
          <SourceChip c={c} />
        </span>
        <span class="exp-row-sub">{state ?? statusText(c, on)}</span>
      </button>
      {can && (on.status === 'shown' || on.status === 'waiting') && (
        <button type="button" class="icon-btn exp-icon" aria-label={`Show ${c.name} on the page`} title="Show on page" onClick={show}>
          <LocateIcon />
        </button>
      )}
      {admin && (
        <a class="icon-btn exp-icon" href={admin} target="_blank" rel="noreferrer" aria-label={`Open ${c.name} in DY admin`} title="Open in DY admin">
          <ExternalIcon />
        </a>
      )}
    </div>
  );
}

/** The whole visit in one card: how many campaigns showed, and the checks that need every page. */
function VisitCard({ r }: { r: ExperiencesReport }) {
  const v = r.visit;
  const file = useFile();
  const facts: Array<{ label: string; st: 'ok' | 'differs' | 'unknown'; text: string }> = [];
  for (const c of v.missing.slice(0, 3)) facts.push({ label: 'Not shown', st: 'differs', text: `${c.name}: its spot ${c.selector ?? ''} isn’t on the page` });
  if (v.missing.length > 3) facts.push({ label: 'Not shown', st: 'differs', text: `${v.missing.length - 3} more ran without their spot on the page` });
  if (v.waiting.length) {
    const names = `${v.waiting.slice(0, 2).map((c) => c.name).join(', ')}${v.waiting.length > 2 ? ` and ${v.waiting.length - 2} more` : ''}`;
    facts.push({ label: 'Waiting', st: 'unknown', text: `${names} ran and ${v.waiting.length === 1 ? 'isn’t' : 'aren’t'} on the page yet. ${v.waiting.length === 1 ? 'It' : 'They'} may wait for a trigger, such as exit intent or scroll` });
  }
  const multi = r.campaigns.filter((c) => c.on.length > 1);
  if (v.varied.length) facts.push({ label: 'Variations', st: 'unknown', text: `${v.varied.map((c) => c.name).slice(0, 2).join(', ')}${v.varied.length > 2 ? ` and ${v.varied.length - 2} more` : ''} served another variation on a later page. Fine when the experience isn’t sticky` });
  else if (multi.length) facts.push({ label: 'Variations', st: 'ok', text: 'Each campaign kept one variation on every page' });
  if (v.recs.widgets) {
    if (v.recs.fallback.length) facts.push({ label: 'Recs', st: 'differs', text: `${v.recs.fallback.map((c) => c.name).slice(0, 2).join(', ')} fell back to the fallback strategy` });
    else facts.push({ label: 'Recs', st: 'ok', text: `${plural(v.recs.widgets, 'recommendation')}, none fell back` });
    if (v.recs.ctxDiffers.length) facts.push({ label: 'Recs', st: 'unknown', text: `${v.recs.ctxDiffers.map((c) => c.name).slice(0, 2).join(', ')} asked with other SKUs than the page’s context` });
  }
  if (v.clicks.total) facts.push({ label: 'Clicks', st: v.clicks.reported === v.clicks.total ? 'ok' : 'unknown', text: `${v.clicks.reported} of ${plural(v.clicks.total, 'click')} on API campaigns reported to DY (see API calls)` });
  if (r.campaigns.some((c) => c.source === 'script') && !r.named) {
    facts.push({ label: 'Names', st: 'unknown', text: file ? 'Names come from DY’s script while the panel watches. This file has IDs only' : 'Names come from DY’s script on the page. Reload the page to read them' });
  }
  if (r.bucket) facts.push({ label: 'Control', st: 'unknown', text: `Bucket ${r.bucket.bucket}, ${r.bucket.control ? 'the global control group (expect no personalisation)' : 'not the global control group'}${v.control ? `. ${plural(v.control, 'campaign')} gave you its control` : ''}` });
  const status: LedKind = v.missing.length || v.recs.fallback.length ? 'differs' : v.campaigns ? 'ok' : 'none';
  const headline = !v.campaigns ? 'No campaigns seen yet' : v.shown === v.campaigns ? `All ${plural(v.campaigns, 'campaign')} showed` : `${v.shown} of ${plural(v.campaigns, 'campaign')} showed on the page`;
  return (
    <section class="card site-card exp-visit" aria-label="Campaigns this visit">
      <div class="site-head">
        <Led kind={status} />
        <span class="dsi-label">This visit</span>
        <span class="site-count dsi-mono">{`${plural(r.pages.length, 'page')} · ${plural(v.campaigns, 'campaign')}`}</span>
      </div>
      <h2 class="site-title">{headline}</h2>
      {facts.length > 0 && (
        <dl class="site-facts api-facts exp-facts">
          {facts.map((f, i) => (
            <div key={i} class="site-fact">
              <dt>{f.label}</dt>
              <dd class={f.st === 'differs' ? 'differs-ink' : undefined}>
                <i class={`fact-dot fact-dot--${f.st}`} aria-label={f.st === 'ok' ? 'As expected' : f.st === 'differs' ? 'Differs' : 'Not known'} />
                <span>{f.text}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      <details class="fold">
        <summary>
          <Chevron />
          <span class="fold-title">What DY remembers about this visitor</span>
          <span class="fold-aside">dyexps · bucket</span>
        </summary>
        <div class="fold-body exp-remembers">
          <Bucket r={r} />
          <StoredBlock r={r} />
        </div>
      </details>
    </section>
  );
}

function CampaignDetail({ c, tabId, onBack }: { c: CampaignView; tabId: number | null; onBack: () => void }) {
  const base = useContext(NoteBase);
  const { can, state, show } = useShow(c, tabId);
  const now = c.on[0];
  const admin = base.sectionId && c.campaignId ? campaignAdminUrl(base.sectionId, c.campaignId) : null;
  const ids = [c.campaignId && `campaign ${c.campaignId}`, c.experiment && `experiment ${c.experiment}`, now?.variationKey && `variation ${now.variationKey}`].filter(Boolean).join(' · ');
  const keys = new Set(c.on.filter((o) => o.variationKey && o.status !== 'nothing').map((o) => o.variationKey));
  const checks: Array<{ st: 'ok' | 'differs' | 'unknown'; text: string }> = [];
  if (c.on.length > 1) checks.push(keys.size > 1 ? { st: 'unknown', text: `Served ${keys.size} variations over ${plural(c.on.length, 'page')}. Fine when the experience isn’t sticky` } : { st: 'ok', text: `Same variation on all ${plural(c.on.length, 'page')}` });
  if (c.recs && c.source === 'script') {
    const asked = c.on.filter((o) => o.recsCtx);
    const odd = asked.filter((o) => o.ctxDiffers);
    if (odd.length) checks.push({ st: 'unknown', text: `Asked with ${ctxText(odd[0].recsCtx)} on a page whose context was ${ctxText(odd[0].page.ctx)}` });
    else if (asked.length) checks.push({ st: 'ok', text: asked.some((o) => o.recsCtx?.type !== o.page.ctx?.type) ? `Asked with ${asked[0].recsCtx?.type} context, as its strategy needs` : 'Asked with the page’s own context' });
    const fell = c.on.filter((o) => o.fallback).length;
    if (asked.length) checks.push(fell ? { st: 'differs', text: `Fell back to its fallback strategy on ${plural(fell, 'page')}` } : { st: 'ok', text: 'No fallback' });
  }
  if (now?.status === 'missing') checks.push({ st: 'differs', text: `DY places it ${c.place ?? 'at'} ${c.selector ?? 'its selector'}, which isn’t on the page` });
  return (
    <section class="block exp-detail" aria-label={c.name}>
      <button type="button" class="link back api-back" onClick={onBack}>
        ‹ Back to the list
      </button>
      <div class="card exp-card">
        <div class="site-head">
          <Led kind={STATUS_LED[now?.status ?? 'shown']} />
          <span class="dsi-label">{now ? STATUS_LABEL[now.status] : ''}</span>
          <SourceChip c={c} />
        </div>
        <h2 class="exp-title">{c.name}</h2>
        <dl class="exp-kv">
          {c.experience && (
            <>
              <dt>Experience</dt>
              <dd>{c.experience}</dd>
            </>
          )}
          {now && (
            <>
              <dt>Variation</dt>
              <dd>
                {now.variations.join(', ') || '—'}
                {c.weight !== null && ` · ${c.weight}% of traffic`}
                {now.products ? ` · ${plural(now.products, 'product')}` : ''}
              </dd>
            </>
          )}
          {c.selector && (
            <>
              <dt>Placed</dt>
              <dd>
                {c.place ? `${c.place[0].toUpperCase()}${c.place.slice(1)} ` : 'At '}
                <span class="dsi-mono">{c.selector}</span>
              </dd>
            </>
          )}
          {ids && (
            <>
              <dt>IDs</dt>
              <dd class="dsi-mono exp-ids">{ids}</dd>
            </>
          )}
        </dl>
        {!c.named && <p class="note">{c.source === 'server' ? 'A Choose on the site’s server picked this: the page held its IDs, with no name.' : 'DY’s script reported this by ID only. Its name comes from DY’s script on the page, read while the panel watches live from 0.7.0.'}</p>}
        <div class="exp-actions">
          {can && (
            <button type="button" class="btn btn--primary" onClick={show}>
              <LocateIcon /> Show on page
            </button>
          )}
          {admin && (
            <a class="btn" href={admin} target="_blank" rel="noreferrer">
              Open in DY admin <ExternalIcon />
            </a>
          )}
        </div>
        {state && <p class="note">{state}</p>}
        {ids && <CopyButton class="link exp-copy" label="Copy IDs" text={() => `${c.name}: ${ids}`} />}
      </div>

      {checks.length > 0 && (
        <>
          <div class="block-head api-list-head">
            <h2>Checks</h2>
            <span class="dsi-mono muted-2">DY against DY</span>
          </div>
          <ul class="card exp-checks">
            {checks.map((x, i) => (
              <li key={i} class={`check check--line check--${x.st}`}>
                <i class={`fact-dot fact-dot--${x.st}`} aria-hidden="true" />
                <span>{x.text}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <div class="block-head api-list-head">
        <h2>Where it ran</h2>
        <span class="dsi-mono muted-2">{`${plural(c.on.length, 'page')} · ${typesOf(c)}`}</span>
      </div>
      <table class="dsi-table api-table exp-where">
        <thead>
          <tr>
            <th scope="col">Page</th>
            <th scope="col">What happened</th>
          </tr>
        </thead>
        <tbody>
          {c.on.map((o) => (
            <tr key={`${o.page.index}:${o.page.t}`}>
              <th scope="row" class="dsi-mono">
                {o.page.url ? pathOf(o.page.url) : 'Before a page load'}
                <span class="stored-sub">{`${o.page.type ?? 'no context'} · ${clock(o.page.t)}`}</span>
              </th>
              <td class={o.status === 'missing' ? 'differs-ink' : o.status === 'shown' ? undefined : 'muted'}>
                {STATUS_LABEL[o.status]}
                {o.products ? ` · ${plural(o.products, 'product')}` : ''}
                {o.impressions > 1 ? ` · ${o.impressions} impressions` : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const STATUS_LABEL: Record<CampaignStatus, string> = {
  shown: 'Shown',
  missing: 'Spot not on the page',
  waiting: 'Waiting for a trigger',
  control: 'Control',
  nothing: 'Nothing returned',
};

function StoredBlock({ r }: { r: ExperiencesReport }) {
  const file = useFile();
  return r.stored.length ? (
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
