// Does a HAR read the same as the watched tab? Runs every check over the tab's own log and over a
// HAR of the same browsing (both saved by `SMOKE_HAR=<path> npm run smoke`), and compares them
// check by check. A HAR holds the network side only, so a check may be unknown from it, but it
// must never contradict the tab: ok where the tab differs, or differs where the tab is ok.
// Usage: node test/smoke/har-compare.mjs <path> [--sanitize] [--show]
//   --sanitize: drop every Cookie and Set-Cookie first, as Chrome's default HAR export does.
//   --show: print every check from both sides.

import { readFileSync } from 'node:fs';
import { checksOf, reportsOf } from '../../src/checks/findings.ts';
import { logFromHar } from '../../src/shared/har.ts';
import { alignNotes } from '../../src/shared/log.ts';

const [path, ...flags] = process.argv.slice(2);
if (!path) {
  console.error('Usage: node test/smoke/har-compare.mjs <har path> [--sanitize] [--show]');
  process.exit(2);
}
const { shop, log: live } = JSON.parse(readFileSync(`${path}.live.json`, 'utf8'));
const har = JSON.parse(readFileSync(path, 'utf8'));

// Only the shop's tab, as a HAR saved from that tab's DevTools would hold.
const shopPage = har.log.entries.find((e) => e.request.url.startsWith(shop))?.pageref;
har.log.entries = har.log.entries.filter((e) => e.pageref === shopPage);
if (flags.includes('--sanitize')) {
  for (const e of har.log.entries) {
    e.request.headers = e.request.headers.filter((h) => h.name.toLowerCase() !== 'cookie');
    e.request.cookies = [];
    e.response.headers = e.response.headers.filter((h) => h.name.toLowerCase() !== 'set-cookie');
    e.response.cookies = [];
  }
}
const file = logFromHar(har);
if (!file.ok) {
  console.error(file.error);
  process.exit(1);
}
console.log(JSON.stringify(file.summary));

const rank = { differs: 3, ok: 2, unknown: 1, na: 0 };
/** Each check's statuses by key: one key can stand for several page loads or rows. */
function byKey(log) {
  const out = new Map();
  for (const f of checksOf(reportsOf(log))) {
    // An error's detail is part of its finding key (a new error is a new finding): compare by check.
    const key = f.page === 'errors' ? `errors:${f.check.id}` : f.key;
    const list = out.get(key) ?? [];
    list.push(f.check);
    out.set(key, list);
  }
  return out;
}
const a = byKey(alignNotes(live));
const b = byKey(file.log);
const worst = (list) => list.map((c) => c.status).sort((x, y) => rank[y] - rank[x])[0];

const contradictions = [];
const unknownFromHar = [];
const onlyLive = [];
const onlyHar = [];
const unknownOnlyHar = [];
for (const [key, list] of a) {
  const other = b.get(key);
  if (!other) {
    onlyLive.push(`${key} (${worst(list)})`);
    continue;
  }
  const x = worst(list);
  const y = worst(other);
  if (x === y) continue;
  if (y === 'unknown' || y === 'na') unknownFromHar.push(`${key}: tab ${x}, HAR ${y}: ${other.find((c) => c.status === y)?.detail}`);
  else contradictions.push(`${key}: tab ${x} (${list.find((c) => c.status === x)?.detail}) but HAR ${y} (${other.find((c) => c.status === y)?.detail})`);
}
// A check only the HAR shows may say what it can't tell (such as no cookies in the file), never more.
for (const [key, list] of b) {
  if (a.has(key)) continue;
  const w = worst(list);
  (w === 'unknown' || w === 'na' ? unknownOnlyHar : onlyHar).push(`${key} (${w}): ${list[0].detail}`);
}

const show = (title, items) => {
  console.log(`\n${title}: ${items.length}`);
  for (const i of items) console.log(`  ${i}`);
};
if (flags.includes('--show')) {
  show('Tab', [...a].map(([k, l]) => `${k}: ${worst(l)}`));
  show('HAR', [...b].map(([k, l]) => `${k}: ${worst(l)}`));
}
show('Contradictions (must be none)', contradictions);
show('Only in the HAR, as ok or differs (must be none)', onlyHar);
show('Only in the HAR, as unknown', unknownOnlyHar);
show('Unknown from the HAR', unknownFromHar);
show('Not shown from the HAR', onlyLive);
const same = [...a.keys()].filter((k) => b.has(k) && worst(a.get(k)) === worst(b.get(k))).length;
console.log(`\nSame status: ${same} of ${a.size} checks on the tab`);
process.exit(contradictions.length || onlyHar.length ? 1 : 0);
