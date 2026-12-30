import type { Prisma } from "../../../generated/prisma/client.js";
import { amountForReader, formatAmountForMessage } from "../../currency/format-amount.js";
import { ConflictError } from "../../../utils/app-error.js";
import { logger } from "../../../lib/logger.js";
import { appendOrderEvent, orderInclude } from "../../../repositories/order/order.repository.js";
import {
  releaseOrderReservations,
  returnOrderPiece,
  sellPieceToOrder,
  type Piece,
} from "../../../repositories/cart/reservation.repository.js";
import { ensureImplicitUnit } from "../../../repositories/catalog/product-unit.repository.js";
import { prisma } from "../../../database/prisma.js";
import { incrementCouponUsageByCode } from "../../../repositories/coupon/coupon.repository.js";
import { markWaitlistPurchased } from "../../inventory/waitlist.js";
import {
  confirmRedemptionsForOrder,
  listLiveRedemptionsForOrder,
  releaseRedemptionsForOrder,
} from "../../../repositories/coupon/redemption.repository.js";
import { documentInsufficiency, issueInvoiceForOrder } from "../../invoice/invoice.service.js";
import { sayNotInvoiced } from "../order-uninvoiced.js";
import { notify } from "../../notifications/notify.js";
import { contactLabel } from "../../notifications/record-contact.js";
import { orderRecipients } from "../order-contact.js";
import { withdrawOpenAttempts } from "../open-attempts.js";
import { refundOrderPayment } from "../refund-claim.js";
import { requireLineKind } from "../../catalog/product-kind.js";
import { grantDownloadsForOrder, revokeDownloadsForOrder } from "../order-downloads.service.js";
import { fulfilLines, plansGrantedByKinds, revokeLines } from "../line-kind-hooks.js";
import { releaseBookingForOrder } from "../../../repositories/shipping/slot.repository.js";
import { createShipmentForOrder, fetchTrackingForOrder } from "../../shipping/carrier.service.js";
import { walletApi } from "../../../modules/wallet/public/index.js";
import { hasClaimedPaymentFor } from "../../../modules/payments/public/index.js";
import { resolveSaleRules } from "../../commerce/sale-rules/resolve.js";
import { PRODUCT_TYPE_KEY } from "../../catalog/catalog-read.service.js";
import {
  endSubscriptionsForOrder,
  plansOnOrder,
  subscriptionForOrderPlan,
} from "../../membership/subscription.service.js";
import { bustEntitlements } from "../../../lib/cache/entitlement-cache.js";
import { notifyNewMember } from "../../membership/member-notices.js";
import { applyMembershipPurchase } from "../../membership/repurchase.service.js";
import { authoriseMandate, providerSupportsMandates } from "../../membership/mandate.service.js";
import { assertEffectDefinition } from "../../workflow/effect-registry.js";
import { localizedOrderStateName } from "./state-label.js";
import { takeOrderOutOfCart } from "../../../repositories/cart/cart.repository.js";
import { heldByWhom, heldByWhomNow, wasSettled } from "../money-by-hand.js";
import { storeCreditLeft } from "../store-credit-refund.js";
import type { OrderEffectContext, OrderEffectDefinition } from "./types.js";

/**
 * Every effect this file defines, in the order it defines them: what commerce
 * contributes (M72 T72.3). Each is also registered as it is defined, which is
 * what answers where nothing was composed.
 */
const defined: OrderEffectDefinition[] = [];
function define(definition: OrderEffectDefinition): OrderEffectDefinition {
  defined.push(assertEffectDefinition("order", definition));
  return definition;
}

/**
 * The built-in order effects (M29 T29.13) — everything the hand-written order
 * services used to do, each given a name the workflow can point at.
 *
 * Nothing new happens here. `effect.mark_pieces_sold` is the loop the Stripe
 * webhook ran; `pre.refund_payment` is the Stripe call the cancel service made
 * first, on purpose, so a refund failure never leaves a piece back in stock
 * while the customer is still charged. Naming them is the whole change: the
 * ORDER they run in, and which transition runs them, became data.
 */

/**
 * The pieces on the order that hold STOCK — real catalog entries whose kind
 * reserves (M29 T29.15 AC7). A file is sold any number of times and must never
 * be taken off the shelf, so a digital line is invisible to every one of the
 * reservation effects below: it is not marked sold, not released, not restocked.
 */
function pieces(ctx: OrderEffectContext): Piece[] {
  // Each line's own unit (M79 T79.5): selling size M of an order must not sell
  // size L, and an order placed before its product had variants still names
  // the unit it was placed on.
  return ctx.order.lines
    .filter((line) => requireLineKind(line.kind).holdsStock)
    .flatMap((line) =>
      line.productEntryId === null
        ? []
        : [
            {
              productEntryId: line.productEntryId,
              productUnitId: line.productUnitId,
              // A counted unit is sold and given back by the line's quantity
              // (#8: F-092); a one-of-one piece is one whatever it says.
              quantity: line.quantity,
            },
          ],
    );
}

