import { isInvoiced } from "../invoice/invoice.service.js";
import { prisma } from "../../database/prisma.js";
import {
  findOrderById,
  findOrderInOrganization,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import type { OrgReach } from "../authz/org-reach.js";
import { decrementCouponUsageByCode } from "../../repositories/coupon/coupon.repository.js";
import {
  listLiveRedemptionsForOrder,
  releaseRedemptionForOrderCode,
} from "../../repositories/coupon/redemption.repository.js";
import { DRAFT_STATE_KEY } from "../order/order-desk.service.js";
import { lockPlacedOrder, rewriteOrderMoney } from "../order/order-recompose.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";

/**
 * Giving a coupon redemption back (M50 T50.6, #284).
 *
 * `Coupon.timesUsed` only ever incremented, so cancelling or amending an order
 * spent the customer's use with no way to return it — the workaround was
 * raising the limit for everybody or minting a replacement code.
 *
 * ## 🔴 D50.2 IS REVERSED, AND THIS IS THE RECORD OF WHY (W3.10, #829)
 *
 * This docblock used to open: *"There is no `CouponRedemption` table and there
 * deliberately is not going to be one."* Both gates derived their counts from
 * PAID orders carrying the code, so detaching the code restored the global
 * count and the customer's entitlement **by construction**, in one write, with
 * no second source of truth to reconcile. That was true, and it was a good
 * reason.
 *
 * It had one hole, and the hole was on the other side of the same coin: **a
 * count derived from a table cannot be CLAIMED.** `count(*)` is not a row, so
 * there is nothing to lock, and an N+1st order duplicates nothing, so no
 * constraint refuses it. The gate read the count, the checkout wrote the order,
 * and the two were different transactions — two concurrent redemptions of the
 * last use both succeeded (#829). The property that made a release free is
 * exactly the property that made a claim impossible.
 *
 * So there is a ledger now, and this service gives back a ROW instead of
 * restoring a count by omission. The cost D50.2 warned about is real and is
 * paid here rather than denied: `orders.coupon_code`, `coupon_redemptions` and
 * `Coupon.timesUsed` describe one fact in three places. The ledger is the only
 * one anything gates on; the column is the order's own snapshot; `timesUsed` is
 * display. #284's invariant case now compares `timesUsed` against the LEDGER.
 *
 * **What survives from D50.2 unchanged.** The release is still one atomic act
 * and still refuses a draft; and the reasoning that beat `unuseCoupon` still
 * holds, one level along — a counter that is the only record hides a lost
 * update (#573), and here the records are rows and the counter is derived from
 * them, so a drift is findable.
 *
 * ## A paid order is permitted, and nothing is charged (D50.8, AC 3)
 *
 * Releasing a coupon from a settled order raises what the customer owes. That
 * difference surfaces through `settlementOf()` as `owedCents`, exactly as an
 * added line does, and **no money moves implicitly** — taking the extra payment
 * is a separate, explicit act. That is the rule the whole edit surface is built
 * around and this is not the place to break it.
 *
 * An order with an INVOICE is refused, as every other change of its amount is
 * (F-113): the document states the discounted total, and a release would leave
 * the order disagreeing with it.
 *
 * ## Concurrency (AC 4)
 *
 * The ORDER's row lock, still, and not the rulebook's — which looks like an
 * inconsistency with `claimCouponRedemption` and is not. A claim decides
 * "is there budget left", a question about every order on the campaign, so it
 * has to serialise against them all. A release decides "does THIS order still
 * carry the code", a question about one row. The second releaser wakes, finds
 * `couponCode` already null, and does nothing — so two operators racing produce
 * one restored use, not two. Widening this to the rulebook would serialise
 * every release on a campaign behind every other for no correctness gain.
 */

export interface CouponReleaseResult {
  order: OrderWithDetail;
  /** What the discount was worth, in minor units — 0 for a draft. */
  restoredCents: number;
}

/**
 * What the CODE took off, as opposed to what an operator did.
 *
 * `discountCents` is the total; `manualDiscountCents` is the discretionary
 * slice an operator agreed on the phone (M39 T39.3a). The difference is the
 * coupon's, and releasing the code must not quietly take back a discount a
 * person promised.
 */
function couponShareOf(order: { discountCents: number; manualDiscountCents: number }): number {
  return Math.max(0, order.discountCents - order.manualDiscountCents);
}

/**
 * What ONE code took off.
 *
 * The last code left takes everything that is the codes'. With others beside
 * it, only the amount its claim recorded can say; a claim older than that
 * column cannot, and guessing would put a wrong total on a placed order.
 */
function shareOf(
  order: { discountCents: number; manualDiscountCents: number },
  recordedMinor: number | null,
  others: number,
  code: string,
): number {
  const ofCodes = couponShareOf(order);
  if (others === 0) return ofCodes;
  if (recordedMinor === null) {
    throw new ConflictError({ messageKey: "coupon.release_share_unknown", params: { code } });
  }
  // A line removed since may have cut the discount below what was recorded.
  return Math.min(recordedMinor, ofCodes);
}

export async function releaseOrderCoupon(
  orderId: string,
  code: string,
  actorId: string,
  access: OrgReach,
): Promise<CouponReleaseResult> {
  // Inside the caller's organisation (#1110). By id alone, an operator in one
  // organisation handed back a redemption on another's order and read the
  // order's body in the answer.
  const existing = await findOrderInOrganization(orderId, access);
  if (!existing) throw new NotFoundError({ messageKey: "order.not_found" });

  // A DRAFT's codes live in `order_coupons` and were never a redemption: the
  // claim happens at FINALISATION, and a draft has not been finalised. So there
  // is nothing here
  // to give back, and `DELETE /admin/orders/drafts/{id}/coupons/{code}` already
  // does the detaching and recomputes the total against the remaining chain.
  //
  // Refused rather than delegated, and the reason is the desk's optimistic
  // concurrency: `removeDraftCoupon` requires the version the operator read, so
  // that two people editing the same draft cannot silently overwrite each
  // other. Calling it from here would mean reading the version and passing it
  // straight back — supplying the very value the check exists to compare
  // against, which turns the guard off for this one caller. An operator using
  // the desk endpoint keeps it.
  if (existing.stateKey === DRAFT_STATE_KEY) {
    throw new ConflictError({ messageKey: "coupon.release_not_a_redemption" });
  }

  const wanted = code.trim().toUpperCase();

  const restoredCents = await prisma.$transaction(async (tx) => {
    // 🔒 THE WHOLE DECISION IS INSIDE THE LOCK, including the read the
    // arithmetic is computed from — a read taken before it is the stale
    // snapshot #573 was.
    const order = await lockPlacedOrder(tx, orderId);
    if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
    // A closed order belongs to a settled period (F-112). Putting the code's
    // discount back raises what the customer owes, so money moves; read here,
    // under the lock, so a close that lands first is seen.
    if (order.closedAt) throw new ConflictError({ messageKey: "order_payment.order_closed" });

    // Every code the order carries (F-113). The ledger has them all; the
    // order's own column names the first, and is all there is on an order whose
    // code was deleted before it was claimed.
    const claims = await listLiveRedemptionsForOrder(orderId, tx);
    const first = order.couponCode?.toUpperCase() ?? null;
    const carried = [
      ...new Set([...(first ? [first] : []), ...claims.map((claim) => claim.coupon.code)]),
    ];
    // The loser of a race lands here: the winner already took the code off. Not
    // an error — the requested end state is the state — but it must not
    // decrement a second time.
    if (carried.length === 0) return 0;
    if (!carried.includes(wanted)) {
      const released = await tx.couponRedemption.count({
        where: { orderId, status: "RELEASED", coupon: { code: wanted } },
      });
      if (released > 0) return 0;
      throw new ConflictError({
        messageKey: "coupon.not_on_order",
        params: { code: wanted },
      });
    }
    if (await isInvoiced(order, tx)) {
      throw new ConflictError({ messageKey: "order_desk.edit_invoiced" });
    }

    const claim = claims.find((candidate) => candidate.coupon.code === wanted);
    const remaining = carried.filter((candidate) => candidate !== wanted);
    const share = shareOf(order, claim?.discountMinor ?? null, remaining.length, wanted);

    // Computed again under the order's FROZEN rules, not today's: its stored
    // totals are what its invoice and its refunds are built on. The VAT inside
    // the discount comes back with it, where the whole share used to go to the
    // net.
    await rewriteOrderMoney(tx, order, {
      discountCents: order.discountCents - share,
      couponCode: remaining[0] ?? null,
      couponCodes: remaining,
    });
    // The ledger row is what the gates actually read (#829, W3.10). In the same
    // transaction as the detach, so the two cannot come apart — the failure
    // this prevents is a released order whose use is still spent, which reads
    // as a coupon nobody can use and no record of why.
    //
    // Keyed on the order AND the code, not on the order alone: an order may
    // carry several codes and this endpoint releases one of them.
    await releaseRedemptionForOrderCode(orderId, wanted, tx);
    // The displayed counter rises when the order is paid, so a claim that was
    // only held never raised it, and taking one off would hide somebody else's.
    if (claim?.status !== "HELD") {
      await decrementCouponUsageByCode(wanted, order.organizationId, tx);
    }
    return share;
  });

  void actorId;
  const order = await findOrderById(orderId);
  /* c8 ignore next -- the row was just updated inside a committed transaction */
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  return { order, restoredCents };
}
