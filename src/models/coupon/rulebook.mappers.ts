import type { CouponRulebook, CouponRulebookVersion } from "../../generated/prisma/client.js";
import type { CouponRuleDTO } from "./coupon.types.js";
import type { CouponRulebookDTO, CouponRulebookVersionDTO } from "./rulebook.types.js";
import { readFrozenAudience } from "../../services/coupon/audience.js";
import { hasUnpublishedChanges } from "../../services/coupon/rulebook-draft.js";
import type { ActorRef } from "../../services/actor/actor.js";

/**
 * A stored rule list, as a DTO.
 *
 * A `Json` column is `unknown` until something narrows it, and a draft is
 * deliberately allowed to be invalid (T55.4c AC5), so the narrowing here is
 * shape-only: anything that is not an array reads as no rules. That is the same
 * answer the engine gives, and giving a different one would let the admin
 * display and the evaluation disagree about what a draft contains.
 */
function asRules(value: unknown): CouponRuleDTO[] {
  return Array.isArray(value) ? (value as CouponRuleDTO[]) : [];
}

/** Who published what, resolved for the whole answer in one query. */
type Actors = ReadonlyMap<string, ActorRef>;

export function toRulebookVersionDTO(
  row: CouponRulebookVersion,
  actors: Actors,
): CouponRulebookVersionDTO {
  return {
    id: row.id,
    version: row.version,
    rules: asRules(row.rules),
    audience: readFrozenAudience(row.audienceQuery),
    publishedAt: row.publishedAt.toISOString(),
    publishedByUserId: row.publishedByUserId,
    publishedBy: row.publishedByUserId ? (actors.get(row.publishedByUserId) ?? null) : null,
  };
}

export function toRulebookDTO(
  row: CouponRulebook & {
    publishedVersion?: CouponRulebookVersion | null;
    draftAudienceView?: { query: unknown } | null;
  },
  actors: Actors,
): CouponRulebookDTO {
  return {
    id: row.id,
    name: row.name,
    draftRules: asRules(row.draftRules),
    audienceViewId: row.draftAudienceViewId,
    publishedVersion: row.publishedVersion
      ? toRulebookVersionDTO(row.publishedVersion, actors)
      : null,
    hasUnpublishedChanges: hasUnpublishedChanges(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