/**
 * The units the order's pieces are: the line's own, or its product's implicit
 * one for a line written before lines recorded a unit (M38 T38.1d).
 */
async function soldUnitIds(ctx: OrderEffectContext): Promise<string[]> {
  const ids = new Set<string>();
  for (const line of ctx.order.lines) {
    if (!requireLineKind(line.kind).holdsStock) continue;
    if (line.productUnitId) ids.add(line.productUnitId);
    else if (line.productEntryId) {
      ids.add((await ensureImplicitUnit(line.productEntryId, ctx.tx)).id);
    }
  }
  return [...ids];
}

// --- guards (read-only; may refuse) ----------------------------------------

define({
  key: "guard.payment_settled",
  kind: "guard",
  description: "The order's payment has settled and can still be reversed.",
  run: async (ctx) => {
    if (ctx.order.paymentStatus === "REFUNDED") {
      return { ok: false, reasonKey: "order.already_refunded" };
    }
    if (!wasSettled(ctx.order)) {
      return { ok: false, reasonKey: "order.only_paid_refundable" };
    }
    // Money only a person can return is returned, and recorded, before the order
    // says it was refunded (#9: F-101), what a gateway took and cannot give back
    // included (#79).
    const { byPersonMinor, hand, charges } = await heldByWhom(ctx.order);
    if (byPersonMinor > 0) {
      return {
        ok: false,
        reasonKey: "order.refund_return_by_hand_first",
        reasonParams: { amount: await amountForReader(byPersonMinor, ctx.order.currency) },
      };
    }
    if (hand.refundedMinor === 0 && !ctx.order.paymentIntentId && charges.length === 0) {
      return { ok: false, reasonKey: "order.only_paid_refundable" };
    }
    return { ok: true };
  },
});

define({
  key: "guard.not_dispatched",
  kind: "guard",
  description: "Nothing has left us yet — read from the current state's `fulfilled` flag.",
  run: (ctx) =>
    Promise.resolve(
      ctx.fromState.fulfilled ? { ok: false, reasonKey: "order.already_dispatched" } : { ok: true },
    ),
});

define({
  key: "guard.customer_confirmed",
  kind: "guard",
  description:
    "The caller asked for this explicitly — a one-click cancel is refused, and an operator says why.",
  run: (ctx) => {
    if (ctx.input.confirm !== true) {
      return Promise.resolve({ ok: false, reasonKey: "order.cancel_must_confirm" });
    }
    // An operator cancels somebody else's order, so the reason is written down
    // (F-199). The customer owes none, and the sweep names itself.
    if (ctx.actor.kind === "admin" && !ctx.input.reason?.trim()) {
      return Promise.resolve({ ok: false, reasonKey: "order.cancel_reason_required" });
    }
    return Promise.resolve({ ok: true });
  },
});

define({
  key: "guard.payment_unsettled",
  kind: "guard",
  description:
    "No money has settled, none has part-arrived, and no receipt is waiting — what an " +
    "auto-cancel of an unpaid order needs.",
  // The edge it guards refunds nothing (#9: F-104). It refused PAID only, so an
  // order with a deposit taken at the desk, or with a transfer whose receipt
  // is waiting for an operator, was cancelled by the sweep: the deposit kept,
  // the transfer left with nothing to pay. Both go the way that refunds or
  // decides the receipt first.
  run: async (ctx) => {
    if (ctx.order.paymentStatus === "PAID") return { ok: false, reasonKey: "order.already_paid" };
    if (ctx.order.paymentStatus === "PARTIALLY_PAID") {
      return { ok: false, reasonKey: "order.cancel_deposit_held" };
    }
    if (await hasClaimedPaymentFor("order", ctx.order.id)) {
      return { ok: false, reasonKey: "order.cancel_receipt_waiting" };
    }
    return { ok: true };
  },
});

// --- pre-transaction (the outside world) -----------------------------------

define({
  key: "pre.refund_payment",
  kind: "pre",
  description: "Refunds the settled payment at its gateway, before anything is written.",
  // ⚠️ THIS HANDLER MUST NOT DECIDE THE AMOUNT (#573).
  //
  // It used to: it read `ctx.order`, which `transitionOrder` fetched BEFORE the
  // transaction, allocated against that stale snapshot, called the gateway, and
  // wrote `refundedCents` as an absolute assignment. Two refunds issued at the
  // same moment both saw a balance neither was holding and both paid out.
  //
  // `refundOrderPayment` owns the decision now: it takes the order's row lock,
  // re-reads under it, claims the amount, commits, and only then calls the
  // gateway. Nothing about the amount is knowable here, so nothing about it is
  // computed here — and `ctx.patch.refundedCents` is deliberately NOT set,
  // because the claim has already committed it and setting it again from the
  // stale read would put the lost write straight back.
  //
  // An open attempt at its balance is withdrawn first (#79): paid afterwards, it
  // would be money for an order that is over.
  run: async (ctx) => {
    if (wasSettled(ctx.order)) await withdrawOpenAttempts(ctx.order.id);
    await refundOrderPayment(ctx.order.id, ctx.input.refundAmountMinor);
  },
});

