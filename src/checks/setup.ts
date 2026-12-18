// The Setup page: how DY is installed on one page load. Reads the log only.
// Rules come from DY's install guide and the TAM review of the check catalogue (plan doc, tab 2);
// each fix is that catalogue's "Next step".

import { classifyDyUrl, isDyHost, regionOfHost, regionOfSection, sectionIdFromScriptUrl, type Region } from '../shared/dy.ts';
import { fromPageClock, type DyRequestEntry, type LogEntry, type NoteEntry, type PageGroup } from '../shared/log.ts';
import { callerLabel, formatMs, hostText, sizeLabel } from '../shared/text.ts';
import { check, dataOf, type Check } from './types.ts';
// A cycle with context.ts, used only when a report is built, after both modules have loaded.
import { contextBeforeCheck } from './context.ts';

export type ScriptFile = 'api_dynamic.js' | 'api_static.js';
export const SCRIPT_FILES: ScriptFile[] = ['api_dynamic.js', 'api_static.js'];

export interface ScriptRow {
  file: ScriptFile;
  src: string;
  sectionId: string | null;
  /** Tags for this file on the page; more than one counts page views twice. */
  tags: number;
  inHead: boolean | null;
  /** async or defer attributes on the tag. */
  attrs: Array<'async' | 'defer'>;
  /** The script runs without blocking the page: an async attribute, or added by another script. */
  runsAsync: boolean;
  /**
   * Who added the first tag from script: another file such as a tag manager, or an inline script
   * of the page. null when the page's HTML had it; undefined when the log doesn't say.
   */
  addedBy: Adder | null | undefined;
  /** Who added each tag for this file, in the order they were added (the first is addedBy). */
  copies: Array<Adder | null | undefined>;
  loaded: boolean | null;
  error: string | null;
  status: number | null;
  /** memory: served from the browser's memory cache, which Chrome's request log never sees. */
  cache: 'memory' | 'disk' | null;
  bytes: number | null;
  /** Milliseconds from the page load's start. */
  start: number | null;
  end: number | null;
  /** When the script had run (its load event). */
  ran: number | null;
  /** How many times it ran: one load event per copy on the page. */
  runs: number;
}

export interface HeadPosition {
  /** 1-based position of DY's first tag in <head>. */
  index: number;
  /** Children of the finished <head>, or null when only the position at insertion is known. */
  count: number | null;
  /** 1-based positions of the snippet's tags (DY's scripts and preconnects, the context), for the bar. */
  dyIndexes: number[];
  label: string;
  /** What sits before DY's first script, apart from the snippet itself and the page's meta and title. */
  before: { tags: number; blocking: number } | null;
}

export interface TimelineRow {
  label: string;
  kind: 'pre' | 'ctx' | 'script' | 'uia' | 'api';
  start: number;
  end?: number;
}

/** One moment on the Setup page's Load timeline. */
export interface TimingEvent {
  id: 'pre' | 'ctx' | 'consent' | 'dom' | 'load' | 'script' | 'uia' | 'api';
  label: string;
  /** ms from navigation start (or from the page load's start when the page's clock isn't known). */
  at: number;
  /** A script: when its download ended. Equal to at when it came from the memory cache. */
  downloaded?: number | null;
  /** A script: when it had run (its tag's load event). */
  ran?: number | null;
  file?: ScriptFile;
}

/** The Setup page's Load timeline: this page load only, every time on one clock. */
export interface LoadTiming {
  /** True when times count from the browser's navigation start; false: from the page load's start. */
  fromNavigation: boolean;
  /** When the page load started, on the log's clock (ms since epoch): what keeps one load's sample once. */
  startedAt: number;
  /** Both DY scripts had run: the later of their load events. */
  ready: number | null;
  /** The first DY script was asked for. */
  starts: number | null;
  /** The later of the two scripts' download ends. */
  downloaded: number | null;
  domReady: number | null;
  pageLoad: number | null;
  /** DYO.sectionFeatures.ACTIVE_CONSENT as the page reported it; null when not read. */
  activeConsent: boolean | null;
  events: TimingEvent[];
}

export interface SetupReport {
  watched: boolean;
  installed: 'yes' | 'partly' | 'no' | 'unknown';
  sectionId: string | null;
  region: Region | null;
  /** DY hosts this page called or preconnected to. */
  hosts: string[];
  scripts: ScriptRow[];
  position: HeadPosition | null;
  timeline: TimelineRow[];
  timing: LoadTiming;
  checks: Check[];
}

export interface HeadMap {
  count: number;
  dy: Array<{ src: string; index: number }>;
  links: Array<{ rel: string; href: string; index: number }>;
  context: number | null;
  consent: number | null;
  /** One letter per child of <head>: see kindOf in the watcher. */
  kinds?: string;
}

/** DY's own tags, the context and consent, and the page's meta, title and base: not "in front". */
const SNIPPET_OR_BASICS = new Set(['D', 'P', 'C', 'K', 'm', 't', 'b']);

