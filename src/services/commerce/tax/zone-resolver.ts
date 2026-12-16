import { ZONE_MATCH_SCORE, type TaxAddress, type TaxZoneMatchLevel } from "./types.js";

/**
 * Which tax zone an address falls into (M29 T29.6) — pure, so the precedence
 * rules are testable without a database.
 *
 * Precedence is **most specific wins**: a postcode rule beats a region rule
 * beats a country rule beats the catch-all zone. Two equally specific zones are
 * separated by `priority`, then by key — deterministic, because "which zone did
 * this order use?" must have exactly one answer, forever.
 */

export interface ZoneCandidate {
  id: string;
  key: string;
  countryCodes: string[];
  regionCodes: string[];
  postcodePrefixes: string[];
  priority: number;
  isDefault: boolean;
}

export interface ZoneMatch<T extends ZoneCandidate = ZoneCandidate> {
  zone: T;
  level: TaxZoneMatchLevel;
}

function normalize(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

/** Postcodes are compared without spaces — "SW1A 1AA" and "SW1A1AA" are one place. */
function normalizePostcode(value: string | null | undefined): string {
  return normalize(value).replace(/\s+/g, "");
}

/** How specifically a zone matches an address, or null when it does not. */
export function matchLevel(zone: ZoneCandidate, address: TaxAddress): TaxZoneMatchLevel | null {
  const country = normalize(address.countryCode);
  const region = normalize(address.regionCode);
  const postcode = normalizePostcode(address.postcode);

  const countryListed = zone.countryCodes.some((c) => normalize(c) === country);
  // A zone that names countries only applies inside them, whatever else matches.
  if (zone.countryCodes.length > 0 && !countryListed) return null;

  if (zone.postcodePrefixes.length > 0) {
    const hit =
      postcode && zone.postcodePrefixes.some((p) => postcode.startsWith(normalizePostcode(p)));
    // A postcode-scoped zone that misses is not a broader match — it is no match.
    return hit ? "postcode" : null;
  }
  if (zone.regionCodes.length > 0) {
    const hit = region && zone.regionCodes.some((r) => normalize(r) === region);
    return hit ? "region" : null;
  }
  if (countryListed) return "country";
  return zone.isDefault ? "default" : null;
}

/**
 * The single zone an address resolves to, or null when nothing matches and the
 * instance has no catch-all zone (a legitimate "no tax configured here" state,
 * not an error).
 */
export function resolveZone<T extends ZoneCandidate>(
  zones: T[],
  address: TaxAddress,
): ZoneMatch<T> | null {
  let best: ZoneMatch<T> | null = null;
  for (const zone of zones) {
    const level = matchLevel(zone, address);
    if (!level) continue;
    if (!best || better({ zone, level }, best)) best = { zone, level };
  }
  return best;
}

/** Strictly-ordered comparison so the winner never depends on input order. */
function better<T extends ZoneCandidate>(candidate: ZoneMatch<T>, current: ZoneMatch<T>): boolean {
  const byLevel = ZONE_MATCH_SCORE[candidate.level] - ZONE_MATCH_SCORE[current.level];
  if (byLevel !== 0) return byLevel > 0;
  const byPriority = candidate.zone.priority - current.zone.priority;
  if (byPriority !== 0) return byPriority > 0;
  return candidate.zone.key.localeCompare(current.zone.key) < 0;
}