// --- in-transaction effects -------------------------------------------------

define({
  key: "effect.mark_paid",
  kind: "effect",
  description: "Records the settlement on the order (payment status + paid-at).",
  run: (ctx) => {
    ctx.patch.paymentStatus = "PAID";
    ctx.patch.paidAt = new Date();
    return Promise.resolve();
  },
});

/**
 * A balance paid between this move's refund and its own write (#79) is on the
 * order and was not given back. The move is refused, and asked again it returns
 * that too; written over, the order would say refunded and hold the money.
 */
async function assertNothingArrivedSince(ctx: OrderEffectContext): Promise<void> {
  const now = await ctx.tx?.order.findUnique({
    where: { id: ctx.order.id },
    select: { paidCents: true },
  });
  if (now && now.paidCents > ctx.order.paidCents) {
    throw new ConflictError({ messageKey: "common.changed_since_read" });
  }
}

define({
  key: "effect.mark_refunded",
  kind: "effect",
  description: "Records that the money went back.",
  run: async (ctx) => {
    await assertNothingArrivedSince(ctx);
    // A shop's own move may leave `guard.payment_settled` out. The gateway used to
    // refuse such a refund itself; it is not asked any more.
    const { atMuteGatewaysMinor } = await heldByWhomNow(ctx.order.id, ctx.tx);
    if (atMuteGatewaysMinor > 0) {
      throw new ConflictError({
        messageKey: "order.refund_return_by_hand_first",
        params: { amount: await amountForReader(atMuteGatewaysMinor, ctx.order.currency) },
      });
    }
    ctx.patch.paymentStatus = "REFUNDED";
  },
});

define({
  key: "effect.mark_refunded_if_paid",
  kind: "effect",
  description:
    "Records the reversal only when there was a settled payment to reverse and its money is back.",
  run: async (ctx) => {
    if (!wasSettled(ctx.order)) return;
    await assertNothingArrivedSince(ctx);
    // The gateway's part went back before this. Money only a person can return has
    // not (F-101, #79): the order stays paid, and says what is owed to the
    // customer, until an operator records the return.
    const { byPersonMinor: heldMinor } = await heldByWhomNow(ctx.order.id, ctx.tx);
    if (heldMinor === 0) {
      ctx.patch.paymentStatus = "REFUNDED";
      return;
    }
    await appendOrderEvent(
      ctx.order.id,
      {
        type: "refund_due",
        messageKey: "order.event.refund_due",
        metadata: { amountMinor: heldMinor },
      },
      ctx.tx,
    );
  },
});

define({
  key: "effect.mark_pieces_sold",
  kind: "effect",
  description:
    "Commits every piece on the order: in_stock|reserved → sold, and takes the buyer off " +
    "each one's back-in-stock waitlist.",
  run: async (ctx) => {
    // This order's own pieces only (F-090). A piece it no longer holds and that
    // is not on the shelf belongs to somebody else now, and is left with them.
    // The order still moves: this is the edge money arrives on, and refusing
    // it would leave a captured payment with no paid order behind it. What it
    // could not take is written on the order for an operator to settle.
    const missing: Piece[] = [];
    for (const piece of pieces(ctx)) {
      if (!(await sellPieceToOrder(ctx.order.id, piece, ctx.tx))) missing.push(piece);
    }
    if (missing.length > 0) {
      logger.error(
        { orderId: ctx.order.id, missing },
        "an order settled without the pieces it no longer held",
      );
      await appendOrderEvent(
        ctx.order.id,
        {
          type: "stock_unavailable_at_sale",
          messageKey: "order.event.pieces_unavailable_at_sale",
          metadata: { pieces: missing } as unknown as Prisma.InputJsonValue,
        },
        ctx.tx,
      );
    }
    // The basket it was placed from no longer offers to buy it again (F-130).
    if (ctx.order.cartId && ctx.tx) {
      await takeOrderOutOfCart(ctx.order.cartId, ctx.order, ctx.tx);
    }
    // The purchase a waitlist is waiting for (M38 T38.6a AC8, #1278), in the
    // sale's own transaction: bought and still waiting are never both true.
    const buyer = { email: ctx.order.email, userId: ctx.order.userId };
    for (const unitId of await soldUnitIds(ctx)) {
      await markWaitlistPurchased(unitId, buyer, ctx.tx);
    }
  },
});

define({
  key: "post.grant_downloads",
  kind: "post",
  description:
    "Issues a download grant for every digital line on the order, and runs each line kind's own fulfilment (idempotent).",
  // POST, not `effect`: minting a grant emails a guest the token (F-133), and an email cannot be
  // rolled back. Running it after the commit means the worst case is a grant
  // for an order that definitely reached a paid state — never the reverse.
  // Idempotency is the DB's, so a retried webhook re-runs this harmlessly.
  //
  // A module's kind of line is delivered here too (M76 T76.5), for the same
  // reason and on the same terms: after the commit, and idempotent.
  run: async (ctx) => {
    if (ctx.order.lines.some((line) => requireLineKind(line.kind).deliversDownloads)) {
      await grantDownloadsForOrder(ctx.order.id);
    }
    await fulfilLines(ctx.order);
  },
});