export const PRECONNECT_HOSTS: Record<Region, string[]> = {
  EU: ['cdn-eu.dynamicyield.com', 'st-eu.dynamicyield.com', 'rcom-eu.dynamicyield.com'],
  US: ['cdn.dynamicyield.com', 'st.dynamicyield.com', 'rcom.dynamicyield.com'],
};

const FIX_MISSING = "Check the snippet is on every page template and that the Content Security Policy allows DY's hosts";
const FIX_ORDER = 'Move the snippet higher where the site allows, keeping preconnects, then context, then scripts';

export function scriptFileOf(url: string): ScriptFile | null {
  const kind = classifyDyUrl(url)?.kind;
  return kind === 'script-dynamic' ? 'api_dynamic.js' : kind === 'script-static' ? 'api_static.js' : null;
}

export function notesOf(entries: LogEntry[], kind: string): NoteEntry[] {
  return entries.filter((e): e is NoteEntry => e.k === 'note' && e.kind === kind);
}

/** The first stack URL of a note, without its line and column. */
function firstCaller(n: NoteEntry): string {
  const by = dataOf(n.data).by;
  return Array.isArray(by) && by.length ? String(by[0]) : '';
}

/** Set by the page itself, not by DY's own scripts (which may set a default such as OTHER). */
export function setByPage(n: NoteEntry): boolean {
  const first = firstCaller(n);
  return !first || !isDyHost(hostText(first.replace(/:\d+:\d+$/, '')));
}

/** High, middle or low, from the share of the head's tags that come first. */
export function shareLabel(share: number): string {
  return share < 1 / 3 ? 'High in the head' : share < 2 / 3 ? 'Middle of the head' : 'Low in the head';
}

/** "High in the head", from DY's first tag position: anywhere in the head works, higher is better. */
export function positionLabel(index: number, count: number | null): string {
  if (count === null || count <= 0) return `Tag ${index} in the head`;
  return shareLabel((index - 1) / count);
}

/**
 * Where DY's first script sits, scored by what the page puts in front of it. DY's own tags, the
 * context and consent, and the page's meta and title don't count: they belong at the top anyway.
 */
export function headPosition(head: HeadMap): HeadPosition | null {
  const scripts = head.dy.filter((x) => scriptFileOf(x.src));
  if (!scripts.length) return null;
  const first = Math.min(...scripts.map((x) => x.index));
  const snippet = [...head.dy.map((x) => x.index), ...head.links.map((x) => x.index)];
  for (const i of [head.context, head.consent]) if (typeof i === 'number' && i >= 0) snippet.push(i);
  const dyIndexes = [...new Set(snippet)].map((i) => i + 1).sort((a, b) => a - b);
  const kinds = typeof head.kinds === 'string' && head.kinds.length === head.count ? [...head.kinds] : null;
  if (!kinds) return { index: first + 1, count: head.count, dyIndexes, label: positionLabel(first + 1, head.count), before: null };
  const others = kinds.filter((k) => !SNIPPET_OR_BASICS.has(k)).length;
  const front = kinds.slice(0, first);
  const tags = front.filter((k) => !SNIPPET_OR_BASICS.has(k)).length;
  const blocking = front.filter((k) => k === 's' || k === 'c').length;
  return { index: first + 1, count: head.count, dyIndexes, label: shareLabel(others ? tags / others : 0), before: { tags, blocking } };
}

/** "3 other tags come before DY's scripts, 2 of them blocking." */
export function beforeText(before: { tags: number; blocking: number }): string {
  if (!before.tags) return "Only the page's meta and title, and DY's own tags, come before DY's scripts.";
  const one = before.tags === 1;
  return `${before.tags} other tag${one ? ' comes' : 's come'} before DY's scripts${before.blocking ? `, ${before.blocking === before.tags ? (one ? 'a blocking script or stylesheet' : 'all of them blocking scripts or stylesheets') : `${before.blocking} of them blocking scripts or stylesheets`}` : ''}.`;
}

/** When the page load started, and a converter from log time to ms since then. */
export function clockOf(group: PageGroup): { t0: number; rel: (t: number) => number; timeOrigin: number | null } {
  const start = notesOf(group.entries, 'start')[0];
  const t0 = group.page?.t ?? start?.t ?? group.entries[0]?.t ?? 0;
  const origin = Number(dataOf(start?.data).timeOrigin);
  const timeOrigin = start && origin ? fromPageClock(start, origin) : null;
  return { t0, rel: (t: number) => Math.round(t - t0), timeOrigin };
}

/** A page load the watcher saw start: not one Chrome replaced before the page arrived. */
export function isFullLoad(group: PageGroup): boolean {
  return !!group.page && notesOf(group.entries, 'start').length > 0;
}

/** A page load read from a HAR file: every request it made is known, nothing that ran inside the page. */
export function isHarLoad(group: PageGroup | null | undefined): boolean {
  return group?.page?.from === 'har' && !group.page.speculative;
}

