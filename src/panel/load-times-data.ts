// Keeps each watched page load's DY ready time for the Setup page's "Median load vs other sites".

import type { LoadTiming } from '../checks/setup.ts';
import { LOAD_TIMES_KEY, sampleOf, withSample, type LoadTimes } from '../shared/load-times.ts';

let queue: Promise<void> = Promise.resolve();

/** Adds this load's sample once both scripts had run; a load already kept is left alone. Writes run one at a time. */
export function recordLoadTime(site: string, section: string | null, t: LoadTiming): void {
  const sample = sampleOf(t, t.startedAt);
  if (!sample || typeof chrome === 'undefined' || !chrome.storage?.local) return;
  queue = queue
    .then(async () => {
      const store = ((await chrome.storage.local.get(LOAD_TIMES_KEY))[LOAD_TIMES_KEY] ?? {}) as LoadTimes;
      const next = withSample(store, site, section, sample);
      if (next) await chrome.storage.local.set({ [LOAD_TIMES_KEY]: next });
    })
    .catch(() => undefined);
}
