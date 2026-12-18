// Tests built from the test catalogue (claude.ai artifact "Atomiser test catalogue") that aren't
// merged into main yet. The panel marks each one with a small badge, so the account manager can watch
// how it behaves on real sites and act on it in the catalogue by its ID. Empty this list when the
// PR that carries them merges. Pure, so it's tested in Node.

export interface NewTest {
  /** The catalogue's ID: N for a new test, R for a change from the overlap review, T for ticket wording. */
  ref: string;
  /** The build it first shipped in. */
  version: string;
  kind: 'new' | 'changed';
  /** What changed, in a few words, for the badge's tooltip. */
  what: string;
}

// Empty: every catalogue test so far (N2-N14, R1-R13) merged into main for 1.0.0.
const NEW_TESTS: Record<string, NewTest> = {};

/** The not-yet-merged test behind a check, by its ID ("event.prop.cuid" and "event.cuid" alike). */
export function newTestOf(id: string): NewTest | null {
  return NEW_TESTS[id] ?? NEW_TESTS[id.replace(/^event\.prop\./, 'event.')] ?? null;
}

/** The badge's tooltip. */
export function newTestTitle(t: NewTest): string {
  return `${t.kind === 'new' ? 'New test' : 'Changed test'} ${t.ref} (${t.version}, not merged yet): ${t.what}. Right or wrong here? Find ${t.ref} in the Atomiser test catalogue.`;
}
