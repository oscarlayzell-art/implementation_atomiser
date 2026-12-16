// The Usage page (0.7.40): what the usage trail holds on this computer, Export usage to share it
// with whoever improves the panel, and Clear. Nothing here is ever sent anywhere.

import { useEffect, useState } from 'preact/hooks';
import { emptyUsage, readUsage, summarizeUsage, USAGE_DAYS, USAGE_KEY, usageExport, usageFileName, type UsageStore } from '../shared/usage.ts';
import { PageHeader, Section } from './parts.tsx';
import { flushUsage } from './usage-trail.ts';

const PAGE_NAMES: Record<string, string> = {
  home: 'Home', qa: 'Go-live QA', setup: 'Setup', context: 'Context', events: 'Events', api: 'API', experiences: 'Experiences',
  identity: 'Identity', errors: 'Errors', log: 'Log', accounts: 'Accounts', usage: 'Usage',
};
const nameOf = (p: string): string => PAGE_NAMES[p] ?? p;

const duration = (ms: number): string => {
  const m = Math.round(ms / 60_000);
  if (m < 1) return `${Math.max(1, Math.round(ms / 1000))} s`;
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
};
const kb = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`);

function DownloadIcon() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
    </svg>
  );
}

export async function exportUsage(): Promise<string> {
  await flushUsage();
  const now = Date.now();
  const store = readUsage((await chrome.storage.local.get(USAGE_KEY))[USAGE_KEY]);
  const url = URL.createObjectURL(new Blob([JSON.stringify(usageExport(store, chrome.runtime.getManifest().version, now), null, 1)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = usageFileName(now);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return `Saved ${usageFileName(now)} to your Downloads folder. It names no sites, so it's safe to share with whoever is improving the panel.`;
}

export function UsagePage() {
  const [store, setStore] = useState<UsageStore | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  useEffect(() => {
    let alive = true;
    const read = () => void chrome.storage.local.get(USAGE_KEY).then((g) => alive && setStore(readUsage(g[USAGE_KEY])));
    void flushUsage().then(read);
    const changed = (c: Record<string, chrome.storage.StorageChange>, area: string) => area === 'local' && USAGE_KEY in c && read();
    chrome.storage.onChanged.addListener(changed);
    return () => {
      alive = false;
      chrome.storage.onChanged.removeListener(changed);
    };
  }, []);
  const s = store ? summarizeUsage(store) : null;
  const clear = async () => {
    await chrome.storage.local.set({ [USAGE_KEY]: emptyUsage() });
    setClearing(false);
    setSaid('Usage cleared on this computer.');
  };
  return (
    <>
      <PageHeader
        title="Usage"
        where="This computer only"
        action={
          <button type="button" class="btn" onClick={() => void exportUsage().then(setSaid)} aria-label="Export usage" title="Export usage">
            <DownloadIcon />
            Export usage
          </button>
        }
      >
        How the panel is used here, so it can be made better. Kept {USAGE_DAYS} days; nothing is sent.
      </PageHeader>
      {said && (
        <p class="note usage-said" role="status">
          {said}
        </p>
      )}
      {!s ? null : !s.actions ? (
        <p class="empty">Nothing yet. Use the panel and it shows here.</p>
      ) : (
        <>
          <section class="block" aria-label="Kept">
            <dl class="card site-facts usage-facts">
              <dt>Kept</dt>
              <dd>
                {s.actions.toLocaleString()} actions over {s.days} {s.days === 1 ? 'day' : 'days'} · {kb(s.bytes)}
              </dd>
              <dt>Sites</dt>
              <dd>{s.sites ? `${s.sites}, numbered only` : 'None yet'}</dd>
              <dt>Leaves</dt>
              <dd>Only in a file you export, or the last 30 minutes in a Wrong? pack</dd>
            </dl>
          </section>
          <Section title="Pages" aside="opened · time there">
            <ul class="checks usage-list">
              {s.pages.map((p) => (
                <li key={p.page} class="usage-row">
                  <span>{nameOf(p.page)}</span>
                  <span class="dsi-mono">
                    {p.opens} · {duration(p.ms)}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
          {s.back.length > 0 && (
            <Section title="Back and forth" aside="within 10 s">
              <ul class="checks usage-list">
                {s.back.map((b) => (
                  <li key={b.between} class="usage-row">
                    <span>{b.between.split(' ↔ ').map(nameOf).join(' ↔ ')}</span>
                    <span class="dsi-mono">{b.n}×</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {s.dead.length > 0 && (
            <Section title="Clicks that did nothing" aside="by part">
              <ul class="checks usage-list">
                {s.dead.map((d) => (
                  <li key={`${d.page}|${d.what}`} class="usage-row">
                    <span>
                      {nameOf(d.page)} <span class="dsi-mono muted">{d.what}</span>
                    </span>
                    <span class="dsi-mono">{d.n}×</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {(s.jumps.length > 0 || s.stalls > 0) && (
            <Section title="Steadiness">
              <ul class="checks usage-list">
                {s.jumps.map((j) => (
                  <li key={j.page} class="usage-row">
                    <span>{nameOf(j.page)} moved by itself</span>
                    <span class="dsi-mono">worst {j.worst.toFixed(3)}</span>
                  </li>
                ))}
                {s.stalls > 0 && (
                  <li class="usage-row">
                    <span>Go-live QA left 3 min without a step done</span>
                    <span class="dsi-mono">{s.stalls}×</span>
                  </li>
                )}
              </ul>
            </Section>
          )}
          <p class="note">
            {clearing ? (
              <>
                Clear {USAGE_DAYS} days of usage on this computer?{' '}
                <button type="button" class="link" onClick={() => void clear()}>
                  Clear
                </button>{' '}
                <button type="button" class="link" onClick={() => setClearing(false)}>
                  Keep
                </button>
              </>
            ) : (
              <button type="button" class="link" onClick={() => setClearing(true)}>
                Clear usage
              </button>
            )}
          </p>
        </>
      )}
    </>
  );
}
