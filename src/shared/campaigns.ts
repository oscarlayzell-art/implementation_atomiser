// The campaigns DY's script ran on a page, by name, as DY's own debugging calls report them:
// DYO.getUserObjectsAndVariations() (every campaign that ran) and DYO.getRenderedObjectsOnPage()
// (what DY put on the page), with each campaign's place from DY's configuration on the page
// (DYExps.otags). DY's troubleshooting article uses the same calls in the console. The watcher
// writes a 'campaigns' note; campaignsOf reads one back, trusting nothing in it.

/** One campaign DY's script ran, as the watcher noted it. */
export interface PageCampaign {
  /** The campaign's ID (DY's objectId): the ID DY's admin opens a campaign by. */
  id: string;
  name: string;
  /** The experience that served the visitor (conditionName, conditionId). */
  experience: string | null;
  experienceId: string | null;
  /** DY's own type, such as "SmartObject - Single". */
  type: string | null;
  /** The variations' names and IDs, as DYO names them. */
  variations: string[];
  variationIds: string[];
  /**
   * The experiment ID DY's script reports in its impression beacons (e in /var, expId in /batch),
   * and the variation IDs it reports (va, varIds), when DY's configuration on the page links them.
   */
  experiment: string | null;
  beaconVariations: string[];
  /** The served variation's share of traffic, in %, when DY's configuration gives it. */
  weight: number | null;
  /** Where DY places it: a CSS selector and how (before, after, replace…), when it is placed for you. */
  selector: string | null;
  place: string | null;
  /** Whether the selector matched an element when the note was written. Null without a selector. */
  found: boolean | null;
  /** DY put it on the page (DYO.getRenderedObjectsOnPage named it). */
  rendered: boolean;
}

export interface CampaignsNote {
  campaigns: PageCampaign[];
}

/** DY's control variation: the visitor got the original page (DY's article: "do_nothing_action"). */
export function isControl(c: Pick<PageCampaign, 'variations'>): boolean {
  return c.variations.length > 0 && c.variations.every((v) => /do[_ ]?nothing/i.test(v));
}

const str = (v: unknown, max = 300): string | null => (typeof v === 'string' && v ? v.slice(0, max) : typeof v === 'number' ? String(v) : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => str(x)).filter((x): x is string => x !== null).slice(0, 20) : []);

/** A 'campaigns' note's data, read back safely. Null when it holds none. */
export function campaignsOf(data: unknown): CampaignsNote | null {
  const d = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  if (!d || !Array.isArray(d.campaigns)) return null;
  const campaigns: PageCampaign[] = [];
  for (const raw of d.campaigns.slice(0, 200)) {
    const c = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
    const id = c && str(c.id);
    if (!c || !id) continue;
    campaigns.push({
      id,
      name: str(c.name) ?? `Campaign ${id}`,
      experience: str(c.experience),
      experienceId: str(c.experienceId),
      type: str(c.type),
      variations: strs(c.variations),
      variationIds: strs(c.variationIds),
      experiment: str(c.experiment),
      beaconVariations: strs(c.beaconVariations),
      weight: typeof c.weight === 'number' && Number.isFinite(c.weight) ? c.weight : null,
      selector: str(c.selector, 500),
      place: str(c.place),
      found: typeof c.found === 'boolean' ? c.found : null,
      rendered: c.rendered === true,
    });
  }
  return { campaigns };
}
