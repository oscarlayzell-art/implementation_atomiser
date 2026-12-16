// "Spot something wrong" (0.8): Wrong? at the foot of the rail. The panel draws its own picture
// first, so it shows what the account manager saw; then pick mode: anything with reportAttrs (a
// check, a Go-live QA step, a fix, an answer on Home) lights up under the pointer, and a click
// reports it. The form asks what's wrong; Download pack saves one zip (src/checks/report-pack.ts).
// A pack dropped on the panel opens its log with ReportBanner: their note, then and now.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Reports } from '../checks/findings.ts';
import type { DashboardReport } from '../checks/dashboard.ts';
import type { QaReport } from '../checks/qa.ts';
import {
  changedChecks,
  checksOf,
  FILE_WORDS,
  HOW_KNOWN,
  messageText,
  nowOf,
  packName,
  PACK_FORMAT,
  qaOf,
  reportHtml,
  SHOULD_SAY,
  statusWord,
  type CheckAt,
  type PackSource,
  type ReportPack,
  type ReportTarget,
  type ShouldSay,
} from '../checks/report-pack.ts';
import { zip, type ZipFile } from '../shared/zip.ts';
import { readUsage, recentUsage, USAGE_KEY } from '../shared/usage.ts';
import { flushUsage } from './usage-trail.ts';
import { readLogMarks } from './log-marks.ts';
import { CopyButton, FileIcon, StatusIcon, type PageId } from './parts.tsx';
import { panelPicture, type PanelPicture } from './snapshot.ts';
import { pathOf } from './view.ts';

/** What the panel knows when a report is made. */
export interface ReportContext {
  page: PageId;
  pageLabel: string;
  site: string | null;
  url: string | null;
  version: string;
  /** log.json: the same text Download log saves. */
  logText: () => string;
  entries: number;
  loads: number;
  reports: Reports;
  dash: DashboardReport;
  qa: QaReport | null;
  /** A saved QA run on screen (no run going): kept in the pack as saved. */
  qaSaved: unknown;
  source: PackSource;
  /** The tab and window, for the picture of the site's page; null for a file. */
  tabId: number | null;
  windowId: number | null;
  triage: unknown;
}

export type ReportStage =
  | { step: 'pick'; shot: PanelPicture | null; options: ReportTarget[] }
  | { step: 'form'; shot: PanelPicture | null; options: ReportTarget[]; target: ReportTarget }
  | { step: 'done'; fileName: string; bytes: number; message: string; siteShot: 'saved' | 'refused' | null };

const NAME_KEY = 'ia:report-name';

/** The element's reportAttrs, read back. */
function targetOf(el: Element): ReportTarget {
  const d = (el as HTMLElement).dataset;
  const t = Number(d.reportT);
  return {
    kind: (d.reportKind as ReportTarget['kind']) ?? 'check',
    id: d.reportId ?? null,
    label: d.reportLabel ?? '',
    status: d.reportStatus ?? null,
    detail: d.reportDetail ?? null,
    fix: d.reportFix ?? null,
    load: d.reportUrl && Number.isFinite(t) ? { url: d.reportUrl, t } : null,
  };
}

const keyOf = (t: ReportTarget) => `${t.kind}|${t.id ?? ''}|${t.label}|${t.detail ?? ''}`;

/** Everything on the page that can be reported, once each, in page order. */
/** Elements on screen: other tabs' panels, kept hidden for when you go back, don't count. */
function onScreen<T extends Element = HTMLElement>(selector: string): T[] {
  return Array.from(document.querySelectorAll<T>(selector)).filter((el) => !el.closest('.tab-view--kept'));
}

