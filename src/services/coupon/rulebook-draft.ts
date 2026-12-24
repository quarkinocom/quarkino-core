import { isDeepStrictEqual } from "node:util";
import { readFrozenAudience } from "./audience.js";

/** The two sides of a promotion, as they are stored. */
export interface DraftAndPublished {
  draftRules: unknown;
  /** The view the draft's audience is written from; null when the draft names none. */
  draftAudienceView?: { query: unknown } | null;
  publishedVersion?: { rules: unknown; audienceQuery: unknown } | null;
}

const rulesOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * Would publishing now change anything (#222)? True before the first publish.
 *
 * The audience is compared by its question, as publishing would copy it: a view
 * that was edited since counts, one that was only renamed does not. The order
 * of the rules counts, because a version keeps it; the order of a rule's keys
 * does not.
 */
export function hasUnpublishedChanges(rulebook: DraftAndPublished): boolean {
  const live = rulebook.publishedVersion;
  if (!live) return true;
  if (!isDeepStrictEqual(rulesOf(rulebook.draftRules), rulesOf(live.rules))) return true;
  const drafted = rulebook.draftAudienceView?.query ?? null;
  const frozen = readFrozenAudience(live.audienceQuery)?.query ?? null;
  return !isDeepStrictEqual(drafted, frozen);
}
