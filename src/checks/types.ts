// What every check returns. Checks are pure functions over the log, so they run the same on a
// live tab, an exported log and the test logs.

/**
 * ok: as DY's guidance says. differs: not as DY's guidance says. unknown: the log can't tell yet.
 * na: doesn't apply to this site. No severity: no flags for now, as agreed in the plan.
 */
export type CheckStatus = 'ok' | 'differs' | 'unknown' | 'na';

export interface Check {
  /** Stable, for tests and for the alert dots later: such as 'setup.loaded'. */
  id: string;
  /** What DY's guidance expects, in a few words: "Both DY scripts loaded". */
  label: string;
  status: CheckStatus;
  /** What the log shows. */
  detail: string;
  /** What to do when it differs, from the check catalogue's next step. */
  fix?: string;
  /** The value it judged, in a few characters, for Go-live QA to show beside the label: "365 days", "\"EUR\"". */
  value?: string;
  /** One mark per page load, for a check counted over the loads: renewed (true) or not. */
  loads?: Array<{ t: number; url: string; ok: boolean }>;
}

export function check(id: string, label: string, status: CheckStatus, detail: string, fix?: string): Check {
  return fix && status === 'differs' ? { id, label, status, detail, fix } : { id, label, status, detail };
}

/** Plain-object view of a note's data, or an empty object. */
export function dataOf(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
