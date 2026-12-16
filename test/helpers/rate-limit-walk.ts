import type { EndpointRow } from "../../scripts/endpoint-inventory/lib.js";
import { tierFor } from "../../src/config/rate-limit-tiers.js";

/**
 * The two questions the rate-limit policy walk asks of every endpoint of an
 * app (#26 AC5/AC6), shared so it can be asked of ANY app: the core's, in
 * `test/endpoint/_meta/rate-limit-policy.test.ts`, and one with a module from
 * outside `src/` composed in (M70 T70.8 AC4). A module cannot step around a
 * rule that walks the live surface.
 */

/** Endpoints that carry no tier and are not allow-listed, by id. */
export function untieredEndpoints(
  rows: readonly EndpointRow[],
  allowlist: Readonly<Record<string, string>> = {},
): string[] {
  return rows.filter((row) => !row.rateLimitTier && !allowlist[row.id]).map((row) => row.id);
}

/** Endpoints stamped with a tier other than the one they derive, each as a line. */
export function misderivedTiers(rows: readonly EndpointRow[]): string[] {
  const wrong: string[] = [];
  for (const row of rows) {
    if (!row.rateLimitTier) continue;
    const { tier } = tierFor(row.id, row.auth, row.method);
    if (tier !== row.rateLimitTier)
      wrong.push(`${row.id}: stamped ${row.rateLimitTier}, derives ${tier}`);
  }
  return wrong;
}