define({
  key: "effect.revoke_downloads",
  kind: "effect",
  description:
    "Kills the order's outstanding download grants after a refund or cancellation, and has each line kind take back what it delivered.",
  // In-transaction, unlike its counterpart: revoking is a local write with no
  // outside world in it, and if the state change rolls back the buyer must
  // keep the file they are still paying for. A module's kind revokes in the
  // same transaction (M76 T76.5), so its refusal keeps the order where it is.
  run: async (ctx) => {
    await revokeDownloadsForOrder(ctx.order.id, `state:${ctx.toState.key}`, ctx.tx);
    if (ctx.tx) await revokeLines(ctx.order, ctx.tx);
  },
});

define({
  key: "effect.release_reservations",
  kind: "effect",
  description: "Returns held (unsold) pieces to stock: reserved → in_stock.",
  // The order's own holds, by the order (F-090): a release by piece freed
  // whichever hold the piece carried, another buyer's included.
  run: async (ctx) => {
    await releaseOrderReservations(ctx.order.id, ctx.tx);
  },
});

define({
  key: "effect.restock_pieces",
  kind: "effect",
  description: "Returns SOLD pieces to stock after a reversal: sold → in_stock.",
  run: async (ctx) => {
    for (const piece of pieces(ctx)) await returnOrderPiece(ctx.order.id, piece, ctx.tx);
  },
});

define({
  key: "effect.return_stock",
  kind: "effect",
  description: "Returns the pieces however they are held — sold if paid, reserved if not.",
  // Decided by what THIS order holds or sold of each piece (F-090), not by its
  // payment status: a sale is restocked, a hold is released.
  run: async (ctx) => {
    for (const piece of pieces(ctx)) await returnOrderPiece(ctx.order.id, piece, ctx.tx);
  },
});

define({
  key: "effect.release_slot_booking",
  kind: "effect",
  description: "Frees the order's delivery-slot seat so the slot becomes bookable again.",
  // In-transaction with the state change (T29.22 AC5): if the cancellation rolls
  // back, the seat must stay held; if it commits, the seat is free at the same
  // instant. Idempotent — a second cancel finds nothing BOOKED.
  run: async (ctx) => {
    await releaseBookingForOrder(ctx.order.id, ctx.tx);
  },
});

define({
  key: "effect.count_coupon_usage",
  kind: "effect",
  // ⚠️ `timesUsed` is a DISPLAY counter and has been since M50 T50.6. Nothing
  // gates on it. The redemption limits are counted from `coupon_redemptions` by
  // the two effects below — this description said "against its redemption
  // limits" while that was true, and it is kept accurate here rather than left
  // to mislead the next reader of the workflow admin, which renders it.
  description: "Bumps the coupon's displayed usage counter.",
  run: async (ctx) => {
    // Every code the order claimed, not the first (F-113): the order's column
    // names one, and a release gives back whichever the operator asks for.
    const claimed = (await listLiveRedemptionsForOrder(ctx.order.id, ctx.tx)).map(
      (redemption) => redemption.coupon.code,
    );
    const codes = new Set([...claimed, ...(ctx.order.couponCode ? [ctx.order.couponCode] : [])]);
    for (const code of codes) {
      await incrementCouponUsageByCode(code, ctx.order.organizationId, ctx.tx);
    }
  },
});

define({
  key: "effect.confirm_coupon_redemptions",
  kind: "effect",
  description: "The order's coupon claims become spent — money arrived (#829).",
  // HELD → CONFIRMED. Both already count against a cap, so this changes no
  // arithmetic; what it changes is what a RELEASE has to mean and what the
  // expiry sweep may take back. A confirmed claim is only returned by an
  // explicit cancellation, never by a clock.
  //
  // In-transaction, so a settlement that rolls back leaves the claim held —
  // which is the safe direction: the use is still spoken for by an order that
  // still exists.
  run: async (ctx) => {
    await confirmRedemptionsForOrder(ctx.order.id, ctx.tx);
  },
});

define({
  key: "effect.release_coupon_redemptions",
  kind: "effect",
  description: "The order's coupon claims go back — it is not happening (#829).",
  // 🔴 THIS IS WHAT MAKES A HELD CLAIM SAFE.
  //
  // Before the ledger, an unpaid order consumed nothing: the counts read PAID.
  // A HELD claim spends a use the moment the order is created, so without a
  // release on every path out of an order a single-use campaign dies on the
  // first abandoned tab. The `expire_unpaid` transition exists for exactly the
  // path that has no person on the other end of it.
  //
  // Idempotent: a second cancel finds nothing live.
  run: async (ctx) => {
    await releaseRedemptionsForOrder(ctx.order.id, ctx.tx);
  },
});

define({
  key: "effect.record_cancellation",
  kind: "effect",
  description: "Stamps when the order was cancelled and why.",
  run: (ctx) => {
    ctx.patch.cancelledAt = new Date();
    ctx.patch.cancelReason = ctx.input.reason?.trim() || null;
    return Promise.resolve();
  },
});

