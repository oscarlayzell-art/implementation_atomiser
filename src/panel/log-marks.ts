/**
 * The TAM's marks on clicks that no CLICK or SLOT_CLICK followed from the browser: found in DY's API
 * logs (the click reached DY from outside the browser) or not there. Set on the API page; Go-live QA's
 * API engagement step reads the same marks. Kept in the panel's local storage, by site, the visitor's
 * dyid and the click's time.
 */
import type { ApiCall, ApiReport } from '../checks/api.ts';
import { hostOf, siteOf } from '../shared/site.ts';

export type LogMark = 'found' | 'missing';
export const LOG_MARKS_KEY = 'ia.api-log-marks';

export const logMarkKey = (site: string, dyid: string | null, t: number) => `${site}|${dyid ?? ''}|${Math.round(t)}`;

/** The dyid of the last call before that moment, else of the first after it. */
export function dyidAt(calls: ApiCall[], t: number): string | null {
  const sent = calls.filter((c) => c.ids.dyid);
  return (sent.filter((c) => c.t <= t).at(-1) ?? sent.find((c) => c.t > t))?.ids.dyid ?? null;
}

export function readLogMarks(): Record<string, LogMark> {
  try {
    const v = JSON.parse(localStorage.getItem(LOG_MARKS_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, LogMark>) : {};
  } catch {
    return {};
  }
}

/** The mark on a click of this log, by its time: the same key the API page writes. */
export function logMarkOf(api: ApiReport, marks: Record<string, LogMark>): (t: number) => LogMark | undefined {
  const url = api.loads.at(-1)?.url;
  const host = url ? hostOf(url) : null;
  const site = host ? siteOf(host) : '';
  return (t) => marks[logMarkKey(site, dyidAt(api.calls, t), t)];
}
