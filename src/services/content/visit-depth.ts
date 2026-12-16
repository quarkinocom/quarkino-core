/**
 * How far a read got — as a CLAIM, not a measurement (M66 T66.1, #427).
 *
 * ## Everything hard about this follows from one sentence
 *
 * This is an inbound write surface that anonymous callers post numbers about
 * themselves to. The browser transport that delivers it — the page-unload
 * beacon — is fire-and-forget, unordered, retried by the browser, and trivially
 * forgeable by anybody with a terminal. So the server treats every value here
 * as something a stranger asserted, and the four rules below are what make an
 * assertion safe to store:
 *
 * 1. **Bounded.** A number the server repeats without clamping is a number an
 *    attacker chooses. See the constants and why each is where it is.
 * 2. **Idempotent.** The same beacon delivered twice must leave the same value
 *    as delivered once. The natural implementation of "how long did they stay"
 *    is `+=`, and `+=` under a retrying transport measures the reader's network
 *    conditions rather than their attention.
 * 3. **Maximum, not last.** A reader who scrolls back up has still read that
 *    far, and out-of-order delivery must not turn that into a lower number.
 * 4. **No new identifier.** It reuses the visit's own dedupe key. A beacon that
 *    minted its own way to recognise a visitor would be a tracking surface
 *    added to a feature about paragraphs.
 */

/**
 * The longest dwell that will be believed, in seconds.
 *
 * Thirty minutes. Long enough for the longest article anybody writes here to be
 * read slowly with interruptions, and short enough that a tab left open over a
 * weekend does not enter the series as a reader who studied one page for
 * sixty hours. The failure it prevents is not fraud so much as arithmetic: one
 * forgotten tab outweighs a thousand real reads in any mean, and would outweigh
 * them in a median given enough forgotten tabs.
 */
export const MAX_DWELL_SECONDS = 1800;

/** Scroll depth is a percentage, and a percentage has two ends. */
export const MIN_SCROLL_DEPTH = 0;
export const MAX_SCROLL_DEPTH = 100;

/**
 * The share of the piece a reader must reach to count as having finished it.
 *
 * Not 100: the last stretch of a page is the footer, the comment box and the
 * related links, and a reader who reached the final paragraph has finished the
 * article whether or not they scrolled past the newsletter form. 90 is the
 * conventional choice and it is the one an editor means by "did they finish".
 */
export const COMPLETION_DEPTH = 90;

export interface DepthClaim {
  /** Seconds the client says the reader spent. */
  dwellSeconds?: number | null;
  /** The furthest percentage the client says the reader reached. */
  scrollDepth?: number | null;
}

export interface BoundedDepth {
  dwellSeconds: number | null;
  scrollDepth: number | null;
  /** Whether anything had to be bounded — stored, so a series knows its own basis. */
  clamped: boolean;
}

/**
 * Bound a claim, and say whether bounding was needed.
 *
 * A value that is not a finite number at all — `NaN`, `Infinity`, a string that
 * survived the schema, `null` — becomes `null` rather than zero. "Not reported"
 * and "reported as none" are different facts, and a fold that cannot tell them
 * apart counts every silent client as a reader who bounced immediately.
 */
export function clampDepth(claim: DepthClaim): BoundedDepth {
  const dwell = bound(claim.dwellSeconds, 0, MAX_DWELL_SECONDS);
  const scroll = bound(claim.scrollDepth, MIN_SCROLL_DEPTH, MAX_SCROLL_DEPTH);
  return {
    dwellSeconds: dwell.value,
    scrollDepth: scroll.value,
    clamped: dwell.clamped || scroll.clamped,
  };
}

function bound(
  raw: number | null | undefined,
  min: number,
  max: number,
): { value: number | null; clamped: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return { value: null, clamped: false };
  const rounded = Math.round(raw);
  if (rounded < min) return { value: min, clamped: true };
  if (rounded > max) return { value: max, clamped: true };
  return { value: rounded, clamped: false };
}

/**
 * The fewest samples a completion rate is reported at (M66 T66.2 AC 5).
 *
 * 🔴 Below this the rate is **suppressed rather than shown with a caveat**, and
 * the choice is deliberate. A rate over three readers is not a weak
 * measurement, it is a different kind of statement — "two of three finished"
 * reads as 67% and moves an editor exactly as much as 67% over three hundred,
 * because a percentage looks like a percentage. Publishing it beside a caveat
 * relies on the caveat being read, which is a bet nobody wins.
 *
 * The sample count is always reported, so the difference between "not enough
 * readers yet" and "nobody finished" is visible rather than inferred. It is a
 * constant for the reason `RELATED_SUPPORT_FLOOR` is: the only reason anybody
 * would ever lower it is to make a young instance's report look populated,
 * which is precisely when the number is least trustworthy.
 */
export const MIN_DEPTH_SAMPLES = 20;

/** The completion rate, or null when there is not enough to report one. */
export function completionRate(
  completedReads: number | null,
  depthSamples: number | null,
): number | null {
  if (completedReads === null || depthSamples === null) return null;
  if (depthSamples < MIN_DEPTH_SAMPLES) return null;
  return Math.round((completedReads / depthSamples) * 1000) / 10;
}
