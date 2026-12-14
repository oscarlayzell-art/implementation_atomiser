// The fix list (fixes.ts) as the Share menu hands it over: the business review for email and as a
// report file, a ticket per fix in Markdown, and a brief for the developers' coding assistant in
// Markdown and JSON. Business and developer times are in the panel's time zone; the assistant's
// are in UTC. DY's IDs are left as they are; the test login is never in the fix list. Pure, so
// it's tested in Node.
//
// Every output says what was tested (testedBlock): the steps that passed, the ones with a fix or a
// question, the ones not tested with the reason, and what the check can't see. Check IDs stay in
// the assistant's JSON: people read "From the Identity step" (14 Dec 2026).

import { stepsText, type Code, type FixItem, type FixList, type FixQuestion, type TestedStep } from './fixes.ts';

export interface ShareOptions {
  timeZone?: string;
  /** The TAM's own words for the top of the review. Left out when empty. */
  note?: string;
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const count = (n: number): string => WORDS[n] ?? String(n);
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const list = (items: string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** `code` marks to <code>, everything else escaped. */
function inline(s: string, codeStyle = ''): string {
  return escapeHtml(s).replace(/`([^`]+)`/g, (_m, c: string) => `<code${codeStyle ? ` style="${codeStyle}"` : ''}>${c}</code>`);
}

/** `code` marks dropped, for plain text. */
function plain(s: string): string {
  return s.replace(/`([^`]+)`/g, '$1');
}

function fmt(t: number, timeZone: string | undefined, o: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-GB', { ...o, timeZone }).format(t);
}

function zoneName(t: number, timeZone?: string): string {
  const part = new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'short' }).formatToParts(t).find((p) => p.type === 'timeZoneName');
  return part?.value ?? '';
}

/** "13 Dec 2026, 11:53 to 11:57 GMT". */
export function whenText(l: FixList, timeZone?: string, zone = true): string {
  if (l.from === null || l.to === null) return 'Not dated';
  const date = fmt(l.from, timeZone, { day: 'numeric', month: 'short', year: 'numeric' });
  const hm = (t: number) => fmt(t, timeZone, { hour: '2-digit', minute: '2-digit', hour12: false });
  const span = hm(l.from) === hm(l.to) ? hm(l.from) : `${hm(l.from)} to ${hm(l.to)}`;
  return `${date}, ${span}${zone ? ` ${zoneName(l.from, timeZone)}` : ''}`;
}

const loadsText = (n: number): string => `${n} page ${n === 1 ? 'load' : 'loads'}`;

const PRIORITY_NAME = { high: 'High', medium: 'Medium', low: 'Low' } as const;
const PAGE_NAME: Record<FixItem['page'], string> = { setup: 'Setup', context: 'Context', events: 'Events', api: 'API calls', identity: 'Identity', errors: 'Errors' };

/**
 * The priority a fix goes out with: once the account manager has set one on any fix, a fix with
 * none reads as Medium. With none set anywhere, no output names a priority.
 */
export function sharedPriority(l: Pick<FixList, 'fixes'>, f: FixItem): 'high' | 'medium' | 'low' | null {
  return l.fixes.some((x) => x.priority) ? f.priority ?? 'medium' : null;
}

// ---- What we tested ----------------------------------------------------------------------------------

/** What a step that wasn't tested leaves uncovered: "so Purchase is not covered". */
const COVERS: Partial<Record<TestedStep['id'], string>> = { product: 'Add to Cart', confirmation: 'Purchase', login: 'Login and Signup', engagement: 'clicks on API campaigns' };

export interface TestedBlock {
  /** "Chrome, new visitor, consent accepted": how the visit was made, as far as the log shows. */
  conditions: string;
  /** "Seen pass" / "Needs a fix" / "A question for you" / "Not tested" / "Outside this check"… */
  lines: Array<{ label: string; text: string }>;
  /** One line, for the foot of a ticket. */
  short: string;
  /** The steps not tested, each with why and what that leaves uncovered. */
  open: Array<{ title: string; why: string; covers: string | null }>;
}

const lowerFirst = (t: string): string => (/^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t);

/** A step left out of "Not tested": optional, and nobody tried it or said why not. */
const untried = (st: TestedStep): boolean => !!st.optional && st.outcome === 'not-tested' && !!st.why?.startsWith('optional');

