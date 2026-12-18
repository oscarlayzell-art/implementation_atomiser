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

const NEW_TESTS: Record<string, NewTest> = {
  'api.context': { ref: 'N4', version: '0.7.37', kind: 'new', what: 'Choose sends the page’s own context' },
  'api.consent': { ref: 'N2', version: '0.7.39', kind: 'new', what: 'the API’s consent matches the page’s' },
  'identity.session-life': { ref: 'N14', version: '0.7.56', kind: 'new', what: '_dyjsession lasts about 30 minutes, whoever writes it' },
  'identity.stable': { ref: 'N9', version: '0.7.41', kind: 'new', what: '_dyid stays the same all visit; its ticket is a Consent ticket (0.7.46)' },
  'event.hashedEmail': { ref: 'N10', version: '0.7.41', kind: 'changed', what: 'a hashed email must be SHA-256 and match the test login; new ticket wording (0.7.46)' },
  'event.cuid': { ref: 'N10', version: '0.7.41', kind: 'changed', what: 'a cuid with cuidType "he" must be SHA-256 and match the test login; new ticket wording (0.7.46)' },
  'setup.context-first': { ref: 'R1', version: '0.7.37', kind: 'changed', what: 'shows the Context page’s verdict, so the two never disagree' },
  'event.productId': { ref: 'R3', version: '0.7.37', kind: 'changed', what: 'judges Add to Cart’s SKU against the product page, once; new ticket wording (0.7.46)' },
  'event.order': { ref: 'R10', version: '0.7.55', kind: 'changed', what: 'one row per Add to Cart (no second row for the tab), and one ticket with Context’s row, with the fix' },
  'context.order': { ref: 'R10', version: '0.7.55', kind: 'changed', what: 'its ticket is the Events row’s: one ticket for a late Add to Cart' },
  'event.views': { ref: 'R4', version: '0.7.37', kind: 'changed', what: 'a page-view burst is judged here, once per page load' },
  'errors.csp': { ref: 'R5', version: '0.7.37', kind: 'changed', what: 'a report-only policy is a note, not a failure' },
  'errors.failed': { ref: 'R5', version: '0.7.37', kind: 'changed', what: 'a report-only policy’s reports are not failed requests' },
  'consent.accept': { ref: 'N11', version: '0.7.55', kind: 'changed', what: 'also judges an opt-out in the banner: DY must hear accepted: false on that same page; new ticket wording' },
  'consent.timing': { ref: 'R13', version: '0.7.54', kind: 'changed', what: 'says “Can’t tell” when there’s no true or false value, and leaves a consent flip to identity.stable' },
  'event.value': { ref: 'R8', version: '0.7.37', kind: 'changed', what: 'an empty Sync Cart must be worth exactly 0; new ticket wording (0.7.46)' },
};

/** The not-yet-merged test behind a check, by its ID ("event.prop.cuid" and "event.cuid" alike). */
export function newTestOf(id: string): NewTest | null {
  return NEW_TESTS[id] ?? NEW_TESTS[id.replace(/^event\.prop\./, 'event.')] ?? null;
}

/** The badge's tooltip. */
export function newTestTitle(t: NewTest): string {
  return `${t.kind === 'new' ? 'New test' : 'Changed test'} ${t.ref} (${t.version}, not merged yet): ${t.what}. Right or wrong here? Find ${t.ref} in the Atomiser test catalogue.`;
}