function optionsOnPage(): ReportTarget[] {
  const seen = new Set<string>();
  const out: ReportTarget[] = [];
  for (const el of onScreen<Element>('main [data-report-id]')) {
    const t = targetOf(el);
    const k = keyOf(t);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

export function wholePage(label: string): ReportTarget {
  return { kind: 'page', id: null, label: `The ${label} page as a whole`, status: null, detail: null, fix: null, load: null };
}

/** The report's steps. start() draws the picture before anything on screen changes. Going to another page ends it. */
export function useReportFlow(page: PageId) {
  const [stage, setStage] = useState<ReportStage | null>(null);
  const busy = useRef(false);
  const shownPage = useRef(page);
  // Where the page was scrolled to, to go back there after the form.
  const scrolled = useRef(0);
  useEffect(() => {
    if (shownPage.current === page) return;
    shownPage.current = page;
    setStage(null);
  }, [page]);
  return {
    stage,
    async start(): Promise<void> {
      if (busy.current) return;
      busy.current = true;
      document.documentElement.classList.add('report-shooting');
      scrolled.current = window.scrollY;
      try {
        const shot = await panelPicture().catch(() => null);
        setStage({ step: 'pick', shot, options: optionsOnPage() });
      } finally {
        document.documentElement.classList.remove('report-shooting');
        busy.current = false;
      }
    },
    pick(target: ReportTarget): void {
      setStage((s) => (s && s.step === 'pick' ? { ...s, step: 'form', target } : s));
    },
    retarget(target: ReportTarget): void {
      setStage((s) => (s && s.step === 'form' ? { ...s, target } : s));
    },
    done(d: Extract<ReportStage, { step: 'done' }>): void {
      setStage(d);
    },
    cancel(): void {
      setStage((s) => {
        if (s && s.step !== 'pick') requestAnimationFrame(() => window.scrollTo(0, scrolled.current));
        return null;
      });
    },
  };
}

export type ReportFlow = ReturnType<typeof useReportFlow>;

function WrongIcon({ size = 16 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M4 5h16v11H10l-6 4V5z" />
      <path d="M12 8v3.5M12 13.8v.01" />
    </svg>
  );
}

export { WrongIcon };

/**
 * Pick mode: the bar at the top of the page, and the clicks. A click on anything reportable picks
 * it; other clicks in the page do nothing, so nothing opens or closes under the picture. The rail
 * still works: going to another page ends the report. Escape cancels.
 */
export function PickBar(props: { pageLabel: string; onPick: (t: ReportTarget) => void; onCancel: () => void }) {
  const handlers = useRef(props);
  handlers.current = props;
  useEffect(() => {
    const click = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el || el.closest('.pick-bar') || el.closest('nav.rail')) return;
      if (!el.closest('main')) return;
      e.preventDefault();
      e.stopPropagation();
      const hit = el.closest('[data-report-id]');
      if (hit) handlers.current.onPick(targetOf(hit));
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handlers.current.onCancel();
    };
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', key);
    };
  }, []);
  return (
    <section class="pick-bar" role="status">
      <span class="pick-bar-icon">
        <WrongIcon />
      </span>
      <span class="pick-bar-text">
        <span class="pick-bar-title">Click what looks wrong</span>
        <span class="pick-bar-sub">
          A check, a step, a fix or an answer.{' '}
          <button type="button" class="link" onClick={() => props.onPick(wholePage(props.pageLabel))}>
            Or report the whole page
          </button>
        </span>
      </span>
      <button type="button" class="btn btn--small pick-bar-cancel" onClick={props.onCancel}>
        Cancel
      </button>
    </section>
  );
}