export function testedBlock(l: FixList): TestedBlock {
  const steps = l.tested ?? [];
  const title = (st: TestedStep): string => `${st.title}${st.from ? ` (from ${st.from})` : ''}`;
  const names = (xs: TestedStep[]): string => `${xs.map(title).join(', ')}.`;
  const fixIds = new Set(l.fixes.flatMap((f) => (f.steps ?? []).map((x) => x.id)));
  const askIds = new Set(l.questions.flatMap((q) => (q.steps ?? []).map((x) => x.id)));
  const pass = steps.filter((st) => st.outcome === 'ok');
  const fix = steps.filter((st) => (st.outcome === 'differs' || st.outcome === 'missed') && fixIds.has(st.id));
  const ask = steps.filter((st) => askIds.has(st.id) && st.outcome !== 'ok' && !fix.includes(st));
  const open = steps.filter((st) => ['not-tested', 'cannot-tell', 'blocked', 'togo'].includes(st.outcome) && !ask.includes(st) && !untried(st));
  const why = (st: TestedStep): string => (st.outcome === 'blocked' ? lowerFirst(st.word) : lowerFirst(st.why ?? 'not reached in this run'));
  const uncovered = open.map((st) => COVERS[st.id]).filter((x): x is string => !!x);
  const lines: TestedBlock['lines'] = [];
  if (!steps.length) lines.push({ label: 'Checked', text: `what this visit did, on ${loadsText(l.loads)}. No Go-live QA journey was run, so anything the visit didn’t do is not covered.` });
  if (pass.length) lines.push({ label: 'Seen pass', text: names(pass) });
  if (fix.length) lines.push({ label: 'Needs a fix', text: names(fix) });
  if (ask.length) lines.push({ label: 'A question for you', text: names(ask) });
  if (open.length) {
    lines.push({
      label: 'Not tested',
      text: `${list(open.map((st) => `${title(st)} (${why(st)})`))}${uncovered.length ? `, so ${list(uncovered)} ${uncovered.length === 1 && !/ and /.test(uncovered[0]) ? 'is' : 'are'} not covered` : ''}.`,
    });
  }
  const other = (l.events ?? []).filter((e) => !e.validated);
  if (other.length) lines.push({ label: 'Seen, not validated', text: `${list(other.map((e) => `${e.name}${e.count > 1 ? ` (${e.count})` : ''}`))}. DY received ${other.length === 1 && other[0].count === 1 ? 'this event' : 'these events'}; this check doesn’t validate ${other.length === 1 && other[0].count === 1 ? 'its' : 'their'} properties.` });
  const lngs = l.languages ?? [];
  if (lngs.length) lines.push({ label: 'Language', text: `\`lng\` was ${list(lngs.map((x) => `\`${x.lng}\` on ${x.pages} ${x.pages === 1 ? 'page' : 'pages'}`))}. Not validated: it should match each product feed’s locale.` });
  lines.push({ label: 'Outside this check', text: 'the product feed, and calls your server makes to DY.' });
  const conditions = (l.conditions ?? []).join(', ');
  const short = `${capital([...(l.conditions ?? []), loadsText(l.loads)].join(', '))}.${open.length ? ` Not tested: ${list(open.map((st) => `${COVERS[st.id] ?? title(st)} (${why(st)})`))}.` : steps.length ? '' : ' No Go-live QA journey was run.'}`;
  return { conditions, lines, short, open: open.map((st) => ({ title: title(st), why: why(st), covers: COVERS[st.id] ?? null })) };
}

const blockLabel = (label: string): string => (label === 'Checked' ? 'Checked:' : `${label}:`);

function testedMarkdown(l: FixList): string[] {
  return ['**What we tested**', '', ...testedBlock(l).lines.map((x) => `- **${blockLabel(x.label)}** ${x.text}`)];
}

function testedText(l: FixList): string[] {
  return ['WHAT WE TESTED', ...testedBlock(l).lines.map((x) => `- ${blockLabel(x.label)} ${plain(x.text)}`)];
}

/**
 * Business: grouped by priority once the account manager has set one (the list is already High
 * first), else by outcome, in the order of the fix list, numbered across groups.
 */
function groups(l: FixList): Array<{ name: string; items: Array<{ n: number; fix: FixItem }> }> {
  const out: Array<{ name: string; items: Array<{ n: number; fix: FixItem }> }> = [];
  const byPriority = l.fixes.some((f) => f.priority);
  l.fixes.forEach((fix, i) => {
    const name = byPriority ? `${PRIORITY_NAME[fix.priority ?? 'medium']} priority` : fix.group;
    let g = out.find((x) => x.name === name);
    if (!g) out.push((g = { name, items: [] }));
    g.items.push({ n: i + 1, fix });
  });
  return out;
}

/** "13 Dec 2026, 11:53". */
function stamp(t: number, timeZone?: string): string {
  return `${fmt(t, timeZone, { day: 'numeric', month: 'short', year: 'numeric' })}, ${fmt(t, timeZone, { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}

/** Against the last run: still there since it, or not re-checked this time. */
function retestLine(f: FixItem, timeZone?: string): string | null {
  if (f.retest === 'untested') return `Not re-checked this time: still open from ${f.since ? `our check on ${stamp(f.since, timeZone)}` : 'our last check'}`;
  if (f.since) return `Still there since our check on ${stamp(f.since, timeZone)}`;
  return null;
}

export function businessMeta(l: FixList, f: FixItem, timeZone?: string, withPriority = true): string {
  const p = sharedPriority(l, f);
  // A fix carried over from the last check wasn't seen in this one: its line says so instead.
  return [withPriority && p ? `Priority: ${PRIORITY_NAME[p]}` : null, f.retest === 'untested' ? null : f.business.seen, f.business.who, f.business.effort ? `Usual effort: ${f.business.effort}` : null, retestLine(f, timeZone)].filter(Boolean).join(' · ');
}

/** "Two fixes are confirmed since our check on 13 Dec 2026, 11:53." Empty without a re-test. */
function sinceText(l: FixList, timeZone?: string): string {
  const r = l.review;
  if (!r?.against) return '';
  const confirmed = r.fixed.filter((f) => f.by === 'retest').length;
  const when = stamp(r.against.since, timeZone);
  if (!confirmed) return `Nothing is confirmed fixed yet since our check on ${when}.`;
  return `${capital(count(confirmed))} ${confirmed === 1 ? 'fix is' : 'fixes are'} confirmed since our check on ${when}.`;
}

/** The summary, led by what a re-test confirmed. */
export function summaryOf(l: FixList, timeZone?: string): string {
  return [sinceText(l, timeZone), l.summary].filter(Boolean).join(' ');
}

/** Done fixes: confirmed by a re-test, or marked done by the account manager. */
function fixedItems(l: FixList, timeZone?: string): Array<{ title: string; how: string }> {
  return (l.review?.fixed ?? []).map((f) => ({
    title: f.title,
    how: f.by === 'retest'
      ? `${f.at ? `Confirmed ${stamp(f.at, timeZone)}: ` : 'Confirmed in this check: '}${f.how}`
      : `Marked done by your DY contact${f.at ? ` on ${stamp(f.at, timeZone)}` : ''}. A re-check will confirm it.`,
  }));
}

function fixedHeading(l: FixList): string {
  return l.review?.against ? 'Fixed since our last check' : 'Done';
}

/** "From the Identity step", shared from Go-live QA; else the page that shows it. Never a check ID. */
export function fromText(f: FixItem): string {
  return f.steps?.length ? `From ${stepsText(f.steps)}` : `Found on the ${PAGE_NAME[f.page]} page`;
}

export function developerMeta(l: FixList, f: FixItem, i: number, timeZone?: string): string {
  const p = sharedPriority(l, f);
  return [
    `Fix ${i + 1} of ${l.fixes.length}`,
    p ? `Priority: ${PRIORITY_NAME[p]}` : null,
    fromText(f),
    f.retest === 'untested' ? null : f.developer.seen,
    `Who: ${f.developer.who.charAt(0).toLowerCase()}${f.developer.who.slice(1)}`,
    f.developer.effort ? `Usual effort: ${f.developer.effort}` : null,
    retestLine(f, timeZone),
  ].filter(Boolean).join(' · ');
}

export function reviewTitle(l: FixList): string {
  return `Dynamic Yield implementation review: ${l.host ?? 'this site'}`;
}

export function reviewMeta(l: FixList, o: ShareOptions): string {
  return [`Checked on ${whenText(l, o.timeZone)}`, loadsText(l.loads), testedBlock(l).conditions || null, l.tool, l.source ? `Read from ${l.source}` : null].filter(Boolean).join(' · ');
}

// ---- Copy for email: rich text with inline styles (mail apps drop <style>), and plain text --------

const E = {
  body: 'font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.5; color: #1d1f1c;',
  h2: 'margin: 0 0 2px; font-size: 20px; font-weight: 700;',
  meta: 'margin: 0 0 14px; font-size: 12px; color: #5b6158;',
  h3: 'margin: 18px 0 6px; font-size: 16px; font-weight: 700;',
  group: 'margin: 14px 0 4px; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #5b6158; font-weight: 700;',
  title: 'margin: 0 0 3px; font-size: 15px; font-weight: 700;',
  p: 'margin: 0 0 4px;',
  small: 'margin: 0 0 4px; font-size: 12px; color: #5b6158;',
  muted: 'color: #5b6158;',
  code: 'font-family: Consolas, Menlo, monospace; font-size: 0.92em; background: #eef0ec; padding: 0 4px; border-radius: 3px;',
};

export function emailHtml(l: FixList, o: ShareOptions = {}): string {
  const c = E.code;
  const parts: string[] = [];
  parts.push(`<div style="${E.body}">`);
  if (o.note?.trim()) parts.push(`<p style="${E.p}">${escapeHtml(o.note.trim()).replace(/\n/g, '<br>')}</p><hr style="border: 0; border-top: 1px solid #d5d9d2; margin: 14px 0;">`);
  parts.push(`<h2 style="${E.h2}">${escapeHtml(reviewTitle(l))}</h2>`);
  parts.push(`<p style="${E.meta}">${escapeHtml(reviewMeta(l, o))}</p>`);
  parts.push(`<h3 style="${E.h3}">Summary</h3><p style="${E.p}">${inline(summaryOf(l, o.timeZone), c)}</p>`);
  parts.push(`<h3 style="${E.h3}">What we tested</h3><ul style="margin: 0; padding-left: 20px;">`);
  for (const x of testedBlock(l).lines) parts.push(`<li style="margin: 0 0 3px;"><b>${escapeHtml(blockLabel(x.label))}</b> ${inline(x.text, c)}</li>`);
  parts.push('</ul>');
  if (l.working.length) {
    parts.push(`<h3 style="${E.h3}">What’s working</h3><ul style="margin: 0; padding-left: 20px;">`);
    for (const w of l.working) parts.push(`<li style="margin: 0 0 3px;">${inline(w, c)}</li>`);
    parts.push('</ul>');
  }
  if (l.fixes.length) {
    parts.push(`<h3 style="${E.h3}">What to fix</h3>`);
    for (const g of groups(l)) {
      parts.push(`<p style="${E.group}">${escapeHtml(g.name)}</p>`);
      for (const { n, fix } of g.items) {
        parts.push(`<p style="${E.title}">${n}. ${inline(fix.business.title, c)}</p>`);
        parts.push(`<p style="${E.p}">${inline(fix.business.why, c)}</p>`);
        parts.push(`<p style="${E.small}">${inline(businessMeta(l, fix, o.timeZone), c)}</p>`);
        parts.push(`<p style="margin: 0 0 12px;"><span style="${E.muted}">Done when</span> ${inline(fix.business.done, c)}</p>`);
      }
    }
  }
  const done = fixedItems(l, o.timeZone);
  if (done.length) {
    parts.push(`<h3 style="${E.h3}">${fixedHeading(l)}</h3>`);
    for (const d of done) parts.push(`<p style="${E.p}"><b>✓ ${inline(d.title, c)}</b><br><span style="${E.muted}">${inline(d.how, c)}</span></p>`);
  }
  if (l.questions.length) {
    parts.push(`<h3 style="${E.h3}">${l.questions.length === 1 ? 'Question' : 'Questions'} for your team</h3>`);
    for (const q of l.questions) parts.push(`<p style="${E.p}"><b>${escapeHtml(q.title)}</b> ${inline(q.business, c)}</p>`);
  }
  parts.push(`<h3 style="${E.h3}">Next steps</h3><ul style="margin: 0; padding-left: 20px;">`);
  for (const s of nextSteps(l)) parts.push(`<li style="margin: 0 0 3px;">${escapeHtml(s)}</li>`);
  parts.push('</ul></div>');
  return parts.join('\n');
}

function nextSteps(l: FixList): string[] {
  return [
    ...(l.fixes.some((f) => f.priority === 'high') ? [`Start with the high-priority ${l.fixes.filter((f) => f.priority === 'high').length === 1 ? 'fix' : 'fixes'}.`] : []),
    ...(l.fixes.length ? ['Your developers get one ticket per fix, with the evidence and how to check it.'] : []),
    l.fixes.length ? 'Once the fixes are live, we’ll re-run this check and send an updated review showing what’s fixed.' : 'We’ll re-run this check after your next release.',
  ];
}

export function emailText(l: FixList, o: ShareOptions = {}): string {
  const out: string[] = [];
  if (o.note?.trim()) out.push(o.note.trim(), '', '---', '');
  out.push(reviewTitle(l), reviewMeta(l, o), '', 'SUMMARY', plain(summaryOf(l, o.timeZone)), '', ...testedText(l), '');
  if (l.working.length) out.push('WHAT’S WORKING', ...l.working.map((w) => `- ${plain(w)}`), '');
  if (l.fixes.length) {
    out.push('WHAT TO FIX');
    for (const g of groups(l)) {
      out.push('', g.name.toUpperCase());
      for (const { n, fix } of g.items) {
        out.push(`${n}. ${plain(fix.business.title)}`, `   ${plain(fix.business.why)}`, `   ${plain(businessMeta(l, fix, o.timeZone))}`, `   Done when ${plain(fix.business.done)}`);
      }
    }
    out.push('');
  }
  const done = fixedItems(l, o.timeZone);
  if (done.length) out.push(fixedHeading(l).toUpperCase(), ...done.map((d) => `- ${plain(d.title)}. ${plain(d.how)}`), '');
  if (l.questions.length) {
    out.push(l.questions.length === 1 ? 'QUESTION FOR YOUR TEAM' : 'QUESTIONS FOR YOUR TEAM');
    for (const q of l.questions) out.push(`${q.title} ${plain(q.business)}`);
    out.push('');
  }
  out.push('NEXT STEPS', ...nextSteps(l).map((s) => `- ${s}`));
  return out.join('\n');
}

// ---- A ticket per fix: Markdown for Jira Cloud, GitHub and Linear ------------------------------------

function mdCode(c: Code): string {
  const fence = c.text.includes('```') ? '~~~' : '```';
  return `${fence}${c.lang}\n${c.text}\n${fence}`;
}

function footer(l: FixList, o: ShareOptions): string {
  return `Found by the DY implementation review of ${l.host ?? 'this site'}, ${whenText(l, o.timeZone)}${l.sectionId ? ` · DY section ${l.sectionId}${l.region ? ` (${l.region})` : ''}` : ''} · ${l.tool}`;
}

/** One fix as a ticket. The first line is its title. */
export function ticketMarkdown(l: FixList, fix: FixItem, o: ShareOptions = {}): string {
  const i = l.fixes.indexOf(fix);
  const d = fix.developer;
  const out: string[] = [`## [DY] ${d.title}`, '', developerMeta(l, fix, i, o.timeZone), ''];
  if (d.why) out.push(`**Why it matters.** ${d.why}`, '');
  if (d.saw.length === 1) out.push(`**What we saw.** ${d.saw[0]}`, '');
  else out.push('**What we saw**', '', ...d.saw.map((s) => `- ${s}`), '');
  if (d.evidence) out.push(mdCode(d.evidence), '');
  if (d.sawAfter) out.push(d.sawAfter, '');
  out.push(`**What DY expects.** ${d.expects}${d.docs ? ` [${d.docs.title}](${d.docs.url})` : ''}`, '');
  if (d.fix.length) {
    out.push('**How to fix**', '');
    for (const p of d.fix) {
      if (p.text) out.push(p.text, '');
      if (p.code) out.push(mdCode(p.code), '');
    }
  }
  if (d.watch.length === 1) out.push(`**Watch out.** ${d.watch[0]}`, '');
  else if (d.watch.length) out.push('**Watch out**', '', ...d.watch.map((w) => `- ${w}`), '');
  if (d.where) out.push(`**Where to look.** ${d.where}`, '');
  out.push('**Done when**', '', ...d.done.map((x) => `- ${x}`), '', '---', footer(l, o), '', `**What we tested.** ${testedBlock(l).short}`);
  return out.join('\n');
}

function questionMarkdown(q: FixQuestion): string {
  return [`**${q.title}**`, '', ...q.developer.map((x) => `- ${x}`)].join('\n');
}

/** Every fix as a ticket, in the order to do them, then the questions. */
export function ticketsMarkdown(l: FixList, o: ShareOptions = {}): string {
  const head = [
    `# DY implementation fixes: ${l.host ?? 'this site'}`,
    '',
    [`Checked ${whenText(l, o.timeZone)}`, loadsText(l.loads), testedBlock(l).conditions || null, l.sectionId ? `DY section ${l.sectionId}${l.region ? ` (${l.region} data centre)` : ''}` : null, l.tool].filter(Boolean).join(' · '),
    '',
    l.fixes.length
      ? `${capital(count(l.fixes.length))} ${l.fixes.length === 1 ? 'fix' : 'fixes'}, in the order to do them${l.questions.length ? `, then ${count(l.questions.length)} ${l.questions.length === 1 ? 'question' : 'questions'}` : ''}. Each fix is one ticket.${l.fixes.some((f) => f.priority) ? ' Highest priority first.' : ''}`
      : 'Nothing to fix in this check.',
    '',
    ...testedMarkdown(l),
    ...(l.review?.fixed.length ? ['', `${fixedHeading(l)}: ${l.review.fixed.map((f) => f.title).join('; ')}. No tickets for these.`] : []),
  ];
  const body = l.fixes.map((f) => ticketMarkdown(l, f, o));
  const qs = l.questions.length ? [`## ${l.questions.length === 1 ? 'Question' : 'Questions'} for your team`, '', ...l.questions.map(questionMarkdown)] : [];
  return [...head, '', ...body.flatMap((b) => [b, '']), ...qs].join('\n').trim() + '\n';
}

// ---- For a coding assistant: Markdown with rules, tasks and acceptance criteria, and JSON -----------

function utc(t: number): string {
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function rules(l: FixList): string[] {
  const eu = l.region !== 'US';
  const hosts = eu ? ['cdn-eu', 'st-eu', 'rcom-eu'] : ['cdn', 'st', 'rcom'];
  return [
    "DY's snippet goes immediately after the opening `<head>` tag on every page, in this order: preconnect links, the page context (`DY.recommendationContext`), `api_dynamic.js`, `api_static.js`. Both scripts are plain `<script src>` tags: never `async`, never `defer`, never added by a tag manager.",
    `Keep the section ID${l.sectionId ? ` \`${l.sectionId}\`` : ''} and the ${eu ? 'EU' : 'US'} hosts ${hosts.map((h) => `\`${h}.dynamicyield.com\``).join(', ').replace(/, ([^,]*)$/, ' and $1')} exactly as they are.`,
    "DY's event names, `dyType` values and property names are fixed by DY's schemas: don't rename them. Money values are JSON numbers. SKUs are strings, exactly as in the product feed.",
    "DY's script writes `_dyid` and `_dyjsession`: never write them yourself. `_dyid_server` is the only DY cookie the site's server writes, as a copy of `_dyid`.",
    'No DY cookie for a visitor who hasn\'t consented, and remove `_dyid_server` when consent is withdrawn.',
  ];
}

function mdTable(head: string[], rows: string[][]): string {
  return [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

export function aiMarkdown(l: FixList): string {
  const host = l.host ?? 'this site';
  const out: string[] = [
    `# Dynamic Yield fixes for ${host}`,
    '',
    `Generated by ${l.tool} from ${l.source ? `${l.source} (a recording of the live site)` : 'a check of the live site'} on ${whenText(l, 'UTC', false)} UTC (${loadsText(l.loads)}). ${capital(count(l.fixes.length))} ${l.fixes.length === 1 ? 'task' : 'tasks'}${l.questions.length ? `, ${count(l.questions.length)} open ${l.questions.length === 1 ? 'question' : 'questions'}` : ''}.`,
    '',
    '## Your job',
    '',
    `You are working in the codebase behind ${host}. A Dynamic Yield (DY) Technical Account Manager checked the live site with the Implementation Atomiser, a Chrome extension that records what DY's scripts do and send, and compares it with DY's developer guidance. Make the code changes in the tasks below.`,
    '',
    '- Do the tasks in order.',
    `- Before changing anything, find where it happens, using "Where to look".${l.tagManager ? ` On this site DY is set up through ${l.tagManager}, which isn't in this codebase. If something lives only in ${l.tagManager}, don't rebuild it somewhere else: say what must change there and list it as a human step.` : ''}`,
    "- Keep each change small and limited to its task. Don't refactor nearby code or upgrade dependencies.",
    '- If a fact you need is missing, such as how this site checks consent or which template renders `<head>`, ask instead of guessing.',
    '- Add or update tests where the codebase has them.',
    "- When you finish, report: the files you changed, how each acceptance criterion is met, the human steps left, and anything you couldn't check.",
    '',
    'After the release, the TAM re-runs the check. Each task’s acceptance criteria should then hold.',
    '',
    '## What was tested',
    '',
    ...testedBlock(l).lines.map((x) => `- **${blockLabel(x.label)}** ${x.text}`),
    '',
    '## DY rules that apply to every task',
    '',
    ...rules(l).map((r, i) => `${i + 1}. ${r}`),
  ];
  l.fixes.forEach((f, i) => {
    const a = f.ai;
    const p = sharedPriority(l, f);
    out.push('', `## Task ${i + 1}: ${a.title}`, '', `${fromText(f)}${p ? ` · Priority: ${PRIORITY_NAME[p]}` : ''}`, '');
    if (a.evidence.length === 1 && !a.table) out.push(`**Evidence from the live site:** ${a.evidence[0]}`, '');
    else out.push('**Evidence from the live site**', '', ...a.evidence.map((e) => `- ${e}`), '');
    if (a.table) out.push(mdTable(a.table.head, a.table.rows), '');
    if (a.evidenceCode) out.push(mdCode(a.evidenceCode), '');
    out.push(`**Expected:** ${a.expected}`, '');
    if (a.where) out.push(`**Where to look:** ${a.where}`, '');
    if (a.change.length) {
      out.push('**Change**', '');
      for (const p of a.change) {
        if (p.text) out.push(p.text, '');
        if (p.code) out.push(mdCode(p.code), '');
      }
    }
    if (a.humanSteps.length) out.push(`**Human step${a.humanSteps.length > 1 ? 's' : ''}:** ${a.humanSteps.join(' ')}`, '');
    if (a.donts.length) out.push("**Don't**", '', ...a.donts.map((d) => `- ${d}`), '');
    out.push('**Acceptance criteria**', '', ...a.acceptance.map((x) => `- [ ] ${x}`));
  });
  for (const q of l.questions) out.push('', "## Open question: ask a human, don't change code for it", '', `**${q.title.replace('your server', 'the server')}** ${q.ai}`);
  out.push('', '## Machine-readable summary', '', '```json', JSON.stringify(aiJson(l), null, 2), '```');
  return out.join('\n') + '\n';
}

export function aiJson(l: FixList): Record<string, unknown> {
  return {
    format: 'implementation-atomiser-fixes/0.2',
    site: l.host,
    checked: { from: l.from === null ? null : utc(l.from), to: l.to === null ? null : utc(l.to), pageLoads: l.loads, tool: l.tool, conditions: l.conditions ?? [] },
    dy: { section: l.sectionId, dataCentre: l.region },
    tasks: l.fixes.map((f, i) => ({
      id: i + 1,
      title: plain(f.ai.title),
      checks: f.checks,
      steps: (f.steps ?? []).map((x) => x.id),
      seen: f.developer.seen.replace(/^Seen (on )?/, ''),
      priority: sharedPriority(l, f),
      docs: f.developer.docs?.url ?? null,
      humanSteps: f.ai.humanSteps.map(plain),
      acceptance: f.ai.acceptance.map(plain),
    })),
    questions: l.questions.map((q) => ({ checks: q.checks, steps: (q.steps ?? []).map((x) => x.id), ask: q.ask })),
    tested: (l.tested ?? []).filter((st) => !untried(st)).map((st) => ({ step: st.id, outcome: st.outcome, ...(st.why ? { why: st.why } : {}), ...(st.from ? { from: st.from } : {}) })),
    notValidated: { events: (l.events ?? []).filter((e) => !e.validated).map((e) => ({ name: e.name, count: e.count })), lng: (l.languages ?? []).map((x) => x.lng) },
    ...(l.review?.fixed.length ? { done: l.review.fixed.map((f) => ({ title: f.title, confirmed: f.by === 'retest', at: f.at === null ? null : utc(f.at) })) } : {}),
  };
}

// ---- Download report: one HTML file, no outside links, prints to PDF ----------------------------------

const REPORT_CSS = `
*{box-sizing:border-box}body{margin:0;background:#f3f5f2;color:#1d1f1c;font:15px/1.55 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:820px;margin:0 auto;padding:32px 20px 48px}
header{display:flex;gap:16px;align-items:flex-start;padding-bottom:20px;border-bottom:1px solid #d5d9d2;margin-bottom:22px}
header div{flex:1}.eyebrow{margin:0;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#5b6158;font-weight:600}
h1{margin:4px 0 6px;font-size:30px;letter-spacing:-.02em;line-height:1.2}.meta{margin:0;font-size:13px;color:#5b6158}
h2{margin:26px 0 10px;font-size:19px}h3.group{margin:18px 0 6px;font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;color:#5b6158}
.note{margin:0 0 8px;padding:14px 18px;border-left:3px solid #8a88e6;background:#fff;border-radius:0 10px 10px 0;white-space:pre-wrap}
ul.ok{list-style:none;padding:0;margin:0}ul.ok li{padding-left:22px;position:relative;margin:0 0 4px}ul.ok li:before{content:"";position:absolute;left:4px;top:5px;width:9px;height:5px;border-left:2px solid #1f7a45;border-bottom:2px solid #1f7a45;transform:rotate(-45deg)}
article,.question{background:#fff;border:1px solid #e3e6e1;border-radius:12px;padding:16px 18px;margin:0 0 12px}.question{border-style:dashed}
article h4,.question h4{margin:0 0 6px;font-size:16px}p{margin:0 0 6px}.small{font-size:12.5px;color:#5b6158}.muted{color:#5b6158}
details{margin-top:8px;border:1px solid #e3e6e1;border-radius:10px;background:#fafbf9}summary{cursor:pointer;padding:8px 12px;font-weight:600;font-size:13px}
details>div{padding:4px 14px 12px;font-size:14px}details ul{margin:0 0 6px;padding-left:20px}
code{font:12.5px/1.4 Consolas,Menlo,monospace;background:#eef0ec;padding:1px 4px;border-radius:4px}
pre{margin:6px 0 10px;padding:10px 12px;background:#f3f5f2;border:1px solid #e3e6e1;border-radius:8px;overflow:auto;font:12px/1.5 Consolas,Menlo,monospace;white-space:pre-wrap}
pre code{background:none;padding:0}pre .del{background:#fbe9e7;display:block}pre .add{background:#e6f4ea;display:block}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e3e6e1;font-size:13px;margin:0 0 14px}th,td{text-align:left;padding:7px 10px;border-top:1px solid #e3e6e1;vertical-align:top}th{background:#f7f8f6;font-size:12px;color:#4b5149}
td.mono{font-family:Consolas,Menlo,monospace;font-size:12px;word-break:break-all}td.nowrap{white-space:nowrap;word-break:normal}.appendix{margin-top:28px;padding-top:18px;border-top:1px solid #d5d9d2}.appendix h2{font-size:15px}
h4 .pill,.pill{display:inline-block;margin-left:6px;padding:1px 8px;border-radius:6px;background:#ecebff;color:#3f3c9e;font-size:12px;font-weight:700;vertical-align:2px}li .pill{margin:0 6px 0 0}
.since{background:#fff;border:1px solid #e3e6e1;border-radius:12px;padding:16px 20px;margin:0 0 6px}.since h2{margin:0}.since-head{display:flex;justify-content:space-between;align-items:baseline;gap:16px}
.since-count{color:#1f7a45;font-weight:600;font-size:14px}.bar{height:8px;border-radius:99px;background:#e3e6e1;overflow:hidden;margin:8px 0 12px}.bar i{display:block;height:100%;background:#1f7a45}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:20px}.label{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#5b6158;font-weight:700;margin:0 0 6px}
ul.todo{list-style:none;padding:0;margin:0}ul.todo li{margin:0 0 6px}
ul.tested{margin:0;padding-left:20px}ul.tested li{margin:0 0 4px}
ul.fixed{list-style:none;padding:0;margin:0}ul.fixed li{display:flex;flex-direction:column;gap:2px;margin:0 0 8px;padding:12px 14px 12px 38px;position:relative;background:#eaf5ee;border:1px solid #cfe6d7;border-radius:10px}
ul.fixed li:before{content:"";position:absolute;left:16px;top:17px;width:9px;height:5px;border-left:2px solid #1f7a45;border-bottom:2px solid #1f7a45;transform:rotate(-45deg)}ul.fixed span{font-size:13.5px;color:#3a3f38}
@media(max-width:600px){.cols{grid-template-columns:1fr}}
button.print{font:600 13px inherit;padding:8px 14px;border-radius:8px;border:1px solid #c9cec6;background:#fff;cursor:pointer}
@media print{body{background:#fff}button.print{display:none}article,.question{break-inside:avoid}details>summary{list-style:none}}
`;

function htmlCode(c: Code): string {
  if (c.lang === 'diff') {
    return `<pre><code>${c.text.split('\n').map((ln) => `<span class="${ln.startsWith('-') ? 'del' : ln.startsWith('+') ? 'add' : ''}">${escapeHtml(ln)}</span>`).join('')}</code></pre>`.replace(/<span class="">/g, '<span>').replace(/<\/span><span/g, '</span>\n<span');
  }
  return `<pre><code>${escapeHtml(c.text)}</code></pre>`;
}

function developerDetails(l: FixList, f: FixItem, i: number, timeZone?: string): string {
  const d = f.developer;
  const out: string[] = [`<p class="small">${inline(developerMeta(l, f, i, timeZone))}</p>`];
  if (d.why) out.push(`<p><b>Why it matters.</b> ${inline(d.why)}</p>`);
  if (d.saw.length === 1) out.push(`<p><b>What we saw.</b> ${inline(d.saw[0])}</p>`);
  else out.push(`<p><b>What we saw</b></p><ul>${d.saw.map((s) => `<li>${inline(s)}</li>`).join('')}</ul>`);
  if (d.evidence) out.push(htmlCode(d.evidence));
  if (d.sawAfter) out.push(`<p>${inline(d.sawAfter)}</p>`);
  out.push(`<p><b>What DY expects.</b> ${inline(d.expects)}${d.docs ? ` <a href="${escapeHtml(d.docs.url)}">${escapeHtml(d.docs.title)}</a>` : ''}</p>`);
  if (d.fix.length) {
    out.push('<p><b>How to fix</b></p>');
    for (const p of d.fix) {
      if (p.text) out.push(`<p>${inline(p.text)}</p>`);
      if (p.code) out.push(htmlCode(p.code));
    }
  }
  if (d.watch.length) out.push(`<p><b>Watch out</b></p><ul>${d.watch.map((w) => `<li>${inline(w)}</li>`).join('')}</ul>`);
  if (d.where) out.push(`<p><b>Where to look.</b> ${inline(d.where)}</p>`);
  out.push(`<p><b>Done when</b></p><ul>${d.done.map((x) => `<li>${inline(x)}</li>`).join('')}</ul>`);
  return out.join('\n');
}

/** One fix as a ticket in rich text, for a tracker that keeps headings and code when pasted. Its plain-text twin is ticketMarkdown. */
export function ticketHtml(l: FixList, fix: FixItem, o: ShareOptions = {}): string {
  return [
    `<h2>[DY] ${inline(fix.developer.title)}</h2>`,
    developerDetails(l, fix, l.fixes.indexOf(fix), o.timeZone),
    `<hr><p><small>${escapeHtml(footer(l, o))}</small></p>`,
    `<p><b>What we tested.</b> ${inline(testedBlock(l).short)}</p>`,
  ].join('\n');
}

/** Every fix as a ticket in rich text, then the questions: what ticketsMarkdown gives, formatted. */
export function ticketsHtml(l: FixList, o: ShareOptions = {}): string {
  const n = l.fixes.length;
  const out = [
    `<h1>DY implementation fixes: ${escapeHtml(l.host ?? 'this site')}</h1>`,
    `<p><small>${escapeHtml([`Checked ${whenText(l, o.timeZone)}`, loadsText(l.loads), testedBlock(l).conditions || null, l.sectionId ? `DY section ${l.sectionId}${l.region ? ` (${l.region} data centre)` : ''}` : null, l.tool].filter(Boolean).join(' · '))}</small></p>`,
    `<p>${n ? `${capital(count(n))} ${n === 1 ? 'fix' : 'fixes'}, in the order to do them. Each fix is one ticket.` : 'Nothing to fix in this check.'}</p>`,
    '<p><b>What we tested</b></p>',
    `<ul>${testedBlock(l).lines.map((x) => `<li><b>${escapeHtml(blockLabel(x.label))}</b> ${inline(x.text)}</li>`).join('')}</ul>`,
    ...l.fixes.map((f) => ticketHtml(l, f, o)),
  ];
  if (l.questions.length) {
    out.push(`<h2>${l.questions.length === 1 ? 'Question' : 'Questions'} for your team</h2>`);
    for (const q of l.questions) out.push(`<p><b>${escapeHtml(q.title)}</b></p><ul>${q.developer.map((x) => `<li>${inline(x)}</li>`).join('')}</ul>`);
  }
  return out.join('\n');
}

export function reportFileName(l: FixList): string {
  const day = l.from === null ? 'undated' : new Date(l.from).toISOString().slice(0, 10);
  return `dy-review-${(l.host ?? 'site').replace(/^www\./, '').replace(/[^a-z0-9.-]+/gi, '-')}-${day}.html`;
}

export function reportHtml(l: FixList, o: ShareOptions = {}): string {
  const out: string[] = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(reviewTitle(l))}</title>`,
    `<style>${REPORT_CSS}</style></head><body><main>`,
    '<header><div>',
    '<p class="eyebrow">Dynamic Yield implementation review</p>',
    `<h1>${escapeHtml(l.host ?? 'This site')}</h1>`,
    `<p class="meta">${escapeHtml(reviewMeta(l, o))}</p>`,
    '</div><button class="print" type="button" onclick="window.print()">Print or save as PDF</button></header>',
  ];
  if (o.note?.trim()) out.push(`<p class="note">${escapeHtml(o.note.trim())}</p>`);
  const done = fixedItems(l, o.timeZone);
  const r = l.review;
  if (r?.against) {
    const total = done.length + l.fixes.length;
    out.push(
      '<section class="since">',
      `<div class="since-head"><h2>Since our last check</h2><span class="since-count">${done.length} of ${total} ${total === 1 ? 'fix' : 'fixes'} done</span></div>`,
      `<p class="small">Compared with our check on ${escapeHtml(stamp(r.against.since, o.timeZone))}.</p>`,
      `<div class="bar" aria-hidden="true"><i style="width:${total ? Math.round((done.length / total) * 100) : 0}%"></i></div>`,
      '<div class="cols">',
      `<div><p class="label">Fixed</p>${done.length ? `<ul class="ok">${done.map((d) => `<li>${inline(d.title)}</li>`).join('')}</ul>` : '<p class="muted">Nothing yet.</p>'}</div>`,
      `<div><p class="label">Still to do</p>${l.fixes.length ? `<ul class="todo">${l.fixes.map((f) => `<li>${sharedPriority(l, f) ? `<span class="pill">${PRIORITY_NAME[sharedPriority(l, f)!]}</span> ` : ''}${inline(f.business.title)}</li>`).join('')}</ul>` : '<p class="muted">Nothing.</p>'}</div>`,
      '</div></section>',
    );
  }
  out.push('<h2>Summary</h2>', `<p>${inline(summaryOf(l, o.timeZone))}</p>`);
  out.push('<h2>What we tested</h2>', `<ul class="tested">${testedBlock(l).lines.map((x) => `<li><b>${escapeHtml(blockLabel(x.label))}</b> ${inline(x.text)}</li>`).join('')}</ul>`);
  if (l.working.length) out.push('<h2>What’s working</h2>', `<ul class="ok">${l.working.map((w) => `<li>${inline(w)}</li>`).join('')}</ul>`);
  if (l.fixes.length) {
    out.push('<h2>What to fix</h2>');
    for (const g of groups(l)) {
      out.push(`<h3 class="group">${escapeHtml(g.name)}</h3>`);
      for (const { n, fix } of g.items) {
        out.push(
          '<article>',
          `<h4>${n}. ${inline(fix.business.title)}${sharedPriority(l, fix) ? ` <span class="pill">${PRIORITY_NAME[sharedPriority(l, fix)!]}</span>` : ''}</h4>`,
          `<p>${inline(fix.business.why)}</p>`,
          `<p class="small">${inline(businessMeta(l, fix, o.timeZone, false))}</p>`,
          `<p><span class="muted">Done when</span> ${inline(fix.business.done)}</p>`,
          `<details><summary>Details for your developers</summary><div>${developerDetails(l, fix, n - 1, o.timeZone)}</div></details>`,
          '</article>',
        );
      }
    }
  }
  if (done.length) {
    out.push(`<h2>${fixedHeading(l)}</h2>`, '<ul class="fixed">');
    for (const d of done) out.push(`<li><b>${inline(d.title)}</b><span>${inline(d.how)}</span></li>`);
    out.push('</ul>');
  }
  if (l.questions.length) {
    out.push(`<h2>${l.questions.length === 1 ? 'Question' : 'Questions'} for your team</h2>`);
    for (const q of l.questions) {
      out.push(`<div class="question"><h4>${escapeHtml(q.title)}</h4><p>${inline(q.business)}</p><details><summary>Details for your developers</summary><div><ul>${q.developer.map((x) => `<li>${inline(x)}</li>`).join('')}</ul></div></details></div>`);
    }
  }
  out.push('<h2>Next steps</h2>', `<ul>${nextSteps(l).map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>`);
  out.push('<section class="appendix">');
  if (l.pages.length) {
    out.push('<h2>For your developers: pages visited</h2>', '<table><thead><tr><th>Time</th><th>Page</th><th>Context</th><th>What DY received</th></tr></thead><tbody>');
    for (const p of l.pages) out.push(`<tr><td class="mono nowrap">${escapeHtml(fmt(p.t, o.timeZone, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }))}</td><td class="mono">${escapeHtml(p.path)}</td><td>${escapeHtml(p.type ?? 'none')}</td><td>${escapeHtml(p.received)}</td></tr>`);
    out.push('</tbody></table>');
  }
  if (l.ids.length) {
    out.push('<h2>For your developers: visitor IDs at the end</h2>', '<table><thead><tr><th>Cookie</th><th>Value</th><th>Domain</th><th>Expiry</th><th>Written by</th></tr></thead><tbody>');
    for (const c of l.ids) out.push(`<tr><td class="mono">${escapeHtml(c.name)}</td><td class="mono">${escapeHtml(c.value)}</td><td>${escapeHtml(c.domain)}</td><td>${escapeHtml(c.expiry)}</td><td>${escapeHtml(c.by ?? 'not seen')}</td></tr>`);
    out.push('</tbody></table>');
  }
  out.push(
    `<p class="small">How this was checked: a Dynamic Yield account manager browsed the site in Chrome with the Implementation Atomiser watching. It reads what the browser sends to DY and the cookies the site sets. It never sends anything to DY itself and never places orders. Calls your server makes to DY can’t be seen from the browser.${l.sectionId ? ` DY section ${escapeHtml(l.sectionId)}${l.region ? ` (${l.region})` : ''}.` : ''}</p>`,
    '</section>',
    // Printing shows every fix's developer details.
    "<script>addEventListener('beforeprint',function(){document.querySelectorAll('details').forEach(function(d){d.open=true})})</script>",
    '</main></body></html>',
  );
  return out.join('\n');
}