/** A page load whose requests are all in the log: one the watcher saw start, or one from a HAR file. */
export function isKnownLoad(group: PageGroup): boolean {
  return isFullLoad(group) || isHarLoad(group);
}

/** The log was built from a HAR file: its pages are known from their requests only. */
export function isHarLog(log: LogEntry[]): boolean {
  return log.some((e) => (e.k === 'page' && e.from === 'har') || (e.k === 'cookie-change' && e.cause === 'har'));
}

/** Said wherever a check needs what ran inside the page, on a load read from a HAR file. */
export const HAR_ONLY = 'A HAR file holds the network requests only, not what ran inside the page.';
/** Said when a HAR was saved without the page's HTML, which the snippet checks read instead. */
export const HAR_NO_HTML = 'This HAR has no copy of the page’s HTML, which these checks read instead of the page.';

/** Why a check that needs the page watched can't tell on this load. */
export function unwatchedText(group: PageGroup | null | undefined): string {
  return isHarLoad(group) ? HAR_ONLY : "The watcher wasn't running when this page loaded.";
}

/** The head of a HAR load's page as its HTML had it, when the HAR kept the HTML. */
export function htmlHeadOf(group: PageGroup): HeadMap | null {
  if (!isHarLoad(group)) return null;
  const n = notesOf(group.entries, 'dom-ready').find((x) => dataOf(x.data).html === true);
  return n ? (dataOf(n.data).head as HeadMap) : null;
}

/** The page load to show: the newest one the watcher saw start, else the newest of all. */
export function currentLoad(groups: PageGroup[]): PageGroup | null {
  for (let i = groups.length - 1; i >= 0; i--) if (notesOf(groups[i].entries, 'start').length) return groups[i];
  return groups.at(-1) ?? null;
}

/** When a DY script finished running on this page (its load event), in ms from the start. */
export function scriptRanAt(group: PageGroup, file: ScriptFile): number | null {
  const ran = notesOf(group.entries, 'script-load').find((n) => scriptFileOf(String(dataOf(n.data).src ?? '')) === file);
  return ran ? clockOf(group).rel(ran.t) : null;
}

const ms = (n: number | null): string => (n === null ? '?' : formatMs(n));
const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** "api_dynamic.js and api_static.js were added by X, and again by Y": files with the same adders together. */
function addedText(rows: Array<{ file: string; labels: string[] }>): string {
  const byLabels = new Map<string, string[]>();
  for (const r of rows) byLabels.set(r.labels.join('\n'), [...(byLabels.get(r.labels.join('\n')) ?? []), r.file]);
  return [...byLabels]
    .map(([key, files]) => {
      const [first, ...more] = key.split('\n');
      return `${list(files)} ${files.length > 1 ? 'were' : 'was'} added ${first}${more.map((l) => `, and again ${l}`).join('')}`;
    })
    .join('; ');
}

/** How often each script is on the page, who added each copy, and whether every copy ran. */
function copiesText(rows: ScriptRow[]): string {
  const byWhat = new Map<string, ScriptRow[]>();
  for (const r of rows) {
    const who = r.copies.every((c) => c !== undefined) ? r.copies.map((c) => c?.label ?? "in the page's HTML") : [];
    const key = JSON.stringify([r.tags, who, r.runs >= r.tags]);
    byWhat.set(key, [...(byWhat.get(key) ?? []), r]);
  }
  return [...byWhat.values()]
    .map((same) => {
      const r = same[0];
      const files = same.map((x) => x.file);
      const who = r.copies.every((c) => c !== undefined) ? r.copies.map((c) => (c ? c.label : "in the page's HTML")) : [];
      const head = files.length > 1 ? `${list(files)} are each on the page ${r.tags} times` : `${r.file} is on the page ${r.tags} times`;
      const phrase = (l: string) => (l.startsWith('in ') ? l : `added ${l}`);
      const added = !who.length
        ? ''
        : new Set(who).size === 1
          ? `, ${r.tags === 2 ? 'both' : 'all'} ${phrase(who[0])}`
          : `: ${phrase(who[0])}${who.slice(1).map((l) => `, and again ${l}`).join('')}`;
      const ran = r.runs >= r.tags ? (r.tags === 2 ? (files.length > 1 ? ', and both copies of each ran' : ', and both copies ran') : ', and every copy ran') : '';
      return `${head}${added}${ran}`;
    })
    .join('; ');
}

/** Who added a script tag, from the stack the watcher kept when it was added. */
export interface Adder {
  label: string;
  /** An inline script of the page added it, and no tag manager ran that script. */
  inline: boolean;
  /** The tag manager on the stack, such as "Google Tag Manager (GTM-ABC1234)". */
  manager: string | null;
  /** The code that added it: "gtm.js from sgtm.example.com (line 1233)". Absent when no stack was kept. */
  where?: string;
}

