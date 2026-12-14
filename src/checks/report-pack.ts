// "Spot something wrong" (0.8): an account manager reports a verdict they know is wrong. The pack
// is one zip: report.html to read first, atomiser.png (the panel as they saw it), log.json (the
// same file Download log saves) and checks.json (this file's ReportPack: every check's status at
// that moment, the QA run, the marks that change verdicts, the build and the browser), plus
// site.png when they ticked it. Pure: the panel gathers the parts and zips them.
// Never in a pack: the test login. Nothing here reads it, and the panel's picture hides it.

import type { Reports } from './findings.ts';
import type { QaReport } from './qa.ts';
import { QA_STATUS_WORDS } from './qa.ts';
import type { CheckStatus } from './types.ts';

export const PACK_FORMAT = 'implementation-atomiser-report/1';

export type ShouldSay = CheckStatus | 'not-sure';

export const SHOULD_SAY: Array<{ id: ShouldSay; label: string }> = [
  { id: 'ok', label: 'As DY expects' },
  { id: 'differs', label: 'Differs' },
  { id: 'unknown', label: 'Not known yet' },
  { id: 'na', label: 'Doesn’t apply' },
  { id: 'not-sure', label: 'Not sure' },
];

export const HOW_KNOWN = ['DevTools', 'DY’s API logs', 'DY admin', 'The customer told me', 'Something else'];

export const STATUS_WORDS: Record<string, string> = {
  ok: 'As DY expects',
  differs: 'Differs',
  unknown: 'Not known yet',
  na: 'Doesn’t apply',
  ...Object.fromEntries(Object.entries(QA_STATUS_WORDS).filter(([k]) => k !== 'ok' && k !== 'differs')),
  custom: 'Custom event',
  'fix-open': 'Listed as a fix',
  'fix-done': 'Marked done',
  'fix-excluded': 'Left out',
};

/** What the report is about: something the account manager clicked in pick mode, or the whole page. */
export interface ReportTarget {
  /** check: a check's row; step: a Go-live QA step; fix: a fix on QA's Fixes tab; tile: an answer on Home; page: the page as a whole. */
  kind: 'check' | 'step' | 'fix' | 'tile' | 'page';
  /** The check's id (setup.loaded), qa.<step>, fix.<key> or home.<n>; null for the whole page. */
  id: string | null;
  label: string;
  /** As the panel showed it: a check's ok/differs/unknown/na, or a QA step's status. */
  status: string | null;
  detail: string | null;
  fix: string | null;
  /** The page load it was about, when the panel knew. */
  load: { url: string; t: number } | null;
}

/** One check, where it was found in the reports. */
export interface CheckAt {
  /** The report and the path to it: api.visit, context.pages.3.checks. */
  where: string;
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
}

export interface PackQa {
  since: number;
  done: number;
  total: number;
  steps: Array<{ id: string; title: string; status: string; text: string; checks: CheckAt[] }>;
}

export interface PackSource {
  /** tab: the live tab; har or log: an opened file; visit: an earlier visit. */
  kind: 'tab' | 'har' | 'log' | 'visit';
  name?: string;
  savedBy?: string;
  incognito: boolean | null;
}

export interface PackBrowser {
  chrome: string | null;
  os: string | null;
  language: string;
  timeZone: string;
  panelWidth: number;
  scale: number;
}

/** checks.json: everything a report pack says, for the Atomiser to open and for a person or an AI tool to read. */
export interface ReportPack {
  format: typeof PACK_FORMAT;
  /** When it was made, ISO (UTC); local times in report.html and the message use timeZone. */
  made: string;
  tool: { name: string; version: string };
  by: string | null;
  note: { text: string; shouldSay: ShouldSay | null; how: string[] };
  target: ReportTarget;
  where: { site: string | null; url: string | null; panelPage: string; panelPageLabel: string; source: PackSource };
  browser: PackBrowser;
  dy: { sectionId: string | null; region: string | null; setup: string | null; pageType: string | null };
  checks: CheckAt[];
  qa: PackQa | null;
  /** A saved Go-live QA run that was on screen, as the Atomiser kept it (no run going). */
  qaSaved?: unknown;
  /** The account manager's marks that change what the panel says: clicks found or not in DY's API logs, and fix triage. */
  marks: { apiLogs: unknown; triage: unknown };
  picture: { width: number; height: number; cut: boolean } | null;
  files: string[];
}

