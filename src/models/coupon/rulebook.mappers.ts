import type { CouponRulebook, CouponRulebookVersion } from "../../generated/prisma/client.js";
import type { CouponRuleDTO } from "./coupon.types.js";
import type { CouponRulebookDTO, CouponRulebookVersionDTO } from "./rulebook.types.js";
import { readFrozenAudience } from "../../services/coupon/audience.js";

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

export function toRulebookVersionDTO(row: CouponRulebookVersion): CouponRulebookVersionDTO {
  return {
    id: row.id,
    version: row.version,
    rules: asRules(row.rules),
    audience: readFrozenAudience(row.audienceQuery),
    publishedAt: row.publishedAt.toISOString(),
    publishedByUserId: row.publishedByUserId,
  };
}

export function toRulebookDTO(
  row: CouponRulebook & { publishedVersion?: CouponRulebookVersion | null },
): CouponRulebookDTO {
  return {
    id: row.id,
    name: row.name,
    draftRules: asRules(row.draftRules),
    audienceViewId: row.draftAudienceViewId,
    publishedVersion: row.publishedVersion ? toRulebookVersionDTO(row.publishedVersion) : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
