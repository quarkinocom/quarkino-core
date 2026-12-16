import type { Coupon } from "../../generated/prisma/client.js";
import type { CouponDTO, CouponRuleDTO } from "./coupon.types.js";

/**
 * The rulebook fact every coupon read carries (#830).
 *
 * Required rather than optional, deliberately: a caller that reads a coupon
 * without its rulebook cannot say whether `rules` decides anything, and making
 * that a type error is what stops the next read from quietly answering `null`
 * for a coupon that is in fact governed.
 */
export type CouponRowWithRulebook = Coupon & {
  rulebook: { publishedVersionId: string | null };
};

export function toCouponDTO(row: CouponRowWithRulebook): CouponDTO {
  return {
    id: row.id,
    code: row.code,
    description: row.description,
    isActive: row.isActive,
    rules: Array.isArray(row.rules) ? (row.rules as unknown as CouponRuleDTO[]) : [],
    rulebookId: row.rulebookId,
    rulebookPublishedVersionId: row.rulebook.publishedVersionId,
    timesUsed: row.timesUsed,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