// --- wallet / store credit (M29 T29.17c) ------------------------------------
//
// All four run INSIDE the state-change transaction, using `ctx.tx`, so a wallet
// move commits or rolls back atomically with the order moving — there is never a
// window where the wallet was charged but the order did not settle, or credited
// but the order did not actually reverse. Every one is idempotent by a per-order
// key, so a replayed webhook or a retried transition moves the money exactly
// once: no pay-once-charge-twice, and no money created out of a repeat.

define({
  key: "effect.settle_wallet_hold",
  kind: "effect",
  description:
    "Turns the order's wallet hold into a real debit when payment settles (idempotent, once).",
  run: async (ctx) => {
    if (!ctx.tx || !ctx.order.walletHoldId) return;
    // The hold was placed for the basket; what it pays is this order.
    await walletApi.captureInTx(ctx.tx, ctx.order.walletHoldId, {
      kind: "order_payment",
      reference: { type: "order", id: ctx.order.id },
    });
  },
});

define({
  key: "effect.release_wallet_hold",
  kind: "effect",
  description:
    "Frees the order's still-active wallet hold on a cancellation before payment (idempotent).",
  run: async (ctx) => {
    if (!ctx.tx || !ctx.order.walletHoldId) return;
    await walletApi.releaseInTx(ctx.tx, ctx.order.walletHoldId);
  },
});

define({
  key: "effect.refund_to_wallet",
  kind: "effect",
  description:
    "Credits the wallet-paid portion of a reversed order back as store credit, when the shop allows it.",
  run: async (ctx) => {
    if (!ctx.tx || !ctx.order.userId || ctx.order.walletAppliedCents <= 0) return;
    const sale = (await resolveSaleRules(PRODUCT_TYPE_KEY)).values;
    // The Stripe path is untouched when the shop does not route refunds to the
    // wallet — this simply does nothing, and the card refund stands alone (AC6).
    if (sale.wallet_refundable === false) return;
    // What a claim gave back already is not given back again (#59). The move
    // holds the order's row, which a claim's credit waits for as well.
    const amountMinor = await storeCreditLeft(ctx.tx, ctx.order);
    if (amountMinor <= 0) return;
    await walletApi.creditInTx(ctx.tx, {
      owner: { userId: ctx.order.userId, walletId: ctx.order.walletId },
      currencyCode: ctx.order.currency,
      amountMinor,
      kind: "order_refund",
      reference: { type: "order", id: ctx.order.id },
      // One credit per order however many times a reversal transition is run.
      idempotencyKey: `wallet-refund:order:${ctx.order.id}`,
    });
  },
});

define({
  key: "effect.credit_cashback",
  kind: "effect",
  description:
    "Credits cashback once per order, on the net (non-wallet) paid amount, at the configured state.",
  run: async (ctx) => {
    if (!ctx.tx || !ctx.order.userId) return;
    const sale = (await resolveSaleRules(PRODUCT_TYPE_KEY)).values;
    if (sale.wallet_cashback_enabled !== true) return;
    // Fires only at the shop's configured state (Quark's PROFIT_STEP), so the
    // effect can be seeded on the default `deliver` transition yet stay correct
    // if an owner points it elsewhere — anywhere else it is a no-op.
    const stateKey =
      typeof sale.wallet_cashback_state === "string" ? sale.wallet_cashback_state : "delivered";
    if (ctx.toState.key !== stateKey) return;
    const percent =
      typeof sale.wallet_cashback_percent === "number" ? sale.wallet_cashback_percent : 0;
    if (percent <= 0) return;

    // Net paid = money that actually came IN (card/cash), never the wallet-paid
    // portion. Paying cashback on spent store credit would mint money on every
    // spend — the exact loop the owner ruled out. Refunds already reduce it too.
    // Except the part that was held past the total, which was no sale (#79).
    const past = await ctx.tx.orderRefundAttempt.aggregate({
      where: { orderId: ctx.order.id, outcome: { not: "FAILED" } },
      _sum: { pastTotalMinor: true },
    });
    const refundedMinor = ctx.order.refundedCents - (past._sum.pastTotalMinor ?? 0);
    const netPaid = Math.max(
      0,
      ctx.order.totalCents - ctx.order.walletAppliedCents - refundedMinor,
    );
    const amountMinor = Math.floor((netPaid * percent) / 100);
    if (amountMinor <= 0) return;

    await walletApi.creditInTx(ctx.tx, {
      owner: { userId: ctx.order.userId, walletId: ctx.order.walletId },
      currencyCode: ctx.order.currency,
      amountMinor,
      kind: "cashback",
      reference: { type: "order", id: ctx.order.id },
      // One cashback credit per order, ever — a retried deliver cannot double it.
      idempotencyKey: `cashback:order:${ctx.order.id}`,
    });
  },
});

