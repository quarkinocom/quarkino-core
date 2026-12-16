/**
 * Campaign attribution on a short link, and the two rules that keep it honest
 * (M65 T65.3, #499).
 *
 * #499 asks for "measurable outreach beyond a raw count, and **it stays
 * aggregate**". `IpBlock`'s header says what "aggregate" means in this
 * codebase, in fewer words: _abuse control needs a key and an expiry, not an
 * address book._ So a campaign is a DIMENSION on a daily count — one more
 * column on `ShortLinkClickDay` — and never a per-click row with a visitor in
 * it. There is no new table here, and that is the design.
 *
 * ## 🔒 What the resolver is now given, and what it is still not
 *
 * Following a short link used to be handed the key and nothing else, which was
 * a stronger guarantee than a rule: there was no address or user agent in scope
 * to store even by accident. This task widens that by exactly one thing — the
 * request's QUERY STRING — and the widening is bounded here rather than in the
 * resolver: only the five `utm_*` keys are ever read out of it, and only
 * `utm_campaign` is ever stored.
 *
 * A query string is not an address. It carries what the person who BUILT the
 * link wrote, not a fact about the person who followed it, which is the whole
 * difference between attribution and tracking.
 *
 * ## D65.6a — stored AND appended, and the destination wins a collision
 *
 * The campaign is recorded for our own counting and appended to the
 * destination, so the storefront's own analytics sees it too. With one rule: if
 * the destination URL **already carries** that parameter, its value stands.
 *
 * Somebody who put a fully-formed UTM URL inside a short link did so
 * deliberately. Without the rule, a short link silently rewrites their
 * campaign — and **their** report becomes wrong rather than ours, which is
 * worse, because we never find out.
 *
 * ## AC 8 — an unbounded dimension is a table that grows with traffic
 *
 * A campaign parameter an attacker (or a careless integration) varies per click
 * would add a row per click, which is exactly the per-click table this feature
 * refuses to build, arriving through the back door. So the number of DISTINCT
 * campaigns per link per day is capped, and everything past the cap is counted
 * under one declared bucket rather than dropped: a link shared without
 * parameters, and one shared with a thousand, must both still appear in the
 * totals (AC 6).
 */

/** The five parameters that make up a campaign, in the order they are appended. */
export const UTM_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
] as const;

export type UtmKey = (typeof UTM_KEYS)[number];

/**
 * The bucket for a click with no campaign at all.
 *
 * The EMPTY STRING, and it is chosen rather than defaulted. A null would be the
 * obvious column default and it is the trap: in PostgreSQL two nulls are not
 * equal, so a unique key containing one does not constrain — the upsert would
 * insert a second row every flush and the counter would silently stop counting.
 *
 * It also cannot collide with a real campaign, because a value that normalises
 * to empty IS no campaign. And it is what every row written before this task
 * means, so the migration's default is the same value as its meaning.
 */
export const CAMPAIGN_NONE = "";

/**
 * The bucket everything past the cardinality cap is counted under.
 *
 * The parentheses are deliberate: `normaliseCampaign` strips every character
 * outside the slug charset, so no operator-supplied value can ever normalise to
 * this string. The bucket therefore means exactly one thing, and cannot be
 * confused with a campaign somebody actually named "other".
 */
export const CAMPAIGN_OVERFLOW = "(other)";

/**
 * How many distinct campaigns one link may accumulate in one day.
 *
 * Fifty is far past what a real campaign set looks like — a link is shared on a
 * handful of channels — and small enough that a hostile or broken integration
 * cannot turn a daily counter into a per-click log. What happens past it is
 * declared rather than silent: the clicks are still counted, under
 * `CAMPAIGN_OVERFLOW`.
 */
export const MAX_CAMPAIGNS_PER_LINK_DAY = 50;

/** How long a stored campaign may be. Longer is truncated, never rejected. */
export const MAX_CAMPAIGN_LENGTH = 64;

/** How long an appended UTM value may be. Longer is dropped rather than truncated. */
const MAX_UTM_VALUE_LENGTH = 200;

