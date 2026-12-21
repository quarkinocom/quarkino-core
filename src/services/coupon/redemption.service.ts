import type { Prisma } from "../../generated/prisma/client.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { ConflictError } from "../../utils/app-error.js";
import { whereForOrg } from "../authz/scope.js";
import {
  countRedemptionsForCoupon,
  countRedemptionsForCouponAndUser,
  countRedemptionsForRulebook,
  countRedemptionsForRulebookAndUser,
} from "../../repositories/coupon/redemption.repository.js";
import { redemptionCapVerdict, usesRulebookScope } from "./rules/caps.js";
import type { CouponRule } from "./types.js";

/**
 * Claiming a coupon's redemption budget (#829, W3.10).
 *
 * ## The order used to BE the redemption record, and could not be claimed
 *
 * D50.2 derived both caps from PAID orders carrying the code, which made a
 * release one write with nothing to reconcile — and made a claim impossible.
 * `count(*)` is not a row: there is nothing to lock and no constraint that
 * refuses an N+1st order, because an N+1st order duplicates nothing. The gate
 * read the count, the checkout wrote the order, and the two were different
 * transactions. Two concurrent redemptions of the last use both passed.
 *
 * ## 🔴 The lock is on the RULEBOOK, and that is not a detail
 *
 * A cap may be scoped to one code or to the whole campaign (M55 T55.4d). A lock
 * on the COUPON row serialises the per-code caps and lets two DIFFERENT codes
 * on one rulebook race straight past the campaign-wide one — the same defect,
 * one level up, and invisible to any test that uses a single code. Every coupon
 * belongs to exactly one rulebook, so the rulebook row is the one lock that
 * covers all four caps. Contention is bounded by how popular a campaign is,
 * which is the scarce thing being rationed.
 *
 * ## The cap is decided by the code that decided it at the cart
 *
 * `redemptionCapVerdict` is what `USAGE_LIMIT` and `ONE_PER_CUSTOMER` evaluate
 * through. See `rules/caps.ts` for why that matters more than it looks.
 *
 * ## Idiom
 *
 * `docs/concurrency-contract.md` idiom **C**, the row lock — the one reserved
 * for a decision that is not a single-row write. The decision here reads four
 * counts and writes a fifth row, so no conditional `UPDATE … WHERE` can carry
 * it; that is the criterion C exists for.
 */

export interface RedemptionClaimInput {
  /** The code as the order carries it; matched upper-cased, as everywhere. */
  code: string;
  /**
   * The rulebook version the customer was QUOTED under (#687).
   *
   * Read directly rather than re-resolved. `resolveRules`'s three-way answer is
   * for the moment a code is APPLIED; by the time this runs the answer has been
   * given and recorded, and re-deriving it could land on a version published in
   * between — so the claim would enforce a cap the customer was never shown.
   * Null means no version was ever published, and the coupon's own retained
   * `rules` column is the last thing left, which is where `resolveRules` ends
   * too.
   */
  rulebookVersionId: string | null;
  /** What the code took off this order, in minor units (F-113). */
  discountMinor: number;
  orderId: string;
  userId: string | null;
  /**
   * The ORDER's organisation (#1076). A code is only ever redeemable in its own
   * organisation, so the claim resolves it there — a code another organisation
   * minted names no coupon here, exactly as one that was deleted does.
   */
  organizationId: string;
}

const asRules = (value: unknown): CouponRule[] =>
  Array.isArray(value) ? (value as CouponRule[]) : [];

/**
 * Takes one use of `code` for `orderId`, or refuses with the gate's own reason.
 *
 * 🔴 MUST be called inside the order's own transaction. The lock it takes is
 * released when that transaction commits, and a claim committed separately from
 * the order it is for would spend a use on an order that rolled back.
 */
export async function claimCouponRedemption(
  tx: Prisma.TransactionClient,
  input: RedemptionClaimInput,
): Promise<void> {
  const code = input.code.trim().toUpperCase();
  const coupon = await tx.coupon.findFirst({
    where: { code, ...whereForOrg("own_org", input.organizationId) },
    select: { id: true, organizationId: true, rulebookId: true, rules: true },
  });
  // A code naming no coupon. It happens: an operator may delete a code while a
  // cart still carries it. There is no budget to spend and no cap to enforce,
  // so the order keeps the code as its own snapshot and gets no ledger row —
  // which is what "this code no longer exists" should look like in a ledger.
  if (!coupon) return;

  // 🔒 EVERYTHING BELOW IS INSIDE THE LOCK, including the counts the decision is
  // taken from. A count read before it is the stale snapshot #829 reported.
  await tx.$queryRaw`SELECT "id" FROM "coupon_rulebooks" WHERE "id" = ${coupon.rulebookId} FOR UPDATE`;

  const version = input.rulebookVersionId
    ? await tx.couponRulebookVersion.findFirst({
        where: { id: input.rulebookVersionId, ...whereForOrg("own_org", input.organizationId) },
        select: { rules: true },
      })
    : null;
  const rules = asRules(version?.rules ?? coupon.rules);

  const campaignWide = usesRulebookScope(rules);
  const verdict = redemptionCapVerdict(rules, {
    global: await countRedemptionsForCoupon(coupon.id, tx),
    customer: input.userId
      ? await countRedemptionsForCouponAndUser(coupon.id, input.userId, tx)
      : 0,
    // `null` is NOT COUNTED, never "none" — the distinction `USAGE_LIMIT`
    // refuses on, so an uncounted campaign cap fails closed instead of reading
    // as unlimited.
    rulebook: campaignWide ? await countRedemptionsForRulebook(coupon.rulebookId, tx) : null,
    rulebookCustomer:
      campaignWide && input.userId
        ? await countRedemptionsForRulebookAndUser(coupon.rulebookId, input.userId, tx)
        : null,
    hasCustomer: input.userId !== null,
  });
  if (!verdict.ok) {
    throw new ConflictError({
      messageKey: verdict.reasonKey ?? "coupon.usage_limit_reached",
      ...(verdict.reasonParams ? { params: verdict.reasonParams } : {}),
    });
  }

  try {
    await tx.couponRedemption.create({
      data: {
        organizationId: coupon.organizationId,
        couponId: coupon.id,
        rulebookId: coupon.rulebookId,
        orderId: input.orderId,
        userId: input.userId,
        discountMinor: input.discountMinor,
      },
    });
  } catch (error) {
    // This order already holds this code. Idempotent rather than an error: the
    // use is claimed, by this very order, and claiming it twice is exactly what
    // `@@unique([orderId, couponId])` exists to stop.
    if (!isUniqueViolation(error)) throw error;
  }
}
