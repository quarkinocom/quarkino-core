import type { ActorRef } from "../../services/actor/actor.js";
import type { CouponRuleDTO } from "./coupon.types.js";

/**
 * What a rulebook and its versions look like on the wire (M55 T55.4c, #555).
 *
 * Separate from `coupon.types.ts` because a rulebook is a different noun: a
 * coupon is a CODE somebody types, a rulebook is the promotion behind it, and
 * T55.4d puts many of the first behind one of the second.
 */

/** One published, immutable set of rules. */
export interface CouponRulebookVersionDTO {
  id: string;
  version: number;
  rules: CouponRuleDTO[];
  /**
   * The audience frozen with those rules (M55 T55.4e), or null for a promotion
   * open to everyone. A copy, not a reference: the saved view it came from may
   * be edited or deleted without changing who this version is for.
   */
  audience: { name: string; query: Record<string, unknown> } | null;
  publishedAt: string;
  /** Null once the operator who published it is gone — the version outlives them. */
  publishedByUserId: string | null;
  /** The same person, by name (#222). */
  publishedBy: ActorRef | null;
}

export interface CouponRulebookDTO {
  id: string;
  name: string;
  /** What the operator is editing. Read by nothing that redeems. */
  draftRules: CouponRuleDTO[];
  /** The saved view the audience is being authored from, while drafting. */
  audienceViewId: string | null;
  /** Null before the first publish: a promotion nobody can redeem yet. */
  publishedVersion: CouponRulebookVersionDTO | null;
  /** Would publishing now change anything? True before the first publish (#222). */
  hasUnpublishedChanges: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * What the draft would do to a cart the caller made up.
 *
 * The same fields the engine returns, with the money named the way every other
 * response names it. `eligible: false` carries the reason key so the admin can
 * show the operator WHY — including `coupon.unknown_rule`, which is how a draft
 * that publish would refuse explains itself before anybody tries.
 */
export interface CouponRulebookPreviewDTO {
  eligible: boolean;
  reasonKey?: string;
  /** `reasonKey`'s sentence, in the reader's language. */
  reason?: string;
  reasonParams?: Record<string, string | number>;
  discountMinor: number;
  freeShipping: boolean;
  giftProductIds: string[];
}
