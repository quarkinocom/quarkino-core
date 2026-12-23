/**
 * Zone matching (M29 T29.21, extended by M54 T54.6) — pure, and the heart of
 * "this courier serves Tehran and Karaj only".
 *
 * A destination is matched against every zone at five levels of specificity,
 * and the MOST SPECIFIC match wins: a postcode pattern beats a named place,
 * which beats a region code, which beats a country, which beats the union. An
 * overlapping country zone and postcode zone therefore resolve to the postcode
 * zone (AC3), and the level the match happened at is reported so the quote can
 * name it.
 *
 * ## Purity is the property this module exists for
 *
 * Nothing here reads a repository, and the division level did not change that.
 * A zone stores division IDS and the destination arrives with its division PATH
 * already resolved — injected by the caller exactly as `isUnionMember` already
 * is, which is the precedent that made the shape obvious. Resolving the path in
 * here would have been the easy way to write it and would have ended the
 * testability the whole shipping engine rests on.
 */

export type ZoneSpecificity = "postcode" | "division" | "region" | "country" | "union";

/**
 * ## Why `division` sits between `postcode` and `region`
 *
 * This is an explicit decision (T54.6 AC 3), and both neighbours were argued.
 *
 * **Above `region`** because a division IS a region, named better. `regionCodes`
 * holds ISO 3166-2 strings — `IR-23` (Tehran) — and a division is the same place picked
 * from a curated tree, at whatever depth the operator needs. A rule written
 * against the gazetteer should beat the same rule written as a code, or the
 * readable form loses to the unreadable one exactly when both apply, and the
 * whole reason this feature exists (F2: a rate a human can audit) is defeated.
 *
 * **Below `postcode`** and NOT above it, which is the half that took thought. A
 * postcode pattern is the finest instrument on this ladder: `1001?` addresses a
 * few streets. A division is anything from a neighbourhood to a CONTINENT, so
 * ranking it top would let a zone naming "Asia" beat a zone naming `1001?` —
 * more specific in intent, dramatically less specific in fact. Depth breaks
 * ties BETWEEN divisions (AC 5); it cannot be compared across dimensions,
 * because a postcode pattern has no depth.
 */
const SPECIFICITY_RANK: Record<ZoneSpecificity, number> = {
  postcode: 5,
  division: 4,
  region: 3,
  country: 2,
  union: 1,
};

export interface MatchableZone {
  id: string;
  countryCodes: string[];
  regionCodes: string[];
  postcodePatterns: string[];
  /** `Division.id`s this zone serves — a destination inside any of them matches (T54.6). */
  divisionIds?: string[];
  matchesUnion: boolean;
  sortOrder: number;
}

export interface Destination {
  countryCode: string;
  regionCode: string | null;
  postcode: string | null;
  /** Whether the country is in the customs union (Country.isEu) — resolved upstream. */
  isUnionMember: boolean;
  /**
   * The destination's place and every place containing it, as
   * `/<rootId>/…/<ownId>/` — resolved UPSTREAM, like `isUnionMember` (T54.6).
   *
   * It includes the division's own id, unlike `Division.path`, because a zone
   * naming the exact place an address sits in must match it. `null` for a
   * destination with no division, which is every destination that existed
   * before M54 — and the reason matching then falls back to precisely today's
   * behaviour (AC 4).
   */
  divisionPath?: string | null;
}

export interface ZoneMatch<Z extends MatchableZone> {
  zone: Z;
  specificity: ZoneSpecificity;
}

/**
 * How deep the matched division sits, or -1 when the match was not a division.
 *
 * This is AC 5, and it is a SEPARATE number from the specificity rank on
 * purpose: "most specific wins" between two division zones means the deeper
 * place wins — a neighbourhood rule beats a province rule — and that comparison
 * is only meaningful between two divisions. Folding depth into the rank would
 * make a deep division outrank a postcode pattern, which is exactly what the
 * rank comment above rejects.
 */
function divisionDepthOf(zone: MatchableZone, dest: Destination): number {
  if (!dest.divisionPath || !zone.divisionIds || zone.divisionIds.length === 0) return -1;
  // The path is `/a/b/c/`, so the segments ARE the ancestor chain, root first,
  // and an id's index in it is its depth. One split and a membership test — no
  // recursion, and no query.
  const chain = dest.divisionPath.split("/").filter(Boolean);
  let deepest = -1;
  for (const id of zone.divisionIds) {
    const at = chain.indexOf(id);
    if (at > deepest) deepest = at;
  }
  return deepest;
}

/**
 * A glob with `*` (any run) and `?` (one char), anchored, case-insensitive —
 * enough for postcode prefixes ("SW1*", "1001?") without pulling in a regex
 * dialect an admin would have to learn. Any regex metacharacter in the pattern
 * is escaped, so a stored pattern can never become an injection.
 */
export function postcodeMatches(pattern: string, postcode: string): boolean {
  const escaped = pattern
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  try {
    return new RegExp(`^${escaped}$`, "i").test(postcode.trim());
  } catch {
    return false;
  }
}