const STATUSES = new Set(['ok', 'differs', 'unknown', 'na']);
// Log entries and page groups: the reports keep them for the pages, and they hold no checks.
const SKIP = new Set(['entries', 'entry', 'log', 'body', 'raw', 'request', 'response']);
/** A log entry (page, dy, note…): never a check, and there can be thousands. */
const isEntry = (o: Record<string, unknown>) => typeof o.k === 'string' && typeof o.t === 'number';

function isCheck(v: unknown): v is CheckAt {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === 'string' && typeof o.label === 'string' && typeof o.detail === 'string' && typeof o.status === 'string' && STATUSES.has(o.status);
}

/** Every check in the reports, in the order the reports hold them, each with where it was found. */
export function checksOf(reports: Pick<Reports, 'setup' | 'context' | 'events' | 'api' | 'experiences' | 'identity' | 'errors'>): CheckAt[] {
  const out: CheckAt[] = [];
  const seen = new WeakSet<object>();
  const walk = (v: unknown, where: string, depth: number): void => {
    if (!v || typeof v !== 'object' || depth > 9 || seen.has(v as object)) return;
    seen.add(v as object);
    if (isCheck(v)) {
      const c = v as CheckAt;
      out.push({ where, id: c.id, label: c.label, status: c.status, detail: c.detail, ...(c.fix ? { fix: c.fix } : {}) });
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${where}.${i}`, depth + 1));
      return;
    }
    const o = v as Record<string, unknown>;
    if (isEntry(o)) return;
    // An event row on the Events page: the event, then each property checked (not Check-shaped).
    if (Array.isArray(o.props) && typeof o.name === 'string' && typeof o.summary === 'string' && typeof o.status === 'string') {
      const name = typeof o.label === 'string' && o.label ? o.label : o.name;
      out.push({ where, ...eventRowCheck({ name, status: o.status, summary: o.summary }) });
      (o.props as Array<Record<string, unknown>>).forEach((p, i) => {
        if (typeof p.key === 'string' && typeof p.status === 'string' && STATUSES.has(p.status)) {
          out.push({ where: `${where}.props.${i}`, ...eventPropCheck(name, { key: p.key, sent: String(p.sent ?? ''), check: String(p.check ?? ''), status: p.status as CheckStatus, fix: typeof p.fix === 'string' ? p.fix : undefined }) });
        }
      });
    }
    for (const [k, x] of Object.entries(o)) if (!SKIP.has(k) && k !== 'props') walk(x, `${where}.${k}`, depth + 1);
  };
  for (const name of ['setup', 'context', 'events', 'api', 'experiences', 'identity', 'errors'] as const) walk(reports[name], name, 0);
  return out;
}

/** An event row as a check: the panel's row and checks.json say it the same way, so then and now can be matched. */
export function eventRowCheck(row: { name: string; status: string; summary: string }): Omit<CheckAt, 'where'> {
  const status: CheckStatus = row.status === 'ok' || row.status === 'differs' ? row.status : row.status === 'custom' ? 'na' : 'unknown';
  return { id: 'event.row', label: row.name, status, detail: row.summary };
}

/** One property of an event, as checked on the Events page. */
export function eventPropCheck(event: string, p: { key: string; sent: string; check: string; status: CheckStatus; fix?: string }): Omit<CheckAt, 'where'> {
  return { id: `event.prop.${p.key}`, label: `${event}: ${p.key}`, status: p.status, detail: `Sent ${p.sent}. ${p.check}`, ...(p.fix ? { fix: p.fix } : {}) };
}

export function qaOf(r: QaReport | null): PackQa | null {
  if (!r) return null;
  return {
    since: r.since,
    done: r.done,
    total: r.total,
    steps: r.steps.map((s) => ({
      id: s.id,
      title: s.title,
      status: s.status,
      text: s.text,
      checks: s.checks.map((c) => ({ where: `qa.${s.id}`, id: c.id, label: c.label, status: c.status, detail: c.detail, ...(c.fix ? { fix: c.fix } : {}) })),
    })),
  };
}

const two = (n: number) => String(n).padStart(2, '0');

/** atomiser-report-shop.example.com-2026-12-13-2341.zip, in local time like Download log's name. */
export function packName(site: string | null, at: Date): string {
  const stamp = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}`;
  const name = (site ?? 'site').replace(/[^a-z0-9.-]+/gi, '_');
  return `atomiser-report-${name}-${stamp}.zip`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 13 Dec 2026, 23:41, in the given time zone. */
export function whenText(iso: string, timeZone: string): string {
  const d = new Date(iso);
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
        .formatToParts(d)
        .map((p) => [p.type, p.value]),
    );
    return `${Number(parts.day)} ${MONTHS[Number(parts.month) - 1]} ${parts.year}, ${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
  } catch {
    return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
  }
}

export function statusWord(status: string | null): string | null {
  return status ? (STATUS_WORDS[status] ?? status) : null;
}

const shouldWord = (s: ShouldSay | null) => (s ? SHOULD_SAY.find((x) => x.id === s)?.label ?? s : null);

/** The headline: what's reported, in a few words. */
export function headline(p: ReportPack): string {
  return p.target.kind === 'page' ? `the ${p.where.panelPageLabel} page` : p.target.label;
}

/** The text to send with the pack, for Slack or email. */
export function messageText(p: ReportPack, fileName: string): string {
  const lines = [`Something looks wrong in the Implementation Atomiser ${p.tool.version}`];
  lines.push(`Site: ${p.where.site ?? 'no site'}, ${p.where.panelPageLabel} page, ${whenText(p.made, p.browser.timeZone)}`);
  if (p.where.source.kind !== 'tab') lines.push(`Read from: ${p.where.source.kind === 'visit' ? 'an earlier visit' : p.where.source.name ?? 'a file'}`);
  lines.push(p.target.kind === 'page' ? `About: the ${p.where.panelPageLabel} page as a whole` : `${kindWord(p.target.kind)}: ${p.target.label}`);
  const said = statusWord(p.target.status);
  const should = p.note.shouldSay && p.note.shouldSay !== 'not-sure' ? shouldWord(p.note.shouldSay) : null;
  if (said && should) lines.push(`It said: ${said}. It should say: ${should}.`);
  else if (said) lines.push(`It said: ${said}.`);
  lines.push(`What’s wrong: ${p.note.text.trim()}`);
  if (p.note.how.length) lines.push(`How I know: ${p.note.how.join(', ')}`);
  if (p.by) lines.push(`From: ${p.by}`);
  lines.push(`The pack is attached: ${fileName}`);
  return lines.join('\n');
}

function kindWord(kind: ReportTarget['kind']): string {
  return kind === 'step' ? 'Go-live QA step' : kind === 'fix' ? 'Fix' : kind === 'tile' ? 'On Home' : 'Check';
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function pill(word: string, status: string | null): string {
  const cls = status === 'ok' ? 'ok' : status === 'differs' || status === 'missed' ? 'differs' : 'other';
  return `<span class="pill pill--${cls}">${esc(word)}</span>`;
}

/** report.html: one page to read first, light, with no outside links, opening in any browser. */
export function reportHtml(p: ReportPack, picture: string | null): string {
  const when = whenText(p.made, p.browser.timeZone);
  const said = statusWord(p.target.status);
  const should = p.note.shouldSay ? shouldWord(p.note.shouldSay) : null;
  const src = p.where.source;
  const watching =
    src.kind === 'tab'
      ? `The live tab${src.incognito === true ? ', in an incognito window' : src.incognito === false ? ', a normal window (not incognito)' : ''}`
      : src.kind === 'visit'
        ? `An earlier visit kept by the Atomiser${src.incognito ? ' (incognito)' : ''}`
        : `${src.name ?? 'A file'}, ${src.kind === 'har' ? 'a HAR' : 'a log'}${src.savedBy ? ` saved by ${src.savedBy}` : ''}`;
  const b = p.browser;
  const rows: Array<[string, string]> = [
    ['Page', p.target.load?.url ?? p.where.url ?? '—'],
    ['Panel page', p.where.panelPageLabel],
    ['Watching', watching],
    ['Build', `${p.tool.name} ${p.tool.version}`],
    ['Browser', [b.chrome ? `Chrome ${b.chrome}` : null, b.os ? `on ${b.os}` : null].filter(Boolean).join(' ') + `, ${b.language}, ${b.timeZone}, panel ${b.panelWidth} px wide`],
    ['DY on the site', [p.dy.sectionId ? `Section ${p.dy.sectionId}` : 'Section not seen', p.dy.region ? `(${p.dy.region.toUpperCase()})` : null, p.dy.setup].filter(Boolean).join(' ')],
  ];
  if (p.qa) rows.push(['Go-live QA', `${p.qa.done} of ${p.qa.total} steps seen pass, since ${whenText(new Date(p.qa.since).toISOString(), b.timeZone)} (in checks.json)`]);
  const files = p.files.map((f) => `<li><code>${esc(f)}</code> ${esc(FILE_WORDS[f] ?? '')}</li>`).join('');
  const shown = p.target.kind !== 'page' && (p.target.detail || p.target.fix);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Report: ${esc(headline(p))}</title>
<style>
body{margin:0;background:#f4f5f2;color:#151815;font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:860px;margin:0 auto;padding:40px 24px 64px;display:flex;flex-direction:column;gap:26px}
.eyebrow{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6a7169;font-weight:600}
h1{margin:6px 0 4px;font-size:26px;line-height:1.25;letter-spacing:-.015em}
h2{margin:0 0 8px;font-size:16px}
.meta{color:#4f564e;font-size:14px}
.card{background:#fff;border:1px solid #e2e5e0;border-radius:14px;padding:18px 20px}
.verdict{display:flex;flex-wrap:wrap;align-items:center;gap:10px;font-size:14px;color:#6a7169}
.pill{display:inline-flex;align-items:center;height:28px;padding:0 11px;border-radius:999px;font-weight:600;font-size:13.5px;border:1px solid}
.pill--differs{background:#fff3e3;color:#9a4b00;border-color:#f3d2a6}
.pill--ok{background:#e6f6ec;color:#13653a;border-color:#bce3cb}
.pill--other{background:#f1f2f0;color:#4f564e;border-color:#e2e5e0}
blockquote{margin:0;padding:14px 18px;border-radius:10px;background:#f4f5f2;font-size:15.5px;white-space:pre-wrap}
.shot{display:grid;grid-template-columns:minmax(0,260px) 1fr;gap:24px;align-items:start}
.shot img{width:100%;height:auto;border-radius:10px;border:1px solid #2c312c;box-shadow:0 6px 20px rgba(0,0,0,.12)}
@media (max-width:640px){.shot{grid-template-columns:1fr}}
dl{display:grid;grid-template-columns:150px 1fr;margin:0}
dt,dd{margin:0;padding:8px 0;border-top:1px solid #e2e5e0;font-size:14px}
dt{color:#6a7169}
dd{overflow-wrap:anywhere}
dl>:nth-child(1),dl>:nth-child(2){border-top:0}
code{font:12.5px ui-monospace,SFMono-Regular,Menlo,monospace}
ul{margin:0;padding-left:20px}
.look{background:#eeedfb;border:0;color:#3b3870}
.look h2{color:#2e2a8f}
</style>
</head>
<body>
<main>
<header>
<div class="eyebrow">Implementation Atomiser · report pack</div>
<h1>Something looks wrong: ${esc(headline(p))}</h1>
<div class="meta">${p.by ? `From ${esc(p.by)} · ` : ''}${esc(when)} (${esc(b.timeZone)}) · ${esc(p.where.site ?? 'no site')}</div>
</header>
${said || should ? `<div class="verdict">${said ? `It said ${pill(said, p.target.status)}` : ''}${said && should ? ' → ' : ''}${should ? `It should say ${pill(should, p.note.shouldSay)}` : ''}</div>` : ''}
<section class="card">
<h2>What’s wrong</h2>
<blockquote>${esc(p.note.text.trim())}</blockquote>
${p.note.how.length ? `<p class="meta">How they know: ${esc(p.note.how.join(', '))}</p>` : ''}
</section>
<section class="card shot">
${picture ? `<img src="${picture}" alt="The Atomiser's ${esc(p.where.panelPageLabel)} page as they saw it">` : '<p class="meta">No picture of the panel.</p>'}
<div>
<h2>${p.target.kind === 'page' ? `The ${esc(p.where.panelPageLabel)} page` : `What the ${p.target.kind === 'step' ? 'step' : p.target.kind === 'fix' ? 'fix' : 'check'} showed`}</h2>
${p.target.kind !== 'page' ? `<p><strong>${esc(p.target.label)}</strong></p>` : ''}
${shown && p.target.detail ? `<p>${esc(p.target.detail)}</p>` : ''}
${shown && p.target.fix ? `<p><strong>Next step:</strong> ${esc(p.target.fix)}</p>` : ''}
${p.target.load ? `<p class="meta">Judged on the page load of ${esc(p.target.load.url)} at ${esc(whenText(new Date(p.target.load.t).toISOString(), b.timeZone))}</p>` : ''}
<p class="meta">Left: the panel as they saw it${p.picture?.cut ? ' (cut short: the page was very long)' : ''}. Full size: atomiser.png.</p>
</div>
</section>
<section class="card">
<h2>Where and with what</h2>
<dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
</section>
<section class="card">
<h2>In this pack</h2>
<ul>${files}</ul>
</section>
<section class="card look">
<h2>To look into it</h2>
<p>Drop the whole pack on the Atomiser’s panel. It opens the log, goes to this ${p.target.kind === 'page' ? 'page' : p.target.kind === 'step' ? 'step' : 'check'} and shows what it says now beside what it said then. checks.json lists every check’s status at the time, for comparing with a newer build or handing to an AI tool.</p>
</section>
</main>
</body>
</html>
`;
}

export const FILE_WORDS: Record<string, string> = {
  'report.html': 'Open this first: the note, what it’s about, the picture, the browser.',
  'atomiser.png': 'The panel as they saw it, top to bottom.',
  'log.json': 'The tab’s log, the same file Download log saves. Opens in the Atomiser.',
  'checks.json': 'Every check’s status at that moment, the QA run, their marks, the build and the browser.',
  'site.png': 'The site’s page, as it was on screen.',
};

/** A check's key for comparing builds: where it sits, its id and label, and which of the same it is. */
function keysOf(list: CheckAt[]): Map<string, CheckAt> {
  const n = new Map<string, number>();
  const out = new Map<string, CheckAt>();
  for (const c of list) {
    const base = `${c.where.replace(/\.\d+(?=\.|$)/g, '')}|${c.id}|${c.label}`;
    const i = n.get(base) ?? 0;
    n.set(base, i + 1);
    out.set(`${base}|${i}`, c);
  }
  return out;
}

const keyFor = (list: CheckAt[], c: CheckAt): string | null => [...keysOf(list)].find(([, x]) => x === c)?.[0] ?? null;

export interface ChangedCheck {
  then: CheckAt;
  /** null: this build doesn't make the check any more. */
  now: CheckAt | null;
}

/** Checks whose status differs between the pack's build and this one, on the same log. New checks aren't listed. */
export function changedChecks(then: CheckAt[], now: CheckAt[]): ChangedCheck[] {
  const a = keysOf(then);
  const b = keysOf(now);
  const out: ChangedCheck[] = [];
  for (const [k, c] of a) {
    const d = b.get(k) ?? null;
    if (!d || d.status !== c.status) out.push({ then: c, now: d });
  }
  return out;
}

/**
 * The reported check as this build sees it. The pack's own list says where the check sat (the same
 * id, label and detail); the same place in this build's list is its answer now, whatever its detail
 * says today. Without that, the one check with the same id and label.
 */
export function nowOf(target: ReportTarget, then: CheckAt[], now: CheckAt[]): CheckAt | null {
  if (!target.id) return null;
  const was = then.find((c) => c.id === target.id && c.label === target.label && c.detail === target.detail) ?? then.find((c) => c.id === target.id && c.label === target.label);
  const key = was ? keyFor(then, was) : null;
  if (key) return keysOf(now).get(key) ?? null;
  const same = now.filter((c) => c.id === target.id && c.label === target.label);
  return same.length === 1 ? same[0] : null;
}

/** checks.json read back, or null when it isn't a report pack's. */
export function readPack(text: string): ReportPack | null {
  try {
    const p = JSON.parse(text) as ReportPack;
    return p && p.format === PACK_FORMAT && p.note && p.target && Array.isArray(p.checks) ? p : null;
  } catch {
    return null;
  }
}