define({
  key: "effect.create_shipment",
  kind: "effect",
  description:
    "Creates a shipment for the order's physical lines through its carrier (arg = carrier key, default `manual`).",
  // In-transaction so the shipment and the state change commit together. Idempotent
  // by `dedupeKey = order:transition` (T29.23 AC4): the same transition run twice
  // creates exactly one shipment. Runs the `manual` provider by default, so an
  // order can be dispatched with no carrier configured (AC1).
  run: async (ctx, arg) => {
    const lineIds = ctx.order.lines
      .filter((line) => requireLineKind(line.kind).requiresShipping)
      .map((line) => line.id);
    if (lineIds.length === 0) return; // nothing physical to send (all files/services)

    const shipTo = (ctx.order.shipTo ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v : null);
    const shipment = await createShipmentForOrder({
      orderId: ctx.order.id,
      carrierKey: arg || ctx.order.shippingCourier || "manual",
      trackingCode: ctx.input.trackingCode ?? null,
      lineIds,
      to: {
        name: [str(shipTo.firstName), str(shipTo.lastName)].filter(Boolean).join(" ") || null,
        address1: str(shipTo.address1),
        city: str(shipTo.city),
        postcode: str(shipTo.zip),
        countryCode: str(shipTo.countryCode),
      },
      dedupeKey: `${ctx.order.id}:${ctx.transition.key}`,
      tx: ctx.tx,
    });
    // Mirror the latest shipment's tracking onto the order for back-compat.
    if (shipment.trackingCode) ctx.patch.trackingCode = shipment.trackingCode;
  },
});

define({
  key: "post.fetch_tracking",
  kind: "post",
  description: "Pulls fresh tracking events for the order's shipments from their carriers.",
  // POST: a carrier API is the outside world and must never roll a committed
  // move back (T29.23 AC6). Per-shipment failures are logged and swallowed.
  run: async (ctx) => {
    await fetchTrackingForOrder(ctx.order.id);
  },
});

/** The order as it stands under the lock its move holds: an edit may have changed its total since the caller read it. */
function orderAsClaimed(tx: Prisma.TransactionClient, id: string) {
  return tx.order.findUniqueOrThrow({ where: { id }, include: orderInclude });
}

define({
  key: "effect.issue_invoice",
  kind: "effect",
  description: "Issues the order's stored invoice and allocates its number, once.",
  // IN-TRANSACTION, and that is the whole task (M40 T40.2b). What this replaces
  // was `post.issue_invoice`, which minted a number LAZILY the first time
  // somebody asked for an invoice — so an order's invoice date was the date a
  // customer happened to click, which is not a fiscal fact. Here the document
  // and the state change commit together: a failure in either leaves neither,
  // and the number the allocation took is returned rather than burned.
  //
  // WHICH transition issues is DATA. An owner whose accountant says the invoice
  // belongs at dispatch rather than at payment moves the key and nothing else.
  run: async (ctx) => {
    if (!ctx.tx) return;
    // The order as it will be AFTER this transition: `effect.mark_paid` writes
    // `paidAt` into the patch rather than to the row, so the row alone would date
    // the supply from before the payment.
    const now = await orderAsClaimed(ctx.tx, ctx.order.id);
    const settledNow = ctx.patch.paidAt instanceof Date ? ctx.patch.paidAt : null;
    const paidAt = settledNow ?? now.paidAt ?? new Date();
    const order = { ...now, paidAt };

    // An order whose frozen snapshot cannot support a faithful document is
    // REPORTED by the backfill, never approximated — and it must not block the
    // payment settling. Money arriving is the fact; the document is downstream
    // of it, and refusing the settlement because a pre-M29 order lacks its line
    // splits would leave a paid customer with an unpaid order.
    const insufficiency = documentInsufficiency(order);
    if (insufficiency) {
      logger.warn(
        { orderId: order.id, missing: insufficiency.missing },
        "order settled without an invoice: its frozen snapshot cannot support one",
      );
      ctx.afterCommit.push(await sayNotInvoiced(order, insufficiency.missing, ctx.tx));
      return;
    }
    // Issued by the payment, it carries the payment's own instant. Issued by a
    // later move, it is dated and numbered when it is issued, and says the payment
    // apart as `effectiveAt`: an invoice states its date of issue, and the date of
    // the supply or of the payment on account where that differs
    // (Directive 2006/112/EC, Article 226).
    await issueInvoiceForOrder(ctx.tx, order, { at: settledNow ?? new Date() });
  },
});

