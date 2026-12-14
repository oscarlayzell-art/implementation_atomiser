// Replaying a saved Go-live QA run, driven from the panel that started it. It opens its own
// window, starts as a new visitor unless the TAM said otherwise, and repeats the run's journey in
// order: it opens each page and waits for DY to settle, accepts the cookie banner, repeats the
// clicks DY answered with the choices before them, signs in with the site's test login and
// withdraws consent as the run did. It pauses and asks the TAM to click when a button is missing or
// a scripted click is ignored, hands over at a bot check, and swaps a sold-out product for another
// in its category. It never opens checkout or places an order: at the test order it hands over to
// the TAM. Then the replay is saved as the site's next QA run, so the re-test compare fills in.

import { qaReport, type QaStepId } from '../checks/qa.ts';
import { previousRun, qaRunsKey, type QaRun } from '../checks/qa-runs.ts';
import { reportsOf } from '../checks/findings.ts';
import { targetOfClick, type PlanStep } from '../checks/recording.ts';
import { BURST_MS, dpxEvent, isDpx } from '../checks/signals.ts';
import { dataOf } from '../checks/types.ts';
import { engagementItems } from '../shared/api.ts';
import { alignNotes, logKey, type LogEntry, type NoteEntry } from '../shared/log.ts';
import type { ActResult, LoginResult, ProbeResult, RunControl, ToBackground, ToBridge, UserClick } from '../shared/messages.ts';
import { loginKey, pageKey, pathText, RUN_STATE_KEY, targetText, type StepKind, type StepStatus, type Target, type TestLogin } from '../shared/recheck.ts';
import { hostOf, hostOnSite } from '../shared/site.ts';
import { logMarkOf, readLogMarks } from './log-marks.ts';
import { saveRun } from './qa-store.ts';
import { clearPageStorage, clearSite, storeOfWindow } from './reset.ts';

export type RunPhase = 'running' | 'paused' | 'saving' | 'done';

export interface Pause {
  reason: 'missing' | 'ignored' | 'captcha' | 'login' | 'consent' | 'choice' | 'order' | 'optout';
  /** What the TAM should do, in a sentence. */
  text: string;
  since: number;
}

/** What every panel shows of the replay, kept in session storage while it goes. */
export interface RunState {
  phase: RunPhase;
  site: string;
  /** The saved run being replayed: its ID and start. */
  replayOf: string;
  replayOfSince: number;
  newVisitor: boolean;
  total: number;
  index: number;
  label: string;
  kind: StepKind | null;
  path: string;
  /** What the replay is waiting for, in a few words. */
  wait: string;
  pause: Pause | null;
  tabId: number | null;
  windowId: number | null;
  started: number;
  /** QA steps left out: the test order when the TAM skipped it. */
  skipped: QaStepId[];
  /** The run it was saved as, once it ended. */
  runId: string | null;
  /** How it ended, when it didn't end on its own, or anything else to know. */
  message: string | null;
  /** The replay's panel is alive: others treat a state not refreshed in a while as over. */
  at: number;
}

export interface RunOptions {
  site: string;
  /** The saved run to replay, and the steps of its journey the TAM kept. */
  run: QaRun;
  steps: PlanStep[];
  newVisitor: boolean;
  /** Addresses on the site, so the reset clears storage on each of them. */
  origins: string[];
  /** The window the panel is in: the replay's window opens beside its side panel. */
  fromWindowId: number;
  panelWidth: number;
  version: string;
  /** Product pages to swap in when one is sold out, by category. */
  swaps: Array<{ url: string; category: string | null; pattern: string }>;
}

