import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * The coupon redemption ledger (#829, W3.10).
 *
 * One row per order per code. `HELD` and `CONFIRMED` both spend a use;
 * `RELEASED` does not — which is the entire arithmetic, and the reason every
 * read below filters on the same set rather than on a status each caller
 * chooses for itself.
 *
 * ## Why these reads are not narrowed by organisation
 *
 * Every one of them is keyed on `couponId` or `rulebookId`, and a coupon
 * belongs to exactly one organisation. The key IS the narrowing: adding
 * `organizationId` would be a second predicate for the same fact, and the day
 * they disagreed the count would be wrong in the direction that lets a cap be
 * overspent. Registered in `organization-scope-reads.test.ts` with that reason.
 */

/** The statuses that spend a use. Exported so a caller cannot invent its own set. */
export const LIVE_REDEMPTION_STATUSES = ["HELD", "CONFIRMED"] as const;

const live = { in: [...LIVE_REDEMPTION_STATUSES] };

type Db = Prisma.TransactionClient | typeof prisma;
const db = (client?: Prisma.TransactionClient): Db => client ?? prisma;

export function countRedemptionsForCoupon(
  couponId: string,
  client?: Prisma.TransactionClient,
): Promise<number> {
  return db(client).couponRedemption.count({ where: { couponId, status: live } });
}

export function countRedemptionsForCouponAndUser(
  couponId: string,
  userId: string,
  client?: Prisma.TransactionClient,
): Promise<number> {
  return db(client).couponRedemption.count({ where: { couponId, userId, status: live } });
}

export function countRedemptionsForRulebook(
  rulebookId: string,
  client?: Prisma.TransactionClient,
): Promise<number> {
  return db(client).couponRedemption.count({ where: { rulebookId, status: live } });
}

export function countRedemptionsForRulebookAndUser(
  rulebookId: string,
  userId: string,
  client?: Prisma.TransactionClient,
): Promise<number> {
  return db(client).couponRedemption.count({ where: { rulebookId, userId, status: live } });
}

/**
 * The order's claims become spent (#829).
 *
 * `updateMany` with the status in the WHERE, which is the conditional-write
 * idiom of `docs/concurrency-contract.md`: a second settlement of the same
 * order matches nothing and stamps nothing, so `confirmedAt` records the first
 * settlement rather than the last webhook retry.
 */
export function confirmRedemptionsForOrder(
  orderId: string,
  client?: Prisma.TransactionClient,
): Promise<{ count: number }> {
  return db(client).couponRedemption.updateMany({
    where: { orderId, status: "HELD" },
    data: { status: "CONFIRMED", confirmedAt: new Date() },
  });
}

/**
 * The order's claims go back, whether they were held or already spent (#829).
 *
 * Both live statuses, because a cancelled PAID order has to return a CONFIRMED
 * use — that is what #284 was about — and an expired unpaid one has to return a
 * HELD one. A release that only reached `HELD` would leave every cancelled paid
 * order holding its use forever.
 */
export function releaseRedemptionsForOrder(
  orderId: string,
  client?: Prisma.TransactionClient,
): Promise<{ count: number }> {
  return db(client).couponRedemption.updateMany({
    where: { orderId, status: live },
    data: { status: "RELEASED", releasedAt: new Date() },
  });
}

/** The order's claims that still spend a use, oldest first, with their codes. */
export function listLiveRedemptionsForOrder(orderId: string, client?: Prisma.TransactionClient) {
  return db(client).couponRedemption.findMany({
    where: { orderId, status: live },
    orderBy: [{ heldAt: "asc" }, { id: "asc" }],
    select: { status: true, discountMinor: true, coupon: { select: { code: true } } },
  });
}

/** One code's claim on one order goes back — what `releaseOrderCoupon` gives back (#284). */
export function releaseRedemptionForOrderCode(
  orderId: string,
  code: string,
  client?: Prisma.TransactionClient,
): Promise<{ count: number }> {
  return db(client).couponRedemption.updateMany({
    where: { orderId, status: live, coupon: { code: code.trim().toUpperCase() } },
    data: { status: "RELEASED", releasedAt: new Date() },
  });
}