define({
  key: "effect.activate_subscription",
  kind: "effect",
  description: "Activates the membership each plan line on this order bought, exactly once.",
  // IN-TRANSACTION, and that is the security property (M48 T48.1c AC2). An
  // activation that committed separately from the order becoming paid would
  // leave a membership standing when the settlement rolled back — access
  // granted for a payment that did not happen. It commits with `mark_paid` or
  // not at all.
  //
  // Idempotent by looking for the subscription this ORDER already created for
  // this PLAN, rather than by a flag somebody has to remember to write. A
  // redelivered payment webhook is the ordinary case here, not the exotic one.
  //
  // Note what is NOT here: no price, no currency, no coupon, no tax. Those all
  // happened upstream in the ordinary pipeline, because a membership line is an
  // ordinary SERVICE line. This effect only grants what was already paid for.
  run: async (ctx) => {
    if (!ctx.tx) return;
    // The plans a product prices (T48.1c), and those a line's kind confers
    // through its `grants`, in this order's organisation (M76 T76.5 AC5).
    const plans = [
      ...new Map(
        [
          ...(await plansOnOrder(ctx.tx, ctx.order.lines)),
          ...(await plansGrantedByKinds(ctx.tx, ctx.order)),
        ].map((plan) => [plan.id, plan]),
      ).values(),
    ];
    if (plans.length === 0) return;

    // A membership needs somebody to be entitled, and a guest order has no
    // account behind it. Checkout refuses this case up front (T48.1c); if one
    // reaches here anyway it is logged rather than crashing the settlement —
    // money has arrived, and refusing to record that is worse than a membership
    // an operator has to grant by hand.
    if (!ctx.order.userId) {
      logger.error(
        { orderId: ctx.order.id, plans: plans.length },
        "membership purchased on a guest order: no account to entitle, so no subscription was created",
      );
      return;
    }

    for (const plan of plans) {
      const existing = await subscriptionForOrderPlan(ctx.tx, ctx.order.id, plan.id);
      if (existing) continue;
      const outcome = await applyMembershipPurchase(ctx.tx, {
        userId: ctx.order.userId,
        planId: plan.id,
        order: ctx.order,
        at: new Date(),
      });
      // What the member may open changes with the commit, not before it: a read
      // in between would cache the old answer (F-153).
      if (outcome.kind === "activated" || outcome.kind === "extended") {
        const userId = ctx.order.userId;
        ctx.afterCommit.push(() => bustEntitlements(userId));
      }
      if (outcome.kind === "activated") {
        // The operators hear it once the settlement has committed (F-234).
        const subscriptionId = outcome.subscriptionId;
        ctx.afterCommit.push(() => notifyNewMember(subscriptionId));
        continue;
      }
      if (outcome.kind !== "not_activated") continue;
      // The payment is never refused for this (F-153): the doors refuse the
      // purchase before money, so this is the race that got past them. The
      // order says so, and the people who can put it right are told.
      await appendOrderEvent(
        ctx.order.id,
        {
          type: "membership_not_activated",
          messageKey: "order.event.membership_not_activated",
          metadata: { planId: plan.id, heldPlanId: outcome.heldPlanId },
        },
        ctx.tx,
      );
      const order = ctx.order;
      ctx.afterCommit.push(() =>
        notify(
          "membership.not_activated.ops",
          { orderNumber: order.orderNumber, customerEmail: contactLabel(order) },
          { dedupeKey: `membership.not_activated.ops-${order.id}-${plan.id}` },
        ),
      );
    }
  },
});

define({
  key: "post.authorise_mandate",
  kind: "post",
  description:
    "Stores the card a membership purchase authorised, and attaches it to what it bought.",
  // 🔴 POST, and every word of that placement is deliberate (#891).
  //
  // Authorising a mandate is a GATEWAY call. `effect.activate_subscription`
  // above runs in the settlement transaction — it must, or a membership could
  // stand for a payment that rolled back — and a network round trip inside that
  // transaction holds a row lock open across the internet. It is also
  // unrollbackable: a mandate stored at Stripe stays stored whatever this
  // transaction decides.
  //
  // So the worst case here is a subscription with `mandateId: null` on an order
  // that definitely reached a paid state — which is AC 4's "no half-linked
  // subscription", and is an ordinary, complete state: a membership nobody has
  // stored a card for. The customer's card is on file or it is not; there is no
  // third thing for a failure to leave behind.
  //
  // The guard against storing a card nobody agreed to is not here. It is on the
  // AUTHORISATION: Stripe answers `null` for an intent created without
  // `setup_future_usage`, so this effect asks every membership settlement and
  // stores something only for the ones the customer opted into at the start of
  // the payment. The alternative — a flag on the order, checked here — would be
  // our record of a consent the gateway is the actual record of, and the two
  // could disagree.
  run: async (ctx) => {
    const order = ctx.order;
    if (!order.userId || !order.paymentProviderKey || !order.paymentIntentId) return;
    if (!providerSupportsMandates(order.paymentProviderKey)) return;

    const subscriptions = await prisma.subscription.findMany({
      where: { orderId: order.id, mandateId: null },
      select: { id: true },
    });
    // Nothing this order bought renews, so there is nothing to attach a card
    // to. Asked before the gateway rather than after: a round trip whose answer
    // has no use is one nobody should pay for.
    if (subscriptions.length === 0) return;

    const authorised = await authoriseMandate({
      userId: order.userId,
      providerKey: order.paymentProviderKey,
      providerRef: order.paymentIntentId,
      reference: order.id,
      currencyCode: order.currency,
      metadata: { orderId: order.id },
    });
    // The ordinary case: the customer bought a membership and did not ask us to
    // keep the card. Nothing to record, and nothing has gone wrong.
    if (!authorised) return;

    // `mandateId` only. `autoRenew` stays OFF, which is the whole point of
    // keeping the two consents apart: agreeing that we may store a card is not
    // agreeing that we may charge it every month. `POST /me/memberships/{id}/
    // auto-renew` is where the second one is given, and since #890 it requires
    // exactly the ACTIVE mandate this just created.
    await prisma.subscription.updateMany({
      where: { id: { in: subscriptions.map((row) => row.id) } },
      data: { mandateId: authorised.mandate.id },
    });
  },
});