/**
 * The charset a stored campaign is reduced to.
 *
 * Lower-case slug characters, on `url-path.ts`'s reasoning for lower-casing a
 * path: the web treats these as distinct and humans do not, and an aggregate an
 * operator reads should say "this campaign got four hundred clicks" rather than
 * say it three times for three capitalisations a mail client invented.
 */
const CAMPAIGN_STRIP = /[^a-z0-9._-]+/g;

/**
 * Reduce a raw `utm_campaign` to the value stored as the dimension.
 *
 * Returns `CAMPAIGN_NONE` for anything that is not a campaign — absent, blank,
 * or made entirely of characters outside the charset. That is an ANSWER, not a
 * failure: the click still counts (AC 6).
 */
export function normaliseCampaign(raw: unknown): string {
  if (typeof raw !== "string") return CAMPAIGN_NONE;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(CAMPAIGN_STRIP, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) return CAMPAIGN_NONE;
  return cleaned.slice(0, MAX_CAMPAIGN_LENGTH);
}

/** The UTM parameters present on a request, cleaned but not yet normalised. */
export type UtmParams = Partial<Record<UtmKey, string>>;

/**
 * Read the campaign parameters out of a request query.
 *
 * Only these five keys are ever read. Everything else in the query — a
 * `fbclid`, a session token somebody pasted, whatever an ad network appended —
 * is not looked at, which is a narrower promise than "we do not store it".
 *
 * An over-long value is DROPPED rather than truncated: a truncated campaign is
 * a different campaign, silently, and a URL built from one would be wrong in a
 * way nobody could see.
 */
export function readUtmParams(query: unknown): UtmParams {
  if (typeof query !== "object" || query === null) return {};
  const source = query as Record<string, unknown>;
  const out: UtmParams = {};
  for (const key of UTM_KEYS) {
    const raw = source[key];
    if (typeof raw !== "string") continue;
    const value = raw.trim();
    if (!value || value.length > MAX_UTM_VALUE_LENGTH) continue;
    out[key] = value;
  }
  return out;
}

/**
 * Append the campaign to the destination — without overwriting what is there.
 *
 * D65.6a's rule, implemented as `has()` rather than as a merge, because the two
 * differ only in the case that matters. Works for both target kinds: an
 * internal path is resolved against a placeholder origin so `URL` can parse it,
 * and only the path-and-query half is returned.
 *
 * A destination that cannot be parsed is returned untouched. That is the safe
 * failure: a link that still works and is not attributed beats a link that does
 * not work.
 */
export function appendUtmParams(target: string, params: UtmParams): string {
  const keys = UTM_KEYS.filter((key) => params[key] !== undefined);
  if (keys.length === 0) return target;

  const internal = target.startsWith("/");
  let url: URL;
  try {
    url = new URL(target, internal ? "https://placeholder.invalid" : undefined);
  } catch {
    return target;
  }

  for (const key of keys) {
    // The destination's own value stands. Somebody who wrote a fully-formed
    // UTM URL inside a short link did so deliberately, and overwriting it makes
    // THEIR report wrong — which is worse than ours being wrong, because we
    // never find out.
    if (url.searchParams.has(key)) continue;
    url.searchParams.set(key, params[key]!);
  }

  return internal ? `${url.pathname}${url.search}${url.hash}` : url.toString();
}

/**
 * Which campaign bucket a click belongs in, given what is already recorded.
 *
 * The cap is applied against the campaigns this link ALREADY has for the day,
 * so it bounds the stored dimension rather than one process's memory. A
 * campaign already present is always itself — the cap closes the door on new
 * values, never on ones already being counted, or a busy campaign would start
 * landing in the overflow bucket halfway through its own day.
 */
export function bucketFor(campaign: string, existing: ReadonlySet<string>): string {
  if (campaign === CAMPAIGN_NONE) return CAMPAIGN_NONE;
  if (existing.has(campaign)) return campaign;
  // `CAMPAIGN_NONE` is not a campaign and does not consume a slot; the overflow
  // bucket does not consume one either, or the cap would shrink by one the
  // moment it was first reached.
  const named = [...existing].filter(
    (value) => value !== CAMPAIGN_NONE && value !== CAMPAIGN_OVERFLOW,
  ).length;
  return named >= MAX_CAMPAIGNS_PER_LINK_DAY ? CAMPAIGN_OVERFLOW : campaign;
}