function Thumb({ shot }: { shot: PanelPicture | null }) {
  const url = useMemo(() => (shot ? URL.createObjectURL(shot.png) : null), [shot]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  if (!url) return <span class="report-thumb report-thumb--none" aria-hidden="true" />;
  return <img class="report-thumb" src={url} alt="" />;
}

function Tick({ on, locked }: { on: boolean; locked?: boolean }) {
  return (
    <span class={`report-tick${on ? ' is-on' : ''}${locked ? ' is-locked' : ''}`} aria-hidden="true">
      {on && (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      )}
    </span>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

function StatusLine({ t }: { t: ReportTarget }) {
  const s = t.status;
  const icon = s === 'ok' || s === 'differs' || s === 'unknown' || s === 'na' ? s : s === 'missed' ? 'differs' : s === 'todo' ? 'unknown' : null;
  return (
    <span class={`report-about-label report-about-label--${icon ?? 'none'}`}>
      {icon && <StatusIcon status={icon} />}
      <span>{t.label}</span>
    </span>
  );
}

export interface ReportFormValue {
  text: string;
  shouldSay: ShouldSay | null;
  how: string[];
  by: string;
  qa: boolean;
  site: boolean;
}

/** The form: what's wrong (needed), what it should say and how they know (taps), what goes in the pack. */
export function ReportForm(props: {
  ctx: ReportContext;
  stage: Extract<ReportStage, { step: 'form' }>;
  onChange: (t: ReportTarget) => void;
  onCancel: () => void;
  onDone: (d: Extract<ReportStage, { step: 'done' }>) => void;
}) {
  useEffect(() => window.scrollTo(0, 0), []);
  const { ctx, stage } = props;
  const target = stage.target;
  const [text, setText] = useState('');
  const [shouldSay, setShouldSay] = useState<ShouldSay | null>(null);
  const [how, setHow] = useState<string[]>([]);
  const [by, setBy] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  const [qa, setQa] = useState(true);
  const [site, setSite] = useState(false);
  const [changing, setChanging] = useState(false);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState('');
  const note = useRef<HTMLTextAreaElement>(null);
  useEffect(() => note.current?.focus(), []);
  const whole = wholePage(ctx.pageLabel);
  const choices = [whole, ...stage.options];
  const checksCount = useMemo(() => checksOf(ctx.reports).length, [ctx.reports]);
  const canSite = ctx.tabId !== null && ctx.windowId !== null;
  const where = target.load ? pathOf(target.load.url) : ctx.url ? pathOf(ctx.url) : null;

  async function download(): Promise<void> {
    if (!text.trim() || working) return;
    setWorking(true);
    setFailed('');
    try {
      localStorage.setItem(NAME_KEY, by.trim());
      const made = await makePack(ctx, { text, shouldSay, how, by, qa, site }, target, stage.shot);
      props.onDone({ step: 'done', ...made });
    } catch {
      setFailed('Couldn’t make the pack. Try again, or use Download log on the Log page and send that with your note.');
      setWorking(false);
    }
  }

  return (
    <section class="report" aria-label="Spot something wrong">
      <header class="page-header">
        <span class="where">Report for the Atomiser team</span>
        <div class="title-row">
          <h1>Spot something wrong?</h1>
          <button type="button" class="icon-btn report-close" aria-label="Cancel the report" onClick={props.onCancel}>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <p class="lead">Say what the Atomiser got wrong and what you know is true. You get one file to send.</p>
      </header>

      <div class="report-field">
        <span class="dsi-label">About</span>
        <div class="report-about">
          <span class="report-about-body">
            <StatusLine t={target} />
            {target.detail && <span class="report-about-detail">{target.detail}</span>}
            <span class="report-about-where dsi-mono">{[ctx.pageLabel, where, target.load ? clock(target.load.t) : null].filter(Boolean).join(' · ')}</span>
          </span>
          {!changing && (
            <button type="button" class="btn btn--small" onClick={() => setChanging(true)}>
              Change
            </button>
          )}
        </div>
        {changing && (
          <select
            class="report-select"
            aria-label="What looks wrong"
            value={String(choices.findIndex((c) => keyOf(c) === keyOf(target)))}
            onChange={(e) => {
              const c = choices[Number((e.target as HTMLSelectElement).value)];
              if (c) props.onChange(c);
              setChanging(false);
            }}
          >
            {choices.map((c, i) => (
              <option key={i} value={String(i)}>
                {c.kind === 'page' ? c.label : `${statusWord(c.status) ?? ''}${c.status ? ': ' : ''}${c.label}`}
              </option>
            ))}
          </select>
        )}
      </div>

      <label class="report-field">
        <span class="dsi-label">What’s wrong?</span>
        <textarea
          ref={note}
          class="report-note"
          rows={4}
          placeholder="What the Atomiser said, and what you know is true"
          value={text}
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        />
      </label>

      {target.kind !== 'page' && (
        <div class="report-field">
          <span class="dsi-label" id="report-should">It should say</span>
          <div class="report-chips" role="group" aria-labelledby="report-should">
            {SHOULD_SAY.map((o) => (
              <button
                type="button"
                key={o.id}
                class="report-chip"
                aria-pressed={shouldSay === o.id}
                onClick={() => setShouldSay(shouldSay === o.id ? null : o.id)}
              >
                {o.id !== 'not-sure' && <StatusIcon status={o.id} size={11} />}
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div class="report-field">
        <span class="dsi-label" id="report-how">How do you know?</span>
        <div class="report-chips" role="group" aria-labelledby="report-how">
          {HOW_KNOWN.map((h) => (
            <button type="button" key={h} class="report-chip" aria-pressed={how.includes(h)} onClick={() => setHow(how.includes(h) ? how.filter((x) => x !== h) : [...how, h])}>
              {h}
            </button>
          ))}
        </div>
      </div>

      <div class="report-field">
        <span class="dsi-label">In the pack</span>
        <ul class="report-pack">
          <li>
            <Tick on locked />
            <span class="report-pack-body">
              <span class="report-pack-title">Picture of the Atomiser</span>
              <span class="report-pack-sub">
                {stage.shot ? `The ${ctx.pageLabel} page as you saw it, top to bottom${stage.shot.cut ? ' (cut short: it’s very long)' : ''}` : 'The panel couldn’t draw its picture this time'}
              </span>
            </span>
            <Thumb shot={stage.shot} />
          </li>
          <li>
            <Tick on locked />
            <span class="report-pack-body">
              <span class="report-pack-title">{ctx.source.kind === 'tab' ? 'This tab’s log' : 'The opened file’s log'}</span>
              <span class="report-pack-sub">
                {plural(ctx.entries, 'entry', 'entries')} over {plural(ctx.loads, 'page load')}, the same file Download log saves
              </span>
            </span>
            <span class="report-pack-always dsi-mono">always</span>
          </li>
          <li>
            <Tick on locked />
            <span class="report-pack-body">
              <span class="report-pack-title">What every check said</span>
              <span class="report-pack-sub">{plural(checksCount, 'check')}, your marks, the build and the browser</span>
            </span>
            <span class="report-pack-always dsi-mono">always</span>
          </li>
          {(ctx.qa || ctx.qaSaved) && (
            <li>
              <label class="report-pack-label">
                <input type="checkbox" class="report-pack-input" checked={qa} onChange={(e) => setQa((e.target as HTMLInputElement).checked)} />
                <Tick on={qa} />
                <span class="report-pack-body">
                  <span class="report-pack-title">Go-live QA run</span>
                  <span class="report-pack-sub">
                    {ctx.qa ? `Running since ${clock(ctx.qa.since)}, ${ctx.qa.done} of ${ctx.qa.total} steps seen pass` : 'The saved run on screen, as it was kept'}
                  </span>
                </span>
              </label>
            </li>
          )}
          {canSite && (
            <li>
              <label class="report-pack-label">
                <input type="checkbox" class="report-pack-input" checked={site} onChange={(e) => setSite((e.target as HTMLInputElement).checked)} />
                <Tick on={site} />
                <span class="report-pack-body">
                  <span class="report-pack-title">Picture of the site’s page</span>
                  <span class="report-pack-sub">Off: it can show a shopper’s name, address or basket</span>
                </span>
              </label>
            </li>
          )}
        </ul>
        <span class="note">Never in the pack: your test login. IDs in the log aren’t masked, so they can be found in DY’s API logs.</span>
      </div>

      <label class="report-field">
        <span class="dsi-label">
          Your name <span class="report-optional">(optional)</span>
        </span>
        <input type="text" class="report-name" value={by} autocomplete="name" onInput={(e) => setBy((e.target as HTMLInputElement).value)} />
        <span class="note">Kept in this browser for next time.</span>
      </label>

      {failed && (
        <p class="note report-failed" role="alert">
          {failed}
        </p>
      )}
      <div class="report-actions">
        <button type="button" class="btn btn--primary" disabled={!text.trim() || working} onClick={() => void download()}>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5" />
            <path d="M5 19h14" />
          </svg>
          {working ? 'Making the pack…' : 'Download pack'}
        </button>
        <button type="button" class="btn" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

/** After the download: the file, and the message to send with it. */
export function ReportDone(props: { stage: Extract<ReportStage, { step: 'done' }>; pageLabel: string; onBack: () => void }) {
  const { stage } = props;
  useEffect(() => window.scrollTo(0, 0), []);
  return (
    <section class="report" aria-label="Pack saved">
      <header class="page-header">
        <span class="where">Report for the Atomiser team</span>
        <div class="title-row">
          <h1 class="report-saved">
            <span class="report-saved-mark" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            </span>
            Pack saved
          </h1>
        </div>
      </header>
      <div class="report-file">
        <span class="report-file-icon">
          <FileIcon size={17} />
        </span>
        <span class="report-file-body">
          <span class="dsi-mono report-file-name">{stage.fileName}</span>
          <span class="note">{sizeOf(stage.bytes)} · in your Downloads folder</span>
        </span>
      </div>
      {stage.siteShot === 'refused' && <p class="note">Chrome didn’t allow a picture of the site’s page, so the pack has the rest without it.</p>}
      <p class="lead">Send it to the Atomiser team by Slack or email. The message says what it’s about, so they can start before they open the pack.</p>
      <div class="report-field">
        <span class="dsi-label">Message to send with it</span>
        <pre class="report-message">{stage.message}</pre>
      </div>
      <div class="report-actions">
        <CopyButton class="btn btn--primary" label="Copy message" title="Copy the message, to paste beside the pack" text={() => stage.message} />
        <button type="button" class="btn" onClick={props.onBack}>
          Back to {props.pageLabel}
        </button>
      </div>
    </section>
  );
}

function clock(t: number): string {
  const d = new Date(t);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

function sizeOf(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 10) return `${Math.round(mb)} MB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function browserFacts(): Promise<{ chrome: string | null; os: string | null }> {
  const ua = (navigator as Navigator & { userAgentData?: { getHighEntropyValues(h: string[]): Promise<Record<string, unknown>> } }).userAgentData;
  try {
    if (ua) {
      const v = await ua.getHighEntropyValues(['fullVersionList', 'platform', 'platformVersion']);
      const list = (v.fullVersionList as Array<{ brand: string; version: string }> | undefined) ?? [];
      const chrome = list.find((b) => /chrom/i.test(b.brand) && !/not/i.test(b.brand))?.version ?? null;
      const platform = typeof v.platform === 'string' ? v.platform : null;
      const pv = typeof v.platformVersion === 'string' ? v.platformVersion : '';
      return { chrome, os: platform ? `${platform}${pv ? ` ${pv}` : ''}` : null };
    }
  } catch {
    // fall back to the user agent
  }
  const m = /Chrome\/([\d.]+)/.exec(navigator.userAgent);
  return { chrome: m?.[1] ?? null, os: null };
}

const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Build the pack, save it to Downloads, and say what was saved. */
async function makePack(ctx: ReportContext, f: ReportFormValue, target: ReportTarget, shot: PanelPicture | null): Promise<Omit<Extract<ReportStage, { step: 'done' }>, 'step'>> {
  const madeAt = new Date();
  const enc = new TextEncoder();
  let siteShot: 'saved' | 'refused' | null = null;
  let sitePng: Uint8Array | null = null;
  if (f.site && ctx.windowId !== null) {
    try {
      const url = await chrome.tabs.captureVisibleTab(ctx.windowId, { format: 'png' });
      sitePng = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
      siteShot = 'saved';
    } catch {
      siteShot = 'refused';
    }
  }
  const panelPng = shot ? await bytesOf(shot.png) : null;
  const files = ['report.html', ...(panelPng ? ['atomiser.png'] : []), 'log.json', 'checks.json', ...(sitePng ? ['site.png'] : [])];
  const facts = await browserFacts();
  let source = ctx.source;
  if (source.kind === 'tab' && ctx.tabId !== null) {
    const tab = await chrome.tabs.get(ctx.tabId).catch(() => null);
    source = { ...source, incognito: tab ? tab.incognito : null };
  }
  const pack: ReportPack = {
    format: PACK_FORMAT,
    made: madeAt.toISOString(),
    tool: { name: 'Implementation Atomiser', version: ctx.version },
    by: f.by.trim() || null,
    note: { text: f.text.trim(), shouldSay: target.kind === 'page' ? null : f.shouldSay, how: f.how },
    target,
    where: { site: ctx.site, url: ctx.url, panelPage: ctx.page, panelPageLabel: ctx.pageLabel, source },
    browser: {
      chrome: facts.chrome,
      os: facts.os,
      language: navigator.language,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      panelWidth: document.documentElement.clientWidth,
      scale: window.devicePixelRatio || 1,
    },
    dy: { sectionId: ctx.dash.sectionId, region: ctx.dash.region, setup: ctx.dash.setup || null, pageType: ctx.dash.type },
    checks: checksOf(ctx.reports),
    qa: f.qa ? qaOf(ctx.qa) : null,
    ...(f.qa && !ctx.qa && ctx.qaSaved ? { qaSaved: ctx.qaSaved } : {}),
    marks: { apiLogs: readLogMarks(), triage: ctx.triage },
    picture: shot ? { width: shot.width, height: shot.height, cut: shot.cut } : null,
    files,
  };
  const fileName = packName(ctx.site, madeAt);
  const html = reportHtml(pack, panelPng ? `data:image/png;base64,${toBase64(panelPng)}` : null);
  // The last 30 minutes of the usage trail: how the panel was used just before (0.7.40).
  let usage: unknown[] = [];
  try {
    await flushUsage();
    usage = recentUsage(readUsage((await chrome.storage.local.get(USAGE_KEY))[USAGE_KEY]), madeAt.getTime()).map((e) => (e.s ? { ...e, s: `Site ${e.s}` } : e));
  } catch {
    usage = [];
  }
  const entries: ZipFile[] = [
    { name: 'report.html', data: enc.encode(html), date: madeAt },
    ...(usage.length ? [{ name: 'usage.json', data: enc.encode(JSON.stringify({ note: 'The panel used in the 30 minutes before this pack. Sites are numbered, never named.', events: usage }, null, 1)), date: madeAt }] : []),
    ...(panelPng ? [{ name: 'atomiser.png', data: panelPng, store: true, date: madeAt }] : []),
    { name: 'log.json', data: enc.encode(ctx.logText()), date: madeAt },
    { name: 'checks.json', data: enc.encode(JSON.stringify(pack, null, 2)), date: madeAt },
    ...(sitePng ? [{ name: 'site.png', data: sitePng, store: true, date: madeAt }] : []),
  ];
  const bytes = await zip(entries);
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return { fileName, bytes: bytes.length, message: messageText(pack, fileName), siteShot };
}

export { FILE_WORDS };

// ---- A pack, opened -------------------------------------------------------------------------------

/** The banner over a report pack: whose, their note, and what this build says now. */
export function ReportBanner(props: {
  pack: ReportPack;
  version: string;
  /** The reported item as this build reads the same log: a status, or null when it can't be found. */
  now: { status: string; detail: string } | null;
  changed: Array<{ then: CheckAt; now: CheckAt | null }>;
  onClose: () => void;
  onShow: () => void;
}) {
  const { pack } = props;
  const [open, setOpen] = useState(false);
  const t = pack.target;
  const said = statusWord(t.status);
  const should = pack.note.shouldSay && pack.note.shouldSay !== 'not-sure' ? statusWord(pack.note.shouldSay) : null;
  const nowWord = props.now ? statusWord(props.now.status) : null;
  const agrees = !!props.now && !!pack.note.shouldSay && pack.note.shouldSay !== 'not-sure' && props.now.status === pack.note.shouldSay;
  const others = props.changed.filter((c) => !(c.then.id === t.id && c.then.label === t.label));
  return (
    <section class="report-banner" aria-label="Opened report pack">
      <div class="report-banner-top">
        <FileIcon size={16} />
        <span class="report-banner-who">{pack.by ? `Report from ${pack.by}` : 'Report pack'}</span>
        <button type="button" class="btn btn--small report-banner-close" onClick={props.onClose}>
          Close
        </button>
      </div>
      <span class="report-banner-meta dsi-mono">
        {[pack.where.site, new Date(pack.made).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), `made with ${pack.tool.version}`, pack.where.panelPageLabel].filter(Boolean).join(' · ')}
      </span>
      <span class="report-banner-about">
        {t.kind === 'page' ? t.label : <button type="button" class="link" onClick={props.onShow}>{t.label}</button>}
      </span>
      <span class="report-banner-note">“{pack.note.text}”</span>
      {pack.note.how.length > 0 && <span class="report-banner-how">How they know: {pack.note.how.join(', ')}</span>}
      {said && (
        <div class="report-then-now">
          <span class="report-tn">
            <span class="report-tn-label">Then, in {pack.tool.version}</span>
            <span class={`report-pill report-pill--${tone(t.status)}`}>{said}</span>
          </span>
          <svg class="report-tn-arrow" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
          <span class="report-tn">
            <span class="report-tn-label">Now, in {props.version}</span>
            {nowWord ? <span class={`report-pill report-pill--${tone(props.now!.status)}`}>{nowWord}</span> : <span class="report-pill report-pill--other">Not found</span>}
          </span>
        </div>
      )}
      <span class="report-banner-how">
        {should ? `They said it should be ${should}${props.now ? (agrees ? ', and this build agrees.' : ', and this build still doesn’t say so.') : '.'}` : null}
        {others.length > 0 && (
          <>
            {' '}
            {others.length === 1 ? '1 other check says something different now.' : `${others.length} other checks say something different now.`}{' '}
            <button type="button" class="link" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Hide them' : 'Show them'}
            </button>
          </>
        )}
      </span>
      {open && others.length > 0 && (
        <ul class="report-changed">
          {others.slice(0, 40).map((c, i) => (
            <li key={i}>
              <span class="report-changed-label">{c.then.label}</span>
              <span class="report-changed-was dsi-mono">
                {statusWord(c.then.status)} → {c.now ? statusWord(c.now.status) : 'not made now'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function tone(status: string | null): 'ok' | 'differs' | 'other' {
  return status === 'ok' ? 'ok' : status === 'differs' || status === 'missed' ? 'differs' : 'other';
}

/** Outline the reported item once its page is on screen, and bring it into view. */
export function useReportedMark(pack: ReportPack | undefined, page: PageId, tick = 0): void {
  useEffect(() => {
    if (!pack || pack.target.kind === 'page' || page !== pack.where.panelPage) return;
    const id = pack.target.id;
    if (!id) return;
    let tries = 0;
    let timer = 0;
    const t = pack.target;
    const sameLoad = (e: HTMLElement) => !!t.load && e.dataset.reportUrl === t.load.url && Number(e.dataset.reportT) === t.load.t;
    const mark = () => {
      const all = onScreen('main [data-report-id]').filter((el) => el.dataset.reportId === id);
      // The same item on the same load; a pack without a load goes by its words.
      const exact = t.load ? all.find((e) => e.dataset.reportLabel === t.label && sameLoad(e)) : all.find((e) => e.dataset.reportLabel === t.label && e.dataset.reportDetail === (t.detail ?? undefined));
      if (!exact && tries === 0) {
        // Inside something folded, such as an event's properties: unfold what holds it, once.
        const holders = onScreen('main [data-report-holds]').filter((h) => (h.dataset.reportHolds ?? '').split('\n').includes(t.label));
        const holder = holders.find(sameLoad) ?? (t.load ? undefined : holders[0]);
        holder?.querySelector<HTMLElement>('[aria-expanded="false"]')?.click();
      }
      if (!exact && tries++ < 10) {
        timer = window.setTimeout(mark, 150);
        return;
      }
      const el = exact ?? all.find((e) => e.dataset.reportLabel === t.label && e.dataset.reportDetail === (t.detail ?? undefined)) ?? all.find((e) => e.dataset.reportLabel === t.label) ?? all[0];
      if (!el) return;
      document.querySelectorAll('.reported').forEach((x) => x.classList.remove('reported'));
      el.classList.add('reported');
      const details = el.querySelector('details');
      if (details) details.open = true;
      el.scrollIntoView({ block: 'center' });
    };
    timer = window.setTimeout(mark, 50);
    return () => window.clearTimeout(timer);
  }, [pack, page, tick]);
}

/** What this build says now about the reported item, on the pack's own log. */
export function nowStatus(pack: ReportPack, checks: CheckAt[], qa: QaReport | null): { status: string; detail: string } | null {
  const t = pack.target;
  if (t.kind === 'step' && t.id?.startsWith('qa.')) {
    const s = qa?.steps.find((x) => `qa.${x.id}` === t.id);
    return s ? { status: s.status, detail: s.text } : null;
  }
  if (t.kind !== 'check') return null;
  const c = nowOf(t, pack.checks, checks);
  return c ? { status: c.status, detail: c.detail } : null;
}

export { changedChecks };

const PAGE_LABELS: Record<PageId, string> = {
  accounts: 'My accounts', home: 'Home', qa: 'Go-live QA', setup: 'Setup', context: 'Context', events: 'Events', api: 'API calls',
  experiences: 'Experiences', identity: 'Identity', errors: 'Errors', log: 'Log', usage: 'Usage',
};

export const pageLabelOf = (p: PageId): string => PAGE_LABELS[p] ?? p;

/** The report in a page's main: the pick bar on top of the page, or the form or the done card in its place. */
export function ReportLayer({ flow, ctx, page }: { flow: ReportFlow; ctx: () => ReportContext; page: PageId }) {
  const st = flow.stage;
  if (!st) return null;
  if (st.step === 'pick') return <PickBar pageLabel={pageLabelOf(page)} onPick={flow.pick} onCancel={flow.cancel} />;
  if (st.step === 'form') return <ReportForm ctx={ctx()} stage={st} onChange={flow.retarget} onCancel={flow.cancel} onDone={flow.done} />;
  return <ReportDone stage={st} pageLabel={pageLabelOf(page)} onBack={flow.cancel} />;
}

/** The main's class while a report is going: picking lights up what can be picked; reporting hides the page under the form. */
export function mainClass(flow: ReportFlow): string {
  return flow.stage?.step === 'pick' ? 'main picking' : flow.stage ? 'main reporting' : 'main';
}