define({
  key: "effect.cancel_subscription",
  kind: "effect",
  description: "Ends the memberships this order bought, after a refund or a cancellation.",
  // CANCELLED rather than deleted, for the reason `effect.revoke_downloads`
  // is in-transaction rather than post: the subscription is the evidence behind
  // the invoice, and M40 answers a refund with a CREDIT NOTE against that
  // invoice rather than by unmaking it. A membership that vanished would leave
  // the credit note citing something that is no longer there.
  run: async (ctx) => {
    if (!ctx.tx) return;
    await endSubscriptionsForOrder(ctx.tx, ctx.order.id);
  },
});

define({
  key: "effect.snapshot_tracking",
  kind: "effect",
  description: "Carries the tracking code and delivery estimate onto the order.",
  run: (ctx) => {
    if (ctx.input.trackingCode !== undefined) ctx.patch.trackingCode = ctx.input.trackingCode;
    if (ctx.input.estimatedDeliveryAt !== undefined) {
      ctx.patch.estimatedDeliveryAt =
        ctx.input.estimatedDeliveryAt === null ? null : new Date(ctx.input.estimatedDeliveryAt);
    }
    return Promise.resolve();
  },
});

// --- post-commit (never rolls the state change back) ------------------------

define({
  key: "post.notify",
  kind: "post",
  description:
    "Sends the notification event named after the colon, e.g. `post.notify:order.shipped`.",
  run: async (ctx, arg) => {
    if (!arg) {
      logger.warn({ transition: ctx.transition.key }, "post.notify used without an event key");
      return;
    }
    // A bulk advance suppresses the per-order customer email (D1): a batch must
    // not send N of them. The ops audience is unaffected.
    if (ctx.input.notifyUser === false) return;
    // …and so does an order an operator marked silent (M39 T39.1h). Enforced
    // HERE rather than at each caller, because the promise made to the operator
    // was "this customer hears nothing about this order" — a promise that has
    // to hold for a transition somebody adds next year, not just for the ones
    // that exist today.
    if (ctx.order.notificationsSuppressed) return;

    const eta = ctx.order.estimatedDeliveryAt
      ? ctx.order.estimatedDeliveryAt.toISOString().slice(0, 10)
      : "";
    // Facts, each written out in the copy's language where the copy is (`render/reader.ts`).
    await notify(
      arg,
      {
        orderNumber: ctx.order.orderNumber,
        courier: ctx.order.shippingCourier ?? "",
        trackingCode: ctx.order.trackingCode ?? "",
        estimatedDelivery: eta,
        formattedTotal: await formatAmountForMessage(ctx.order.totalCents, ctx.order.currency),
        refundNote: ctx.order.paymentStatus === "REFUNDED" ? "refunded" : "",
        // The state just entered — lets a generic `order.state_changed` template
        // (T29.18c) render "your order is now <state>" for an admin-seeded state.
        // Named in the ORDER's language, which is the language this email is
        // rendered in below (#1101); it used to be the base column always.
        stateName: await localizedOrderStateName(ctx.toState, ctx.order.locale),
        stateKey: ctx.toState.key,
      },
      {
        // A guest order is an ANONYMOUS recipient (M41 T41.4a): an address with
        // no account behind it, and a link back to the record it came from. The
        // address is read from the ORDER and never from a request body — an
        // endpoint that mails an address somebody posted is a spam relay, and
        // this is the path where that would be an easy accident.
        // An account is reached by its text and its inbox as well: the email to
        // the address the order holds, the text to the order's phone, or to the
        // account's own where the order was placed with an email alone (#68).
        ...orderRecipients(ctx.order),
        // The language the order was PLACED in (M39 T39.1h). A guest order has
        // no account to read a preference from, so without the snapshot an
        // Italian customer gets an English receipt because nobody wrote down
        // which language the call was in.
        ...(ctx.order.locale ? { locale: ctx.order.locale } : {}),
        // Deduped per order + event, so a retry or a replayed webhook cannot
        // send a second copy.
        dedupeKey: `${arg}-${ctx.order.id}`,
      },
    );
  },
});

define({
  key: "post.notify_ops",
  kind: "post",
  description: "Sends an ops-audience event, e.g. `post.notify_ops:order.paid.ops`.",
  run: async (ctx, arg) => {
    if (!arg) return;
    await notify(
      arg,
      {
        orderNumber: ctx.order.orderNumber,
        formattedTotal: await formatAmountForMessage(ctx.order.totalCents, ctx.order.currency),
      },
      { dedupeKey: `${arg}-${ctx.order.id}` },
    );
  },
});

export const orderEffects: readonly OrderEffectDefinition[] = defined;