/**
 * The five zone properties `matchLevel` reads, in the order it tests them (#852).
 *
 * 🔴 **This list is the guard's, and the matcher's, and they must not drift.** A
 * zone with all five empty can never match any destination: it lists normally,
 * its rates list normally, and the offer simply never appears. The refusal at
 * write time has to enumerate exactly what the matcher tests, or a sixth
 * dimension added below would be a dimension the refusal does not know about —
 * and the failure mode would be a zone refused for having no places while
 * naming the only kind of place it has.
 *
 * `test/endpoint/_meta/zone-match-dimensions.test.ts` reads `matchLevel`'s body
 * and asserts the two agree in BOTH directions.
 */
export const ZONE_MATCH_DIMENSIONS = [
  "postcodePatterns",
  "divisionIds",
  "regionCodes",
  "countryCodes",
  "matchesUnion",
] as const;

export type ZoneMatchDimension = (typeof ZONE_MATCH_DIMENSIONS)[number];

/**
 * Whether a zone has any dimension at all to match on (#852).
 *
 * Kept HERE, beside the matcher, rather than in the admin service: the question
 * "can this zone ever match" is the matcher's own, and a copy of the answer in
 * the write path would be the drift this whole task is about.
 */
export function zoneCanMatch(zone: {
  countryCodes?: readonly string[];
  regionCodes?: readonly string[];
  postcodePatterns?: readonly string[];
  divisionIds?: readonly string[];
  matchesUnion?: boolean;
}): boolean {
  return ZONE_MATCH_DIMENSIONS.some((dimension) =>
    dimension === "matchesUnion" ? zone.matchesUnion === true : (zone[dimension]?.length ?? 0) > 0,
  );
}

/** The specificity at which `zone` matches `dest`, or null if it does not. */
function matchLevel(zone: MatchableZone, dest: Destination): ZoneSpecificity | null {
  const country = dest.countryCode.trim().toUpperCase();
  const region = dest.regionCode?.trim().toUpperCase() ?? null;
  const countryListed = zone.countryCodes.map((c) => c.trim().toUpperCase()).includes(country);

  /*
   * 🔴 A zone that names countries only applies inside them, whatever else
   * matches (#879).
   *
   * This sentence, and this line, are `commerce/tax/zone-resolver.ts`'s — the
   * other implementation of "which zone is this address in", which wrote the
   * rule down and has enforced it since M56. This one did not, and the
   * disagreement was money: `postcode` is the TOP of the ladder here, so
   * `{ countryCodes: ["FR"], postcodePatterns: ["75***"] }` matched an Italian
   * destination whose zip is `75100` (Matera) and BEAT the correct Italy zone.
   * A customer could reach it from ordinary input, because `POST /me/addresses`
   * validates the country and nothing about the postcode.
   *
   * The defect was never that one behaviour is self-evidently right. It was two
   * answers to one question in one product, and only one of them written down.
   *
   * **A zone with no country codes is unscoped, deliberately** — that is how a
   * postcode or division zone spanning countries is spelled, and
   * `test/integration/shipping-zone-division.test.ts` already relies on it.
   */
  if (zone.countryCodes.length > 0 && !countryListed) return null;

  if (dest.postcode && zone.postcodePatterns.some((p) => postcodeMatches(p, dest.postcode!))) {
    return "postcode";
  }
  if (divisionDepthOf(zone, dest) >= 0) {
    return "division";
  }
  if (region && zone.regionCodes.map((r) => r.toUpperCase()).includes(region)) {
    return "region";
  }
  if (countryListed) {
    return "country";
  }
  if (zone.matchesUnion && dest.isUnionMember) {
    return "union";
  }
  return null;
}

/**
 * The single best zone for a destination, or null when nothing matches (which
 * is "no offers", never an error — AC11).
 *
 * Ties at the same specificity break by DEPTH first when both matched on a
 * division (T54.6 AC 5), then by `sortOrder`, then by insertion — so the result
 * is deterministic and a deeper place always beats the one containing it.
 */
export function matchZone<Z extends MatchableZone>(
  zones: Z[],
  dest: Destination,
): ZoneMatch<Z> | null {
  return matchZones(zones, dest)[0] ?? null;
}

/**
 * Every zone the destination falls in, best first, by the order {@link matchZone} documents (F-498).
 * The best zone prices a method only if it has a rate for it: a postcode zone made for one island's
 * surcharge must not hide the methods it holds no rate for, so the caller falls back down this list.
 */
export function matchZones<Z extends MatchableZone>(zones: Z[], dest: Destination): ZoneMatch<Z>[] {
  const found: { match: ZoneMatch<Z>; depth: number }[] = [];
  for (const zone of zones) {
    const level = matchLevel(zone, dest);
    if (!level) continue;
    found.push({
      match: { zone, specificity: level },
      depth: level === "division" ? divisionDepthOf(zone, dest) : -1,
    });
  }
  // A stable sort keeps insertion order as the last tie-break.
  found.sort(
    (a, b) =>
      SPECIFICITY_RANK[b.match.specificity] - SPECIFICITY_RANK[a.match.specificity] ||
      b.depth - a.depth ||
      a.match.zone.sortOrder - b.match.zone.sortOrder,
  );
  return found.map((entry) => entry.match);
}