interface StepResult {
  status: StepStatus;
  note?: string;
  answered?: boolean;
  pause?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const quote = (s: string) => `“${s}”`;

/** How long a page may take to load, and how DY is given time to finish. */
const LOAD_MS = 25_000;
const AFTER_LOAD_MS = 2500;
const QUIET_MS = 1500;
const SETTLE_MAX_MS = 15_000;
const VIEW_WAIT_MS = 8000;
/** A scripted click's answer from DY, and a click of the TAM's. */
const SIGNAL_MS = 4000;
const USER_SIGNAL_MS = 8000;
const BANNER_WAIT_MS = 6000;
const LOGIN_MS = 12_000;
/** A click on content Choose picked: the page it opens, or its Engagement call, this soon. */
const ENGAGE_MS = 5000;
/** Engagements of these types report a click. */
const CLICK_TYPES = new Set(['CLICK', 'SLOT_CLICK']);

class Stopped extends Error {}

export class Runner {
  state: RunState | null = null;
  private listeners = new Set<(s: RunState | null) => void>();
  private flags = { stop: false, skip: false, cont: false };
  private log: LogEntry[] = [];
  private tabGone = false;
  /** When the last step ended: a page opened by address waits out the page-view burst window after it. */
  private stepEnded = 0;
  private beat: ReturnType<typeof setInterval> | undefined;
  /** The journey as replayed: buttons learned from the TAM's clicks replace the old ones. */
  private journey: PlanStep[] = [];

  constructor() {
    chrome.runtime.onMessage.addListener((msg: RunControl) => {
      if (msg?.type === 'run-control' && this.state && this.state.phase !== 'done') this.control(msg.action);
    });
  }

