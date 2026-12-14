// Saved data, at the foot of Home and on the start screen: what this browser keeps (QA runs, earlier
// visits, test logins), Back up to a file, and Restore from one. A backup carries everything from one
// build to another, or from one computer to another. Restore adds and never deletes (src/shared/backup.ts).

import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { LiveContext, useLoadGate } from './parts.tsx';
import { backupFileName, countSaved, countsText, isPanelKey, makeBackup, parseBackup, restorePlan, type SavedCounts } from '../shared/backup.ts';

const VERSION = chrome.runtime.getManifest().version;

function panelStore(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && isPanelKey(k)) out[k] = localStorage.getItem(k) ?? '';
  }
  return out;
}

function useCounts(): SavedCounts | null {
  const [counts, setCounts] = useState<SavedCounts | null>(null);
  const gate = useLoadGate();
  // A tab's panel kept for later doesn't read: it reads again when its tab is back in view.
  const live = useContext(LiveContext);
  useEffect(() => {
    if (!live) return;
    let alive = true;
    const read = () => chrome.storage.local.get(null).then((all) => alive && setCounts(countSaved(all)));
    // A tab's panel shows once the first count is in, so the line doesn't arrive after it.
    const done = gate?.begin();
    void read().catch(() => undefined).finally(() => done?.());
    const on = (_c: unknown, area: string) => area === 'local' && void read().catch(() => undefined);
    chrome.storage.onChanged.addListener(on);
    return () => {
      alive = false;
      done?.();
      chrome.storage.onChanged.removeListener(on);
    };
  }, [live]);
  return counts;
}

export async function backUp(): Promise<string> {
  const now = Date.now();
  const local = await chrome.storage.local.get(null);
  const backup = makeBackup(local, panelStore(), VERSION, now);
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = backupFileName(now);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return `Saved ${countsText(countSaved(local))} to your Downloads folder.`;
}

/** Reads a backup file into this browser. The message says what came in, or why nothing did. */
export async function restore(file: File): Promise<string> {
  const parsed = parseBackup(await file.text());
  if (!parsed.ok) return parsed.reason;
  const plan = restorePlan(await chrome.storage.local.get(null), panelStore(), parsed.backup);
  const keys = Object.keys(plan.local).length + Object.keys(plan.panel).length;
  if (!keys) return 'Everything in that backup is already here.';
  await chrome.storage.local.set(plan.local);
  for (const [k, v] of Object.entries(plan.panel)) localStorage.setItem(k, v);
  const from = parsed.backup.version ? ` from ${parsed.backup.version}` : '';
  return `Restored the backup${from}: it held ${countsText(plan.counts)}. Nothing here was replaced.`;
}

export function SavedData(props: { compact?: boolean }) {
  const counts = useCounts();
  const picker = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(job: () => Promise<string>): Promise<void> {
    setBusy(true);
    try {
      setStatus(await job());
    } catch (e) {
      setStatus(`That didn't work: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class={`block saved-data${props.compact ? ' saved-data--compact' : ''}`} aria-label="Saved data">
      <div class="block-head">
        <h2>Saved data</h2>
        {counts && <span class="block-aside">{countsText(counts)}</span>}
      </div>
      <div class="saved-actions">
        <button type="button" class="btn" disabled={busy} onClick={() => void act(backUp)}>
          Back up
        </button>
        <button type="button" class="btn" disabled={busy} onClick={() => picker.current?.click()}>
          Restore
        </button>
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const input = e.currentTarget;
            const file = input.files?.[0];
            input.value = '';
            if (file) void act(() => restore(file));
          }}
        />
      </div>
      {status && (
        <p class="note saved-status" role="status">
          {status}
        </p>
      )}
      <p class="note saved-note">
        Kept when you update: replace the files in the same folder, then press reload on the Atomiser's card in chrome://extensions.
        Removing the Atomiser from Chrome deletes all of it, so back up first, or to move to another computer. Restore adds to what's here and
        never deletes. The file holds your test logins, so keep it to yourself.
      </p>
    </section>
  );
}
