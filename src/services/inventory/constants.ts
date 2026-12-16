/**
 * Names the inventory layer shares with the seed and the migrations (M38).
 *
 * Kept apart from the services that use them so a repository can import a key
 * without pulling a seed module — and its migration counterpart — into the
 * runtime graph.
 */

/** The base unit every product created before M38 is counted in. */
export const PIECE_UNIT_KEY = "piece";

/** The three tokens a unit's availability may hold, matching the DB check. */
export const AVAILABILITY = ["in_stock", "reserved", "sold"] as const;
export type Availability = (typeof AVAILABILITY)[number];