/** Tag managers, known by the URL of their script. */
const MANAGERS: Array<{ test: RegExp; name: string; id?: RegExp }> = [
  { test: /googletagmanager\.com\/gtm\.js|\/gtm\.js\?(?:[^#]*&)?id=GTM-/i, name: 'Google Tag Manager', id: /[?&]id=(GTM-[A-Z0-9]+)/i },
  { test: /googletagmanager\.com\/gtag\/js/i, name: 'the Google tag', id: /[?&]id=([A-Z]{1,3}-[A-Z0-9]+)/i },
  { test: /tags\.tiqcdn\.com|\/utag(?:\.sync)?\.js/i, name: 'Tealium iQ' },
  { test: /assets\.adobedtm\.com|\/launch-[\w-]+(?:\.min)?\.js/i, name: 'Adobe Launch' },
  { test: /tagcommander\.com/i, name: 'Commanders Act' },
  { test: /ensighten\.com/i, name: 'Ensighten' },
];

/** The tag manager anywhere on a stack, with its container ID when its URL names one. */
export function managerOn(stack: string[]): string | null {
  for (const frame of stack) {
    const url = frame.replace(/:\d+:\d+$/, '');
    const m = MANAGERS.find((x) => x.test.test(url));
    if (!m) continue;
    const id = m.id?.exec(url)?.[1];
    return id ? `${m.name} (${id})` : m.name;
  }
  return null;
}

/** Who added a tag: null when it was in the page's HTML, undefined when the log doesn't say. */
function adderOf(inserted: unknown, pageUrl: string): Adder | null | undefined {
  if (!Array.isArray(inserted)) return inserted === undefined ? undefined : null;
  if (!inserted.length) return { label: 'by another script', inline: false, manager: null };
  const stack = inserted.map(String);
  const top = callerLabel(stack[0], pageUrl);
  const manager = managerOn(stack);
  // A tag manager's own code, or a script it ran (a custom HTML tag runs as an inline script).
  const label = !manager ? top : managerOn([stack[0]]) ? `by ${manager}` : `${top}, run by ${manager}`;
  return { label, inline: !manager && top.startsWith('by an inline script'), manager, where: top.replace(/^by /, '') };
}

/** Why scripts aren't plain tags, with files that share a reason said once: "a.js and b.js both run async, because …". */
function looseText(loose: ScriptRow[]): string {
  const reasons = new Map<string, string[]>();
  for (const s of loose) {
    const why = s.attrs.length ? `has ${s.attrs.join(' and ')}` : `runs async, because it was added ${s.addedBy?.label ?? 'by a script'}`;
    reasons.set(why, [...(reasons.get(why) ?? []), s.file]);
  }
  return [...reasons].map(([why, files]) => {
    if (files.length === 1) return `${files[0]} ${why}`;
    const plural = why.replace(/^has /, 'have ').replace(/^runs async, because it was added/, 'run async, because they were added');
    return `${list(files)} ${files.length === 2 ? 'both' : 'all'} ${plural}`;
  }).join('; ') + '.';
}

export function setupReport(group: PageGroup): SetupReport {
  const entries = group.entries;
  const start = notesOf(entries, 'start')[0];
  const watched = !!start;
  // A page read from a HAR: its requests are all known, and its HTML when the HAR kept it.
  const har = isHarLoad(group);
  const html = har ? htmlHeadOf(group) : null;
  const { rel, timeOrigin } = clockOf(group);
  const pageUrl = group.page?.url ?? start?.url ?? '';

  // ---- The two scripts ------------------------------------------------------------------------
  const scripts: ScriptRow[] = [];
  for (const file of SCRIPT_FILES) {
    const of = (n: NoteEntry, key: string) => scriptFileOf(String(dataOf(n.data)[key] ?? '')) === file;
    const tags = notesOf(entries, 'script-tag').filter((n) => of(n, 'src'));
    const reqs = entries.filter((e): e is DyRequestEntry => e.k === 'dy' && e.method !== 'OPTIONS' && scriptFileOf(e.url) === file);
    if (!tags.length && !reqs.length) continue;
    const ranNote = notesOf(entries, 'script-load').find((n) => of(n, 'src'));
    const failed = notesOf(entries, 'script-error').find((n) => of(n, 'src'));
    const timing = notesOf(entries, 'resource').find((n) => of(n, 'url'));
    const tag = tags.length ? dataOf(tags[0].data) : null;
    const req = reqs[0] as DyRequestEntry | undefined;
    const td = timing ? dataOf(timing.data) : null;
    const src = tag ? String(tag.src) : req!.url;
    // Chrome's request log misses scripts served from the memory cache: no request, no time, no bytes.
    const memory = !req && !!td && Number(td.duration ?? Number(td.responseEnd) - Number(td.startTime)) < 1 && Number(td.transferSize) === 0;
    const httpError = req?.status && req.status >= 400 ? `HTTP ${req.status}` : null;
    const error = req?.error ?? httpError ?? (failed ? 'failed to load' : null);
    const attrs: ScriptRow['attrs'] = [];
    if (tag) {
      if ('asyncAttr' in tag ? tag.asyncAttr : tag.async) attrs.push('async');
      if ('deferAttr' in tag ? tag.deferAttr : tag.defer) attrs.push('defer');
    }
    const copies = tags.map((t) => {
      const d = dataOf(t.data);
      return adderOf('insertedBy' in d ? d.insertedBy : undefined, pageUrl);
    });
    scripts.push({
      file,
      src,
      sectionId: sectionIdFromScriptUrl(src),
      tags: Math.max(tags.length, reqs.length ? 1 : 0),
      inHead: tag ? !!tag.inHead : null,
      attrs,
      // The async property is true for an async attribute and for any tag another script added.
      runsAsync: tag ? Boolean(tag.async) || attrs.includes('async') : false,
      addedBy: tag ? copies[0] : undefined,
      copies,
      loaded: error ? false : ranNote || (req?.status && req.status < 400) || memory ? true : null,
      error,
      status: req?.status ?? null,
      cache: req?.fromCache ? 'disk' : memory ? 'memory' : null,
      bytes: req?.bytes ?? (td && Number(td.encodedBodySize) > 0 ? Number(td.encodedBodySize) : td && Number(td.transferSize) > 0 ? Number(td.transferSize) : null),
      start: req ? rel(req.t) : td && timeOrigin ? rel(timeOrigin + Number(td.startTime)) : null,
      end: req?.tEnd ? rel(req.tEnd) : td && timeOrigin ? rel(timeOrigin + Number(td.responseEnd)) : null,
      ran: ranNote ? rel(ranNote.t) : null,
      runs: notesOf(entries, 'script-load').filter((n) => of(n, 'src')).length,
    });
  }
  // A script the page requested though its HTML had no tag for it: another script added the tag.
  if (html) {
    for (const s of scripts) {
      if (s.addedBy !== undefined) continue;
      const by: Adder = { label: 'by another script', inline: false, manager: null };
      s.addedBy = by;
      s.copies = [by];
      s.runsAsync = true;
    }
  }
  const dynamic = scripts.find((s) => s.file === 'api_dynamic.js') ?? null;

  // ---- Section, data centre and hosts ---------------------------------------------------------
  const sections = new Set<string>();
  for (const s of scripts) if (s.sectionId) sections.add(s.sectionId);
  for (const e of entries) {
    if (e.k !== 'dy' || !['pageview', 'event', 'engagement', 'batch', 'monitored'].includes(e.kind)) continue;
    const v = dataOf(e.body?.value);
    const sec = v.sec ?? dataOf(v.md).sec ?? e.params.sec;
    if ((typeof sec === 'string' && /^\d{5,}$/.test(sec)) || typeof sec === 'number') sections.add(String(sec));
  }
  const sectionId = scripts.find((s) => s.sectionId)?.sectionId ?? [...sections][0] ?? null;
  const region = sectionId ? regionOfSection(sectionId) : null;
  const links = notesOf(entries, 'link').map((n) => ({ rel: String(dataOf(n.data).rel ?? ''), href: String(dataOf(n.data).href ?? ''), t: n.t }));
  const hosts = new Set<string>();
  for (const s of scripts) hosts.add(hostText(s.src));
  for (const e of entries) if (e.k === 'dy') hosts.add(e.host);
  for (const l of links) hosts.add(hostText(l.href));

  // ---- Position in <head> ---------------------------------------------------------------------
  const head = dataOf(notesOf(entries, 'dom-ready').at(-1)?.data).head as HeadMap | null | undefined;
  const mainTags = head?.dy?.filter((x) => scriptFileOf(x.src)) ?? [];
  let position: HeadPosition | null = head && mainTags.length ? headPosition(head) : null;
  if (!position) {
    // Older logs: only the position each tag had when it was added.
    const first = notesOf(entries, 'script-tag').map((n) => dataOf(n.data)).find((d) => scriptFileOf(String(d.src)) && d.inHead);
    if (first && Number(first.headIndex) >= 0) {
      const index = Number(first.headIndex) + 1;
      position = { index, count: null, dyIndexes: [index], label: positionLabel(index, null), before: null };
    }
  }

  // ---- Load timeline --------------------------------------------------------------------------
  const timeline: TimelineRow[] = [];
  const preconnects = links.filter((l) => l.rel.includes('preconnect'));
  if (preconnects.length) timeline.push({ label: 'Preconnects', kind: 'pre', start: rel(preconnects[0].t) });
  const context = notesOf(entries, 'context').find(setByPage);
  if (context) timeline.push({ label: 'Context', kind: 'ctx', start: rel(context.t) });
  for (const s of scripts) {
    if (s.start !== null) timeline.push({ label: s.file, kind: 'script', start: s.start, end: s.ran ?? s.end ?? undefined });
    else if (s.ran !== null) timeline.push({ label: s.file, kind: 'script', start: s.ran });
  }
  const uia = entries.find((e): e is DyRequestEntry => e.k === 'dy' && e.kind === 'pageview');
  if (uia) timeline.push({ label: 'uia page view', kind: 'uia', start: rel(uia.t) });
  const choose = entries.find((e): e is DyRequestEntry => e.k === 'dy' && e.kind === 'choose' && e.method !== 'OPTIONS');
  if (choose) timeline.push({ label: 'First Choose', kind: 'api', start: rel(choose.t), end: choose.tEnd ? rel(choose.tEnd) : undefined });

  // ---- Checks ---------------------------------------------------------------------------------
  const checks: Check[] = [];
  const found = scripts.map((s) => s.file);
  const missing = SCRIPT_FILES.filter((f) => !found.includes(f));
  const loadNote = notesOf(entries, 'load').at(-1);
  const FOUND = 'Both DY scripts are on the page';
  if (har && !scripts.length) {
    checks.push(check('setup.found', FOUND, 'differs', "The page didn't ask for api_dynamic.js or api_static.js in this HAR.", FIX_MISSING));
  } else if (!watched && !scripts.length) {
    checks.push(check('setup.found', FOUND, 'unknown', "The watcher wasn't running when this page loaded. Reload the page."));
  } else if (missing.length) {
    const done = !!loadNote || scripts.length > 0 || har;
    checks.push(done
      ? check('setup.found', FOUND, 'differs', `${list(missing)} ${missing.length > 1 ? "weren't" : "wasn't"} on this page.`, FIX_MISSING)
      : check('setup.found', FOUND, 'unknown', 'Not seen yet. The page is still loading.'));
  } else {
    checks.push(check('setup.found', FOUND, 'ok', `api_dynamic.js and api_static.js${sectionId ? `, section ${sectionId}` : ''}.`));
  }

  if (scripts.length) {
    const broken = scripts.filter((s) => s.loaded === false);
    const pending = scripts.filter((s) => s.loaded === null);
    const LOADED = 'They loaded';
    checks.push(
      broken.length
        ? check('setup.loaded', LOADED, 'differs',
          broken.map((s) => `${s.file}: ${s.error}${/BLOCKED/i.test(s.error ?? '') ? ', blocked in the browser (an ad blocker or the Content Security Policy)' : ''}`).join('; ') + '.',
          FIX_MISSING)
        : pending.length
          ? check('setup.loaded', LOADED, 'unknown', `Waiting for ${list(pending.map((s) => s.file))}.`)
          : check('setup.loaded', LOADED, 'ok', scripts.length > 1 && scripts.every((s) => s.cache === 'memory')
            ? "Both came from the browser's memory cache."
            : scripts.map((s) => `${s.file} ${loadSummary(s)}`).join('; ') + '.'),
    );

    const HEAD = 'In the head';
    const inBody = scripts.filter((s) => s.inHead === false);
    checks.push(
      inBody.length
        ? check('setup.head', HEAD, 'differs', `${list(inBody.map((s) => s.file))} ${inBody.length > 1 ? 'are' : 'is'} in the body.`, FIX_ORDER)
        : scripts.some((s) => s.inHead === null)
          ? check('setup.head', HEAD, 'unknown', !har ? "The watcher didn't see the tags on this page." : html ? "Another script added the tags, and a HAR doesn't show where it put them." : HAR_NO_HTML)
          : check('setup.head', HEAD, 'ok', position ? (position.count ? `${position.label}: tag ${position.index} of ${position.count}.` : `${position.label}.`) : 'Both are in the head.'),
    );

    const PLAIN = 'Plain script tags, not async or defer';
    const loose = scripts.filter((s) => s.attrs.length || s.runsAsync);
    checks.push(
      scripts.every((s) => s.inHead === null && !s.runsAsync)
        ? check('setup.plain', PLAIN, 'unknown', har ? HAR_NO_HTML : "The watcher didn't see the tags on this page.")
        : loose.length
          ? check('setup.plain', PLAIN, 'differs', looseText(loose), 'Load them as plain script tags')
          : check('setup.plain', PLAIN, 'ok', scripts.length > 1 ? 'Both are plain script tags.' : 'A plain script tag.'),
    );

    const OWN = "In the page's HTML, not added by a script such as a tag manager";
    // Every copy counts: a page can have the snippet in its own code and a tag manager add it again.
    const outside = scripts
      .map((s) => ({ file: s.file, labels: [...new Set(s.copies.filter((c): c is Adder => !!c && !c.inline).map((c) => c.label))] }))
      .filter((x) => x.labels.length);
    const inlineAdder = scripts.flatMap((s) => s.copies).find((c): c is Adder => !!c && c.inline);
    checks.push(
      outside.length
        ? check('setup.own-code', OWN, 'differs', `${addedText(outside)}.`, "Move the snippet into the site's <head>")
        : scripts.some((s) => s.addedBy === undefined)
          ? check('setup.own-code', OWN, 'unknown', har ? HAR_NO_HTML : "This log doesn't record who added the tags. Builds from 0.1.0 do.")
          : inlineAdder
            ? check('setup.own-code', OWN, 'ok', `${scripts.length > 1 ? 'Both tags were' : 'The tag was'} added ${inlineAdder.label}, in the page's HTML.`)
            : check('setup.own-code', OWN, 'ok', scripts.length > 1 ? "Both tags are in the page's HTML." : "The tag is in the page's HTML."),
    );

    const ONCE = 'Each script once, both with the same section ID';
    const twice = scripts.filter((s) => s.tags > 1);
    const sectionList = [...sections];
    checks.push(
      twice.length
        ? check('setup.once', ONCE, 'differs', `${copiesText(twice)}, so page views and events can count twice.`, 'Remove the extra copy')
        : sectionList.length > 1
          ? check('setup.once', ONCE, 'differs', `Sections ${list(sectionList)} are both used, so data splits across them.`, 'Use one section ID in both')
          : check('setup.once', ONCE, 'ok', sectionId ? `Once each, section ${sectionId}.` : 'Once each.'),
    );
  }

  if (region) {
    const wrong = [...hosts].filter((h) => isDyHost(h) && regionOfHost(h) !== region && !h.startsWith('adm.'));
    const DC = `Match the ${region} data centre`;
    checks.push(
      wrong.length
        ? check('setup.data-centre', DC, 'differs', `Section ${sectionId} starts with ${sectionId![0]}, so it's ${region}, but the page uses ${list(wrong)}.`,
          region === 'EU' ? 'Use the -eu hosts for an EU section' : 'Use the hosts without -eu for a US section')
        : check('setup.data-centre', DC, 'ok', `Section ${sectionId} starts with ${sectionId![0]}, and every DY host is ${region}.`),
    );

    const PRE = 'Preconnects for cdn, st and rcom, above the scripts';
    const preHosts = new Set(preconnects.map((l) => hostText(l.href)));
    const absent = PRECONNECT_HOSTS[region].filter((h) => !preHosts.has(h));
    const firstScriptIndex = head && mainTags.length ? Math.min(...mainTags.map((x) => x.index)) : null;
    const late = head && firstScriptIndex !== null
      ? head.links.filter((l) => l.rel.includes('preconnect') && l.index > firstScriptIndex).map((l) => hostText(l.href))
      : [];
    checks.push(
      !watched && !html
        ? check('setup.preconnect', PRE, 'unknown', har ? HAR_NO_HTML : "The watcher wasn't running when this page loaded.")
        : absent.length
          ? check('setup.preconnect', PRE, 'differs', `No preconnect for ${list(absent)}, so the first connection to DY starts later.`,
            `Add preconnects for cdn, st and rcom${region === 'EU' ? ', with the -eu hosts for an EU section' : ''}`)
          : late.length
            ? check('setup.preconnect', PRE, 'differs', `The preconnect for ${list(late)} comes after the scripts, so it starts too late to help.`, FIX_ORDER)
            : check('setup.preconnect', PRE, 'ok', `${PRECONNECT_HOSTS[region].map((h) => h.split('.')[0]).join(', ')}.`),
    );
  }

  if (dynamic) {
    // One rule for "context before the scripts": the Context page's. Setup shows its verdict, so the
    // two pages can never disagree (they did on 12 of 202 real page loads before 0.7.37).
    const before = contextBeforeCheck(group);
    checks.push(before.fix
      ? { ...before, id: 'setup.context-first', label: 'Context set before the scripts run' }
      : check('setup.context-first', 'Context set before the scripts run', before.status, before.detail));
  }

  // DY and DYO as the watcher last saw them once DY's scripts had run: at the page's load event, and
  // again a second after each script ran. A tag manager can add the scripts after the load event, so
  // a look at load can come before they could exist.
  const looks = [...notesOf(entries, 'load'), ...notesOf(entries, 'objects')].sort((a, b) => a.t - b.t);
  if (har && scripts.length) {
    checks.push(check('setup.objects', 'DY and DYO are on the page', 'unknown', HAR_ONLY));
  } else if (looks.length) {
    const OBJ = 'DY and DYO are on the page';
    const runs = scripts.map((s) => s.ran).filter((n): n is number => n !== null);
    const lastRun = runs.length ? Math.max(...runs) : null;
    const look = (lastRun === null ? looks : looks.filter((n) => rel(n.t) >= lastRun)).at(-1);
    const loadAt = loadNote ? rel(loadNote.t) : null;
    const late = lastRun !== null && loadAt !== null && lastRun > loadAt
      ? ` DY's scripts ran at ${ms(lastRun)}, after the page's load event at ${ms(loadAt)}.`
      : '';
    if (!look) {
      checks.push(check('setup.objects', OBJ, 'unknown', `${late.trim()} The watcher hasn't looked since.`));
    } else {
      const d = dataOf(look.data);
      const gone = [d.hasDY ? null : 'DY', d.hasDYO ? null : 'DYO'].filter((x): x is string => !!x);
      const when = look.kind === 'load' ? 'once the page loaded' : "once DY's scripts had run";
      checks.push(
        gone.length
          ? check('setup.objects', OBJ, 'differs', `${list(gone)} ${gone.length > 1 ? 'are' : 'is'} missing ${when}, so DY's script didn't finish.${late}`, FIX_MISSING)
          : check('setup.objects', OBJ, 'ok', `Both are there ${when}.${late}`),
      );
    }
  }

  const installed: SetupReport['installed'] = !watched && !scripts.length
    ? har ? 'no' : 'unknown'
    : scripts.length === 2 && scripts.every((s) => s.loaded)
      ? 'yes'
      : scripts.some((s) => s.loaded)
        ? 'partly'
        : scripts.some((s) => s.loaded === false) || loadNote
          ? 'no'
          : 'unknown';

  const timing = loadTiming(entries, scripts, rel, timeOrigin, clockOf(group).t0, context ?? null, uia ?? null, choose ?? null);
  return { watched, installed, sectionId, region, hosts: [...hosts].filter(isDyHost).sort(), scripts, position, timeline, timing, checks };
}

function loadSummary(s: ScriptRow): string {
  if (s.cache === 'memory') return 'came from the memory cache';
  const bits = [s.status ? String(s.status) : 'loaded', s.cache === 'disk' ? 'from cache' : null, s.bytes ? sizeLabel(s.bytes) : null,
    s.start !== null && s.end !== null ? `${Math.max(0, s.end - s.start)} ms` : null];
  return bits.filter(Boolean).join(', ');
}

/**
 * The Load timeline's moments, in time order, all counted from navigation start where the page's
 * clock is known (so they match the browser's own timings), else from the page load's start.
 * DY ready is when both scripts had run; the Consent set row is only for sections with Active
 * Cookie Consent on.
 */
function loadTiming(
  entries: LogEntry[], scripts: ScriptRow[], rel: (t: number) => number, timeOrigin: number | null, t0: number,
  context: NoteEntry | null, uia: DyRequestEntry | null, choose: DyRequestEntry | null,
): LoadTiming {
  const shift = timeOrigin !== null ? timeOrigin - t0 : 0;
  const nav = (relMs: number | null | undefined): number | null => (relMs === null || relMs === undefined ? null : Math.round(relMs - shift));
  const at = (t: number) => nav(rel(t))!;
  const events: TimingEvent[] = [];
  const pre = notesOf(entries, 'link').find((n) => String(dataOf(n.data).rel ?? '').includes('preconnect'));
  if (pre) events.push({ id: 'pre', label: 'Preconnect tags seen', at: at(pre.t) });
  if (context) events.push({ id: 'ctx', label: 'Context set', at: at(context.t) });
  const flags = notesOf(entries, 'load').concat(notesOf(entries, 'objects'))
    .map((n) => dataOf(n.data).activeConsent).filter((x): x is boolean => typeof x === 'boolean');
  const activeConsent = flags.length ? flags.includes(true) : null;
  const consent = notesOf(entries, 'consent')[0];
  if (activeConsent && consent) events.push({ id: 'consent', label: 'Consent set', at: at(consent.t) });
  const dom = notesOf(entries, 'dom-ready').find((n) => dataOf(n.data).html !== true);
  const load = notesOf(entries, 'load')[0];
  const domReady = dom ? at(dom.t) : null;
  const pageLoad = load ? at(load.t) : null;
  if (domReady !== null) events.push({ id: 'dom', label: 'DOM ready', at: domReady });
  if (pageLoad !== null) events.push({ id: 'load', label: 'Page load', at: pageLoad });
  for (const s of scripts) {
    const start = nav(s.start);
    const ran = nav(s.ran);
    if (start !== null) events.push({ id: 'script', label: s.file, file: s.file, at: start, downloaded: nav(s.end ?? s.start), ran });
    else if (ran !== null) events.push({ id: 'script', label: s.file, file: s.file, at: ran, downloaded: null, ran });
  }
  if (uia) events.push({ id: 'uia', label: 'Page view sent', at: at(uia.t) });
  if (choose) events.push({ id: 'api', label: 'First Choose call', at: at(choose.t) });
  events.sort((a, b) => a.at - b.at);
  const both = scripts.length === SCRIPT_FILES.length;
  const rans = scripts.map((s) => nav(s.ran));
  const starts = scripts.map((s) => nav(s.start)).filter((x): x is number => x !== null);
  const ends = scripts.map((s) => nav(s.end)).filter((x): x is number => x !== null);
  return {
    fromNavigation: timeOrigin !== null,
    startedAt: t0,
    ready: both && rans.every((x) => x !== null) ? Math.max(...(rans as number[])) : null,
    starts: starts.length ? Math.min(...starts) : null,
    downloaded: both && ends.length === SCRIPT_FILES.length ? Math.max(...ends) : null,
    domReady,
    pageLoad,
    activeConsent,
    events,
  };
}