  subscribe(fn: (s: RunState | null) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get busy(): boolean {
    return !!this.state && this.state.phase !== 'done';
  }

  control(action: RunControl['action']): void {
    if (action === 'stop') this.flags.stop = true;
    if (action === 'skip') this.flags.skip = true;
    if (action === 'continue') this.flags.cont = true;
  }

  private set(patch: Partial<RunState>): void {
    if (!this.state) return;
    this.state = { ...this.state, ...patch, at: Date.now() };
    for (const fn of this.listeners) fn(this.state);
    void chrome.storage.session.set({ [RUN_STATE_KEY]: this.state }).catch(() => undefined);
  }

  private send<T>(msg: ToBackground): Promise<T | null> {
    return (chrome.runtime.sendMessage(msg) as Promise<T>).catch(() => null);
  }

  private bridge<T>(msg: ToBridge, ms = 6000): Promise<T | null> {
    const tabId = this.state?.tabId;
    if (tabId === null || tabId === undefined) return Promise.resolve(null);
    return Promise.race([
      (chrome.tabs.sendMessage(tabId, msg) as Promise<T>).catch(() => null),
      sleep(ms).then(() => null),
    ]);
  }

  private check(): void {
    if (this.flags.stop || this.tabGone) throw new Stopped();
  }

  private async readLog(): Promise<LogEntry[]> {
    const tabId = this.state?.tabId;
    if (tabId === null || tabId === undefined || this.tabGone) return this.log;
    const key = logKey(tabId);
    this.log = ((await chrome.storage.session.get(key))[key] ?? this.log) as LogEntry[];
    return this.log;
  }

  async start(opts: RunOptions): Promise<void> {
    if (this.busy) return;
    this.flags = { stop: false, skip: false, cont: false };
    this.log = [];
    this.tabGone = false;
    this.journey = opts.steps.map((s) => ({ ...s }));
    const started = Date.now();
    this.state = {
      phase: 'running',
      site: opts.site,
      replayOf: opts.run.id,
      replayOfSince: opts.run.since,
      newVisitor: opts.newVisitor,
      total: opts.steps.length,
      index: 0,
      label: 'Starting',
      kind: null,
      path: '',
      wait: opts.newVisitor ? 'Clearing this site’s cookies and storage' : 'Opening the replay’s window',
      pause: null,
      tabId: null,
      windowId: null,
      started,
      skipped: [],
      runId: null,
      message: null,
      at: started,
    };
    this.set({});
    this.beat = setInterval(() => this.set({}), 3000);
    let done = 0;
    let message: string | null = null;
    const pauses: string[] = [];
    const problems: string[] = [];
    const onRemoved = (tabId: number) => {
      if (tabId === this.state?.tabId) this.tabGone = true;
    };
    chrome.tabs.onRemoved.addListener(onRemoved);
    try {
      const from = await chrome.windows.get(opts.fromWindowId, { populate: true }).catch(() => null);
      // Started from an incognito window, the replay is incognito too, with that window's cookies.
      const incognito = !!from?.incognito;
      if (opts.newVisitor) {
        const store = await storeOfWindow(opts.fromWindowId);
        await clearSite(opts.site, opts.origins, store);
        // Chrome's reset may not reach an incognito window's storage: clear it from the page the TAM has open.
        const onSite = (t: chrome.tabs.Tab) => {
          const h = t.url ? hostOf(t.url) : null;
          return !!h && hostOnSite(h, opts.site);
        };
        const here = from?.tabs?.find((t) => t.active && onSite(t));
        if (incognito && here?.id !== undefined) await clearPageStorage(here.id, true);
      }
      const win = await chrome.windows.create({ url: 'about:blank', focused: true, type: 'normal', incognito, ...placeBeside(from, opts.panelWidth) });
      const tabId = win?.tabs?.[0]?.id ?? null;
      if (tabId === null || !win) throw new Error('Chrome didn’t open the replay’s window');
      // Marked before its first page: the replay keeps its own run, so the tab makes no visit.
      await this.send({ type: 'run-tab', tabId, on: true });
      this.set({ tabId, windowId: win.id ?? null, started: Date.now() });
      const used = new Set<string>();
      for (let i = 0; i < this.journey.length; i++) {
        this.check();
        const step = this.journey[i];
        this.flags.skip = false;
        this.set({ index: i, label: step.label, kind: step.kind, path: pathText(step.url), wait: '' });
        let r: StepResult;
        try {
          if (step.kind === 'page') r = await this.page(step.url);
          else if (step.kind === 'consent') r = await this.consent(step);
          else if (step.kind === 'login') r = await this.login(step);
          else if (step.kind === 'order') r = await this.order();
          else if (step.kind === 'optout') r = await this.optout(step);
          else r = await this.action(step, opts.swaps, used);
        } catch (e) {
          if (e instanceof Stopped) throw e;
          r = { status: 'failed', note: String(e instanceof Error ? e.message : e) };
        }
        used.add(pageKey(step.url));
        this.stepEnded = Date.now();
        if (r.pause) pauses.push(r.pause);
        if (r.status === 'failed' || (r.status === 'skipped' && r.note && step.kind !== 'order')) problems.push(`${step.label}: ${r.note ?? 'failed'}`);
        done++;
      }
    } catch (e) {
      message = e instanceof Stopped ? (this.tabGone ? 'Stopped: the replay’s window was closed.' : 'Stopped before the end.') : `Stopped: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      chrome.tabs.onRemoved.removeListener(onRemoved);
    }
    const tabId = this.state.tabId;
    if (tabId !== null) await this.send({ type: 'run-pause', tabId, text: null });
    this.set({ phase: 'saving', pause: null, label: 'Saving the replay as a run', path: '', wait: '' });
    let runId: string | null = null;
    try {
      await sleep(this.tabGone ? 0 : 800);
      const raw = await this.readLog();
      // Let the panel draw "Saving" before the work, which holds the page for a moment.
      await sleep(50);
      const since = this.state.started;
      const log = alignNotes(raw).filter((e) => e.t >= since);
      const notes: string[] = [];
      // A new visitor sends no _dyid with its first page. A tab still open on the site can write the old one back.
      const first = log.find((e) => e.k === 'page' && !e.speculative);
      if (opts.newVisitor && first?.k === 'page' && first.sentDyCookies.includes('_dyid')) {
        notes.push('Not a new visitor after all: the first page sent a _dyid. Another tab on the site may have written it back, so close those tabs before the next replay.');
      }
      if (log.some((e) => e.k === 'page' && !e.speculative)) {
        const skipped = this.state.skipped;
        const logMark = logMarkOf(reportsOf(log).api, readLogMarks());
        const report = qaReport(log, since, skipped, logMark);
        const key = qaRunsKey(opts.site);
        const runs = ((await chrome.storage.local.get(key))[key] ?? []) as QaRun[];
        const run = await saveRun({
          site: opts.site,
          log,
          report,
          skipped,
          endedBy: 'replay',
          version: opts.version,
          before: previousRun(runs, since),
          logMark,
          journey: this.journey,
          replay: {
            of: opts.run.since,
            steps: this.journey.length,
            done,
            newVisitor: opts.newVisitor && !notes.length,
            pauses,
            problems,
            ...(message ? { stopped: message } : {}),
          },
        });
        runId = run.id;
      } else if (!message) message = 'Nothing loaded in the replay’s window, so nothing was saved.';
      if (notes.length) message = [message, ...notes].filter(Boolean).join(' ');
      // A replay that went to the end closes its window; one that stopped stays open, to see where.
      const complete = done === this.journey.length && !this.flags.stop && !this.tabGone;
      if (complete && runId && this.state.windowId !== null) await chrome.windows.remove(this.state.windowId).catch(() => undefined);
    } catch (e) {
      message = `${message ?? ''} The replay couldn’t be kept: ${e instanceof Error ? e.message : String(e)}`.trim();
    }
    clearInterval(this.beat);
    this.set({ phase: 'done', runId, message, label: message ? 'Stopped' : 'Done', wait: '' });
  }

  // ---- Steps ---------------------------------------------------------------------------------

  /** Open a page and give DY time to finish: its page view, then quiet on DY's hosts. */
  private async page(url: string): Promise<StepResult> {
    const tabId = this.state!.tabId!;
    // The replay opens the page by its address, with no click. Opened within the burst window of the
    // last page view, it would read as a page that loaded itself again: wait the window out first.
    const since = Date.now() - this.stepEnded;
    if (this.stepEnded && since < BURST_MS + 200) await sleep(BURST_MS + 200 - since);
    const t0 = Date.now();
    this.set({ wait: 'Loading the page' });
    await chrome.tabs.update(tabId, { url });
    const loaded = await this.waitLoad(t0);
    if (!loaded) return { status: 'failed', note: 'The page didn’t finish loading in 25 seconds.' };
    await this.settle(loaded);
    const p = await this.probe(null);
    if (p?.captcha) {
      const text = `${p.captcha.charAt(0).toUpperCase()}${p.captcha.slice(1)} is showing. Get past it in the replay’s window: the run carries on by itself.`;
      const went = await this.pauseUntil('captcha', text, async () => !(await this.probe(null))?.captcha);
      if (!went) return { status: 'skipped', note: `Skipped at ${p.captcha}.`, pause: `Handed over at ${p.captcha}.` };
      await this.settle(Date.now());
      return { status: 'done', pause: `Handed over at ${p.captcha} on ${pathText(url)}, and you got past it.` };
    }
    return { status: 'done' };
  }

  /** The tab finished loading and the watcher saw the page's load event. Returns when, or null. */
  private async waitLoad(t0: number): Promise<number | null> {
    const tabId = this.state!.tabId!;
    const until = t0 + LOAD_MS;
    let completeAt: number | null = null;
    while (Date.now() < until) {
      this.check();
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) throw new Stopped();
      const log = await this.readLog();
      const load = log.find((e) => e.k === 'note' && e.kind === 'load' && e.t >= t0 - 500);
      if (load) return load.t;
      if (tab.status === 'complete' && !tab.pendingUrl) {
        completeAt ??= Date.now();
        // A page the watcher can't run in (another site): carry on once the tab is done.
        if (Date.now() - completeAt > 4000) return completeAt;
      } else completeAt = null;
      await sleep(300);
    }
    return null;
  }

  /** At least a moment after the load, DY's page view seen (or a wait for it), then no DY request for a while. */
  private async settle(loadedAt: number): Promise<void> {
    this.set({ wait: 'Waiting for DY: page view, events and Choose' });
    const until = loadedAt + SETTLE_MAX_MS;
    while (Date.now() < until) {
      this.check();
      const log = await this.readLog();
      const dy = log.filter((e) => e.k === 'dy' && e.t >= loadedAt - 3000);
      const view = dy.some((e) => e.k === 'dy' && e.kind === 'pageview');
      const lastDy = Math.max(loadedAt, ...dy.map((e) => (e.k === 'dy' ? (e.tEnd ?? e.t) : e.t)));
      const since = Date.now() - loadedAt;
      if (since >= AFTER_LOAD_MS && (view || since >= VIEW_WAIT_MS) && Date.now() - lastDy >= QUIET_MS) return;
      await sleep(400);
    }
  }

  private probe(consent: Target | null): Promise<ProbeResult | null> {
    return this.bridge<ProbeResult>({ type: 'rc-probe', consent });
  }

  /** Whether DY answered since t0: an event by its key, consent (or DY's first cookie), or a sign-in. */
  private answered(log: LogEntry[], t0: number, signal: string): boolean {
    if (signal === 'consent') {
      return log.some(
        (e) =>
          e.t > t0 &&
          ((e.k === 'note' && e.kind === 'consent-changed' && dataOf(dataOf(e.data).value).accepted === true) ||
            (e.k === 'cookie-change' && !e.removed && e.cookie.name === '_dyid')),
      );
    }
    if (signal === 'optout') {
      return log.some(
        (e) =>
          e.t > t0 &&
          ((e.k === 'note' && e.kind === 'consent-changed' && dataOf(dataOf(e.data).value).accepted === false) ||
            (e.k === 'cookie-change' && e.removed && e.cookie.name === '_dyid_server')),
      );
    }
    if (signal === 'engagement') {
      return log.some((e) => e.t > t0 && ((e.k === 'page' && !e.speculative) || (e.k === 'dy' && e.kind === 'engagement-api' && engagementItems(e.body?.value).some((i) => CLICK_TYPES.has(i.type)))));
    }
    if (signal === 'order') return log.some((e) => e.t > t0 && isDpx(e) && dpxEvent(e).dyType === 'purchase-v1');
    if (signal === 'login' || signal === 'event:login-v1') {
      return log.some((e) => e.t > t0 && ((e.k === 'page' && !e.speculative) || (isDpx(e) && dpxEvent(e).dyType === 'login-v1')));
    }
    const key = signal.replace(/^event:/, '');
    return log.some((e) => e.t > t0 && isDpx(e) && (dpxEvent(e).dyType ?? dpxEvent(e).name) === key);
  }

  private async waitAnswer(t0: number, signal: string, ms: number): Promise<boolean> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      this.check();
      if (this.answered(await this.readLog(), t0, signal)) return true;
      await sleep(300);
    }
    return this.answered(await this.readLog(), t0, signal);
  }

  /** Wait while the TAM does something in the run's window, until done() says so, or they skip. */
  private async pauseUntil(reason: Pause['reason'], text: string, done: () => Promise<boolean>): Promise<boolean> {
    const tabId = this.state!.tabId!;
    this.flags.skip = false;
    this.flags.cont = false;
    this.set({ phase: 'paused', pause: { reason, text, since: Date.now() } });
    await this.send({ type: 'run-pause', tabId, text });
    try {
      for (;;) {
        this.check();
        if (this.flags.skip) return false;
        await this.readLog();
        if (this.flags.cont || (await done())) return true;
        await sleep(500);
      }
    } finally {
      this.flags.skip = false;
      this.flags.cont = false;
      await this.send({ type: 'run-pause', tabId, text: null });
      this.set({ phase: 'running', pause: null });
    }
  }

  /** The TAM's own click in the run's window after a moment, from the log. */
  private clickSince(t0: number): (NoteEntry & { data: UserClick }) | null {
    const c = this.log.find((e) => e.k === 'note' && e.kind === 'user-click' && e.t > t0);
    return (c as (NoteEntry & { data: UserClick }) | undefined) ?? null;
  }

  private async consent(step: PlanStep): Promise<StepResult> {
    const target = step.action?.target ?? null;
    this.set({ wait: 'Looking for the cookie banner' });
    const until = Date.now() + BANNER_WAIT_MS;
    let p: ProbeResult | null = null;
    while (Date.now() < until) {
      this.check();
      p = await this.probe(target);
      if (p?.consent.found) break;
      await sleep(500);
    }
    if (!p?.consent.found) return { status: 'skipped', note: 'No cookie banner showed.' };
    const t0 = Date.now();
    let r: ActResult | null = null;
    if (p.consent.which === 'recorded' && target) r = await this.bridge<ActResult>({ type: 'rc-act', target });
    if (!r?.done) r = await this.bridge<ActResult>({ type: 'rc-consent' });
    this.set({ wait: 'Waiting for DY to set its cookies' });
    if (r?.done && (await this.waitAnswer(t0, 'consent', SIGNAL_MS))) return { status: 'done', answered: true };
    const gone = r?.done && !(await this.probe(target))?.consent.found;
    if (gone) return { status: 'done', answered: false, note: 'The banner closed, but DY set no cookie and saw no consent change.' };
    const since = Date.now();
    const went = await this.pauseUntil('consent', 'Accept the cookie banner in the replay’s window. The run carries on after your click.', async () => !!this.clickSince(since) && (this.answered(this.log, since, 'consent') || !(await this.probe(target))?.consent.found));
    if (!went) return { status: 'skipped', note: 'The cookie banner wasn’t accepted.', pause: 'Paused at the cookie banner, and you skipped it.' };
    const click = this.clickSince(since);
    if (click) this.learn(step, targetOfClick(click.data));
    return { status: 'learned', answered: this.answered(this.log, since, 'consent'), pause: `Paused at the cookie banner: you accepted it${click ? ` with ${quote(click.data.text || click.data.tag)}` : ''}, and the run learned the button.` };
  }

  /** The TAM's click showed a new button: the saved journey keeps it for the next replay. */
  private learn(step: PlanStep, target: Target): void {
    if (!step.action) return;
    step.action = { ...step.action, target, learned: Date.now() };
  }

  private async onPage(url: string): Promise<void> {
    const tab = await chrome.tabs.get(this.state!.tabId!).catch(() => null);
    if (tab?.url && pageKey(tab.url) === pageKey(url)) return;
    const r = await this.page(url);
    if (r.status === 'failed') throw new Error(r.note ?? 'The page didn’t load.');
  }

  /** Add to Cart, or another recorded click: the choices before it, then it, then DY's answer. */
  private async action(step: PlanStep, swaps: RunOptions['swaps'], used: Set<string>): Promise<StepResult> {
    const a = step.action!;
    await this.onPage(step.url);
    const choose = async () => {
      for (const b of a.before) {
        this.check();
        this.set({ wait: `Choosing ${quote(targetText(b))}` });
        await this.bridge<ActResult>({ type: 'rc-act', target: b });
        await sleep(500);
      }
    };
    await choose();
    this.set({ wait: `Clicking ${quote(targetText(a.target))}` });
    let t0 = Date.now();
    let r = await this.bridge<ActResult>({ type: 'rc-act', target: a.target, asVisitor: true });
    let swapped: string | null = null;
    if (step.kind === 'cart' && (!r?.done && (r?.error === 'disabled' || r?.error === 'missing'))) {
      const p = await this.probe(null);
      const other = r?.error === 'disabled' || p?.soldOut ? swaps.find((s) => !used.has(pageKey(s.url)) && pageKey(s.url) !== pageKey(step.url) && (step.category ? s.category === step.category : s.pattern === step.pattern)) : undefined;
      if (other) {
        used.add(pageKey(other.url));
        swapped = pathText(other.url);
        this.set({ wait: `Sold out: trying ${swapped}` });
        await this.onPage(other.url);
        await choose();
        t0 = Date.now();
        r = await this.bridge<ActResult>({ type: 'rc-act', target: a.target, asVisitor: true });
      }
    }
    if (r?.error === 'order' || r?.error === 'payment') return { status: 'skipped', note: r.error === 'order' ? 'Not clicked: it would place an order.' : 'Not clicked: the page takes card details.' };
    const swapNote = swapped ? `${pathText(step.url)} was sold out, so ${swapped} stood in for the ${a.label}.` : undefined;
    if (r?.done && a.signal === 'engagement') {
      // The click opens a page, or reports itself: the QA step judges the Engagement call, so no pause here.
      this.set({ wait: 'Waiting for the page the click opens' });
      const moved = await this.waitAnswer(t0, 'engagement', ENGAGE_MS);
      const loaded = moved ? await this.waitLoad(t0) : null;
      if (loaded) await this.settle(loaded);
      return { status: 'done', answered: moved };
    }
    if (r?.done) {
      this.set({ wait: `Waiting for DY’s ${a.label} event` });
      if (await this.waitAnswer(t0, a.signal, SIGNAL_MS)) return { status: swapped ? 'swapped' : 'done', answered: true, ...(swapNote ? { note: swapNote } : {}) };
    }
    // Pause: the button moved, several match, or the page ignored a scripted click.
    const what = quote(targetText(a.target));
    const why = r?.done ? `the page ignored the scripted click on ${what}` : r?.error === 'several' ? `several elements read ${what}` : `${what} wasn’t found`;
    const tab = await chrome.tabs.get(this.state!.tabId!).catch(() => null);
    const where = tab?.url ? pathText(tab.url) : pathText(step.url);
    const text = r?.done
      ? `The page ignored the scripted click on ${what}. Click it yourself in the replay’s window: the run carries on after your click.`
      : `Can’t find ${what} on this page${r?.error === 'several' ? ' (several match)' : ''}. Click it yourself in the replay’s window: the run learns the new button and carries on.`;
    const since = Date.now();
    let heard = false;
    const went = await this.pauseUntil(r?.done ? 'ignored' : 'missing', text, async () => {
      const c = this.clickSince(since);
      if (!c) return false;
      heard = this.answered(this.log, c.t - 50, a.signal);
      return heard || Date.now() - c.t > USER_SIGNAL_MS;
    });
    if (!went) return { status: 'skipped', note: `Skipped: ${why}.`, pause: `Paused: ${why} on ${where}, and you skipped the step.` };
    const click = this.clickSince(since);
    heard ||= this.answered(await this.readLog(), since, a.signal);
    const learned = !!click && !r?.done;
    if (click && learned) this.learn(step, targetOfClick(click.data));
    const yours = click ? `You clicked ${quote(click.data.text || click.data.tag)}` : 'You carried on';
    return {
      status: learned ? 'learned' : 'done',
      answered: heard,
      note: heard ? swapNote : `DY sent no ${a.label} event after your click.`,
      pause: `Paused: ${why} on ${where}. ${yours}${learned ? ', and the run learned the new button' : ''}.`,
    };
  }

  /** The test order: never placed by the replay. The TAM places it in the replay's window, or skips it. */
  private async order(): Promise<StepResult> {
    const since = Date.now();
    const went = await this.pauseUntil(
      'order',
      'The replay reached the test order and stopped, as it never places an order. Place the test order in the replay’s window yourself, then carry on. Or skip it, and Confirmation stays not re-tested.',
      async () => this.answered(this.log, since, 'order'),
    );
    if (!went) {
      this.set({ skipped: [...new Set([...(this.state?.skipped ?? []), 'confirmation' as QaStepId])] });
      return { status: 'skipped', note: 'You skipped the test order.', pause: 'Handed you the test order, and you skipped it.' };
    }
    // Give the confirmation page time to send its purchase.
    const loaded = await this.waitLoad(since);
    if (loaded) await this.settle(loaded);
    return { status: 'done', answered: this.answered(await this.readLog(), since, 'order'), pause: 'Handed you the test order, and you placed it.' };
  }

  /** Withdraw consent as the run did: the clicks on the way (Cookie settings, say), then the one that opted out. */
  private async optout(step: PlanStep): Promise<StepResult> {
    const a = step.action;
    await this.onPage(step.url);
    const t0 = Date.now();
    let r: ActResult | null = null;
    if (a) {
      for (const b of a.before) {
        this.check();
        this.set({ wait: `Clicking ${quote(targetText(b))}` });
        await this.bridge<ActResult>({ type: 'rc-act', target: b });
        await sleep(800);
      }
      this.set({ wait: `Clicking ${quote(targetText(a.target))}` });
      r = await this.bridge<ActResult>({ type: 'rc-act', target: a.target, asVisitor: true });
      this.set({ wait: 'Waiting for DY to hear consent withdrawn' });
      if (r?.done && (await this.waitAnswer(t0, 'optout', SIGNAL_MS))) return { status: 'done', answered: true };
    }
    const since = Date.now();
    const went = await this.pauseUntil('optout', 'Withdraw consent yourself in the replay’s window (the cookie settings, then reject). The replay carries on once DY hears it.', async () => this.answered(this.log, since, 'optout'));
    if (!went) return { status: 'skipped', note: 'Consent wasn’t withdrawn.', pause: 'Paused at the opt-out, and you skipped it.' };
    const click = this.clickSince(since);
    if (click && a) this.learn(step, targetOfClick(click.data));
    return { status: click && a ? 'learned' : 'done', answered: true, pause: 'Paused at the opt-out: you withdrew consent yourself.' };
  }

  private async login(step: PlanStep): Promise<StepResult> {
    const a = step.action!;
    const creds = ((await chrome.storage.local.get(loginKey(this.state!.site)))[loginKey(this.state!.site)] ?? null) as TestLogin | null;
    if (!creds?.user || !creds.password) return { status: 'skipped', note: 'No test login saved for this site.' };
    const r0 = await this.page(step.url);
    if (r0.status === 'failed') return r0;
    for (const b of a.before) {
      await this.bridge<ActResult>({ type: 'rc-act', target: b });
      await sleep(600);
    }
    this.set({ wait: 'Signing in with the test login' });
    const t0 = Date.now();
    const r = a.login ? await this.bridge<LoginResult>({ type: 'rc-login', login: a.login, user: creds.user, password: creds.password, asVisitor: true }) : null;
    if (r?.submitted && (await this.waitAnswer(t0, 'login', LOGIN_MS))) {
      const loaded = await this.waitLoad(t0);
      if (loaded) await this.settle(loaded);
      return { status: 'done', answered: true };
    }
    const since = Date.now();
    const went = await this.pauseUntil(
      'login',
      `Sign in yourself in the replay’s window${r?.error ? ` (the run couldn’t: ${r.error})` : ''}. The run carries on once the next page loads.`,
      async () => this.answered(await this.readLog(), since, 'login'),
    );
    if (!went) return { status: 'skipped', note: 'The test login didn’t go through.', pause: 'Paused at the sign-in, and you skipped it.' };
    const loaded = await this.waitLoad(since);
    if (loaded) await this.settle(loaded);
    return { status: 'done', answered: true, pause: 'Paused at the sign-in: you signed in yourself.' };
  }
}

/** The replay's window, to the left of the panel's window's side panel, so both stay on screen. */
export function placeBeside(from: chrome.windows.Window | null, panelWidth: number): chrome.windows.CreateData {
  if (!from || from.left === undefined || from.top === undefined || !from.width || !from.height) return { width: 1200, height: 860 };
  const width = from.width - panelWidth - 24;
  if (width >= 800) return { left: from.left, top: from.top, width, height: from.height };
  return { left: from.left + 40, top: from.top + 40, width: Math.max(800, from.width - 80), height: Math.max(600, from.height - 80) };
}


export const runner = new Runner();

/** Every address the run's journey opened, for the reset to clear each origin's storage. */
export function originsOf(steps: Array<{ url: string }>, extra: string[] = []): string[] {
  const out = new Set<string>();
  for (const url of [...steps.map((p) => p.url), ...extra]) {
    try {
      out.add(new URL(url).origin);
    } catch {
      // not an address
    }
  }
  return [...out];
}
