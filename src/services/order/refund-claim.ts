import type { Prisma } from "../../generated/prisma/client.js";
import type { RefundRefSource } from "../../generated/prisma/enums.js";
import { prisma } from "../../database/prisma.js";
import { appendOrderEvent } from "../../repositories/order/order.repository.js";
import { logger } from "../../lib/logger.js";
import { AppError, BadGatewayError, ConflictError } from "../../utils/app-error.js";
import { amountForReader } from "../currency/format-amount.js";
import { allocateRefund, type RefundAllocation } from "../checkout/order-money.js";
import {
  requirePaymentProvider,
  type RefundReference,
} from "../../modules/payments/public/index.js";
import {
  gatewayChargesOf,
  heldPastTotal,
  isRefundableCharge,
  moneyByHand,
  pastTotalOf,
  wasSettled,
} from "./money-by-hand.js";
import {
  currencyFromSnapshot,
  readOrderRulesSnapshot,
  readTaxBreakdown,
} from "./order-rules-snapshot.js";

/**
 * Claiming a card refund before it is paid out (#573).
 *
 * ## The defect this exists to close
 *
 * `pre.refund_payment` used to decide from the order `transitionOrder` had read
 * BEFORE the transaction opened, call the gateway on that stale snapshot, and
 * then write `refundedCents = order.refundedCents + amount` — an absolute
 * assignment computed from the stale value. Two refunds issued at the same
 * moment on a €100 order therefore both read `refundedCents = 0`, both were
 * allowed the whole balance because neither could see the other, and BOTH
 * CALLED THE GATEWAY. €200 left; the order recorded €100. The discrepancy was
 * visible only on the provider's own statement.
 *
 * `allocateRefund` was never wrong. It bounds each refund against the balance
 * it is shown, and it was shown a balance nobody was holding.
 *
 * ## The shape, and why it is this shape
 *
 * **Claim first, call second.** The amount is decided and written under the
 * order's row lock and COMMITTED; only then is the gateway called, outside any
 * transaction. A second caller blocks on the lock, wakes with the first
 * caller's claim already in `refundedCents`, and allocates against what is
 * genuinely left — nothing, for a second full refund, in which case it never
 * calls anything.
 *
 * ⚠️ The gateway is NOT called inside the transaction, and that is deliberate
 * rather than an oversight. A transaction held open across a network
 * round-trip holds the order's row lock for the gateway's latency, and a
 * provider timeout becomes a stuck transaction pinning the order. That trade is
 * worse than the bug. It is the same call `renewal.service.ts` makes for the
 * recurring charge run (M48 T48.4b), for the same reason.
 *
 * **What the ordering costs.** Claim-then-call can leave money claimed that a
 * crash stopped us from sending — visible in `refundedCents` and reconcilable
 * against the gateway. Call-then-claim leaves money sent with nothing recording
 * it, which is not reconcilable at all. The first failure is the one to choose.
 *
 * And it makes the crash window safe by construction: after the commit,
 * `refundedCents` already carries the claim, so a retry allocates from there
 * and cannot pay the same money out twice — whether or not the first call ever
 * reached the gateway.
 *
 * ## The two defences behind it
 *
 * Neither is the fix; both matter.
 *
 *   - `refundedCents: { increment }`, never an absolute assignment. On its own
 *     it fixes nothing — both gateway calls have already happened by then — but
 *     it removes the lost write that made the books disagree with the money.
 *   - An idempotency key derived from the CLAIM rather than minted per attempt,
 *     so the release-and-retry path below sends the gateway the same key twice
 *     and a call that actually arrived is deduped there rather than paid again.
 *
 * ## An order with more than one charge
 *
 * An order that was paid, edited until it owed and paid again has a charge for
 * each payment, and a gateway refunds a charge, never an order: Stripe bounds a
 * refund by the charge it names (https://docs.stripe.com/refunds), and Shopify's
 * refund lists a transaction for each payment it gives back, with its parent
 * (https://shopify.dev/docs/api/admin-graphql/latest/mutations/refundCreate).
 *
 * So one refund is claimed whole, under the one lock, in PARTS: the newest
 * charge first, never more than a charge still holds, each part with its own
 * attempt and its own key. The parts are sent one after another. The first one
 * the gateway refuses, or never answers, stops the rest: those were never sent,
 * so their attempts are closed as such and their claim is given back. What went
 * back before stays counted, the order says so, and asking again claims only
 * what the charges still hold.
 */

/** The order columns a refund is decided from. Read under the lock, never before it. */
const REFUND_CLAIM_SELECT = {
  id: true,
  currency: true,
  totalCents: true,
  vatCents: true,
  walletAppliedCents: true,
  refundedCents: true,
  rulesSnapshot: true,
  taxBreakdown: true,
  paymentStatus: true,
  paidAt: true,
  paidCents: true,
  paymentIntentId: true,
  paymentProviderKey: true,
} satisfies Prisma.OrderSelect;

type RefundableOrder = Prisma.OrderGetPayload<{ select: typeof REFUND_CLAIM_SELECT }>;

/**
 * How long a PENDING attempt is taken to be still at the gateway (#254). The
 * call has no process left to answer it after this: a request is given up on
 * after ten minutes at the most (five to the headers and five for the body,
 * the HTTP client's own limits), so an older PENDING row was left by a process
 * that died. Until then nobody decides it by hand; after it, only a person can.
 */
export const REFUND_IN_FLIGHT_MS = 15 * 60_000;

/** Whether a PENDING attempt may still be answered by the call that wrote it. */
export const isRefundInFlight = (claimedAt: Date, now: number = Date.now()): boolean =>
  now - claimedAt.getTime() < REFUND_IN_FLIGHT_MS;

/** The part of a refund that one charge gives back. */
export interface RefundPart {
  /** The gateway that took the charge, and its own reference for it. */
  providerKey: string;
  providerRef: string;
  amountMinor: number;
  idempotencyKey: string;
  /**
   * The `OrderRefundAttempt` written with this claim (#667). Its id rather than
   * the row, because the only thing the caller does with it is answer it.
   */
  attemptId: string;
}

/** A refund that has been reserved against the order and not yet paid out. */
export interface RefundClaim {
  orderId: string;
  /**
   * How much, and how the tax inside it splits, from the LOCKED figures. With
   * what an earlier call under the same key already gave back.
   */
  allocation: RefundAllocation;
  /** `refundedCents` before the claim. */
  refundedBeforeMinor: number;
  currencyCode: string;
  /** What is to be sent, one for each charge, the newest charge first. */
  parts: RefundPart[];
  /**
   * The refund this caller's key names had already been paid (#9: F-096): this
   * is that refund, presented again, and nothing is to be sent. Only a caller
   * that passes its own key can see it.
   */
  alreadyPaid: boolean;
}

/** What a caller that refunds something of its own names it by (#9: F-096). */
export interface RefundOptions {
  /**
   * The refund's own key, for a caller that may run more than once for the
   * same money: a claim finalised twice, or again after an effect failed. An
   * attempt under it that was paid is answered from, one still at the gateway
   * is refused, and a refused one is tried again under the same key. Of one that
   * was paid in part, only the rest is sent.
   */
  key?: string;
  /**
   * Only what is held past the order's total, once an edit brought it down (#79).
   */
  excessOnly?: boolean;
}

/**
 * How a refund of `amountMinor` splits, from the order's OWN frozen money
 * (T29.14): the tax inside it is allocated proportionally, never recomputed.
 * What was held past the total (#79) is no sale and has no tax in it.
 */
function allocateRefundForOrder(
  order: Pick<RefundableOrder, "currency" | "totalCents" | "vatCents"> & {
    rulesSnapshot: unknown;
    taxBreakdown: unknown;
  },
  amountMinor: number,
  pastTotalMinor: number,
): RefundAllocation {
  const snapshot = readOrderRulesSnapshot(order.rulesSnapshot);
  const ofSale = allocateRefund(
    {
      currency: currencyFromSnapshot(snapshot, order.currency),
      totalMinor: order.totalCents,
      taxMinor: order.vatCents,
      // The caller has bounded the amount already.
      refundedMinor: 0,
      breakdown: readTaxBreakdown(order.taxBreakdown),
    },
    amountMinor - pastTotalMinor,
  );
  return { ...ofSale, amountMinor, netMinor: amountMinor - ofSale.taxMinor };
}

/**
 * The key the gateway dedupes on, derived from the claim's CONTENT rather than
 * from an id minted per attempt.
 *
 * That is what makes the release path below safe: a call that failed for us
 * releases the claim, so a retry re-derives the identical key, and a "failure"
 * that had in fact reached the gateway is answered from its first response
 * instead of paying a second time.
 */
export function refundIdempotencyKey(
  orderId: string,
  refundedBeforeMinor: number,
  amountMinor: number,
): string {
  return `refund:order:${orderId}:${refundedBeforeMinor}:${amountMinor}`;
}

/**
 * The key of one charge's part. The charge the order names keeps the refund's
 * own key, as every refund had while an order had one charge; any other adds its
 * reference, so no two charges are ever asked under one key.
 */
const partKey = (key: string, charge: { own: boolean; providerRef: string }): string =>
  charge.own ? key : `${key}:${charge.providerRef}`;

/** What earlier calls under a caller's own key came to. */
async function earlierUnderKey(tx: Prisma.TransactionClient, orderId: string, key: string) {
  const attempts = await tx.orderRefundAttempt.findMany({
    where: {
      orderId,
      OR: [{ idempotencyKey: key }, { idempotencyKey: { startsWith: `${key}:` } }],
    },
    orderBy: { claimedAt: "desc" },
    select: {
      outcome: true,
      amountMinor: true,
      pastTotalMinor: true,
      refundedBeforeMinor: true,
      currencyCode: true,
      claimedAt: true,
    },
  });
  // The parts of one claim carry one time, so the last claim is told from those
  // before it: what it was refused is what is still to be sent, and an older
  // refusal was made good by a later claim or is part of this one.
  const last = attempts.filter(
    (attempt) => attempt.claimedAt.getTime() === attempts[0]!.claimedAt.getTime(),
  );
  const paid = attempts.filter((attempt) => attempt.outcome === "SUCCEEDED");
  const sum = (rows: typeof attempts, of: "amountMinor" | "pastTotalMinor") =>
    rows.reduce((total, row) => total + row[of], 0);
  return {
    inFlight: attempts.some(
      (attempt) => attempt.outcome === "PENDING" && isRefundInFlight(attempt.claimedAt),
    ),
    unanswered: attempts.some(
      (attempt) => attempt.outcome === "PENDING" || attempt.outcome === "ERROR",
    ),
    paidMinor: sum(paid, "amountMinor"),
    paidPastTotalMinor: sum(paid, "pastTotalMinor"),
    refusedMinor: sum(
      last.filter((attempt) => attempt.outcome === "FAILED"),
      "amountMinor",
    ),
    refundedBeforeMinor: Math.min(...paid.map((attempt) => attempt.refundedBeforeMinor)),
    currencyCode: paid[0]?.currencyCode,
  };
}

/**
 * Reserve a refund against the order, atomically. Returns null when there is
 * nothing to refund — an unsettled payment, or a balance already fully returned.
 *
 * 🔒 THE WHOLE DECISION IS INSIDE THE LOCK. Not just the write: the read that
 * the allocation is computed from is taken after `FOR UPDATE`, because a read
 * taken before it is exactly the stale snapshot that #573 is.
 */
export async function claimOrderRefund(
  orderId: string,
  requestedMinor?: number,
  options: RefundOptions = {},
): Promise<RefundClaim | null> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;

    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: REFUND_CLAIM_SELECT,
    });
    if (!order) return null;
    // Only a settled payment is refundable. An unpaid cancellation reaches here
    // too — the same transition serves both — and simply has nothing to do.
    // 🔒 A refund with a key of its own is looked up FIRST, before anything is
    // allocated (#9: F-096). It used to be keyed by what the order had refunded
    // before it, so a claim finalised a second time — a second operator, a
    // double click, a retry after an effect failed — found its own first refund
    // counted, derived another key, and paid what was left of the card part.
    // Asked before whether the order is still paid: a claim that took the
    // whole card part back is answered by the gateway's refund notice, which
    // marks the order refunded, and a retry must still find its own refund.
    const earlier = options.key ? await earlierUnderKey(tx, orderId, options.key) : null;
    if (earlier?.inFlight) {
      // Still at the gateway, for the first caller: its answer decides. One
      // whose process died there never answers: it is refused below as
      // unanswered, and resolved by a person
      // (`POST /admin/refund-attempts/{id}/resolve` takes a PENDING row).
      throw new ConflictError({ messageKey: "refund_resolution.attempt_in_flight" });
    }
    // What the earlier calls sent, answered again where nothing is left to send.
    const paidBefore: RefundClaim | null =
      earlier && earlier.paidMinor > 0
        ? {
            orderId,
            allocation: allocateRefundForOrder(
              order,
              earlier.paidMinor,
              earlier.paidPastTotalMinor,
            ),
            refundedBeforeMinor: earlier.refundedBeforeMinor,
            currencyCode: earlier.currencyCode ?? order.currency,
            parts: [],
            alreadyPaid: true,
          }
        : null;
    // An ERROR, or a PENDING nobody will answer, is refused below.
    if (paidBefore && !earlier!.unanswered && earlier!.refusedMinor === 0) return paidBefore;

    // Settled once is enough: one that owes again after an edit still holds the card's
    // money, and a cancellation has to give it back (#79).
    if (!wasSettled(order)) return paidBefore;

    // 🔒 Nothing more while a refund was sent and never answered (#9: F-099).
    // Its claim stands (see `refundOrderPayment`), so a second press found
    // nothing left to claim, answered "nothing to refund", and the transition
    // it ran in moved the order to refunded on nobody's knowledge that money
    // had moved. The attempt is resolved first, by a person who found out.
    //
    // A PENDING one holds the order the same way (#254): it is another request
    // still waiting at the gateway, or what a process that died there left. The
    // first caller never meets its own: this is asked before it writes one.
    const open = await tx.orderRefundAttempt.findFirst({
      where: { orderId, outcome: { in: ["PENDING", "ERROR"] } },
      orderBy: { claimedAt: "desc" },
      select: { outcome: true, claimedAt: true },
    });
    if (open) {
      throw new ConflictError({
        messageKey:
          open.outcome === "PENDING" && isRefundInFlight(open.claimedAt)
            ? "refund_resolution.attempt_in_flight"
            : "refund_resolution.attempt_unanswered",
      });
    }

    // What a person took is a person's to return: cash beside a card payment
    // was asked of the card's gateway, and a confirmed transfer was "refunded"
    // by a provider that moves nothing.
    //
    // The bound is what the gateway HOLDS and not what the order costs: an edit
    // that brought the total down left the rest of the charge there, and a full
    // refund gave back only up to the new total (#79). The store credit's part
    // never reached it and goes back through `effect.refund_to_wallet`.
    const hand = await moneyByHand(orderId, tx);
    const all = await gatewayChargesOf(order, hand, tx);
    const heldInAll = all.reduce((total, charge) => total + charge.heldMinor, 0);
    // A gateway with no refund is not asked for one: what it took is a person's
    // to give back and record, as cash is, and the caller says what is due.
    const charges = all.filter(isRefundableCharge);
    const atGateways = charges.reduce((total, charge) => total + charge.heldMinor, 0);
    const held = options.excessOnly
      ? Math.min(atGateways, await heldPastTotal(order, hand.heldMinor + heldInAll, tx))
      : atGateways;
    // Of a keyed refund that was paid in part, what the last call was refused.
    const askedMinor = paidBefore ? earlier!.refusedMinor : requestedMinor;
    const amountMinor = Math.min(askedMinor ?? held, held);
    if (amountMinor <= 0) return paidBefore;
    const pastTotalMinor = await pastTotalOf(
      order,
      {
        amountMinor,
        heldMinor: heldInAll + hand.heldMinor,
        // An amount is asked for by a return, for the goods it took back.
        ofSaleMinor: requestedMinor === undefined ? 0 : amountMinor,
      },
      tx,
    );

    await tx.order.update({
      where: { id: orderId },
      // NEVER an absolute assignment. The value is already correct in the row
      // under this lock; recomputing it from a number read elsewhere is the
      // lost write that let the books disagree with the money.
      data: { refundedCents: { increment: amountMinor } },
    });

    // 🔒 THE ATTEMPTS ARE WRITTEN HERE, INSIDE THE LOCK, BEFORE ANY GATEWAY CALL
    // (#667 AC1). Same transaction as the increment, so the two can never
    // disagree: a committed claim always has its rows, and a rolled-back one
    // never does. Each is answered by `refundOrderPayment` once its gateway
    // replies, and left PENDING when nothing ever replies, which is the case the
    // table exists for.
    //
    // An unanswered attempt never reaches this line (refused above), and one that
    // was paid moved `refundedCents`, so it is found under no key derived here;
    // a caller's own key is answered above. A FAILED one is found: a refusal
    // releases the claim, so a retry re-derives the identical key and is a second
    // ATTEMPT (AC6, and see D50.14). It gets its own row: a FAILED row
    // contributes nothing to the SUCCEEDED sum, so two rows double-count nothing,
    // and collapsing them would erase the failure, which is the single thing
    // this table exists to keep.
    //
    // Safe without a unique index because this runs inside the order's
    // `FOR UPDATE`: claims for one order are serialised, and the key embeds the
    // order id, so two orders can never contend for one key.
    const claimedAt = new Date();
    const parts: RefundPart[] = [];
    let leftMinor = amountMinor;
    let leftPastTotalMinor = pastTotalMinor;
    let beforeMinor = order.refundedCents;
    for (const charge of charges) {
      const partMinor = Math.min(charge.heldMinor, leftMinor);
      if (partMinor <= 0) continue;
      const partPastTotalMinor = Math.min(partMinor, leftPastTotalMinor);
      const idempotencyKey = partKey(
        options.key ?? refundIdempotencyKey(orderId, beforeMinor, partMinor),
        charge,
      );
      const attempt = await tx.orderRefundAttempt.create({
        data: {
          orderId,
          outcome: "PENDING",
          amountMinor: partMinor,
          pastTotalMinor: partPastTotalMinor,
          currencyCode: order.currency,
          refundedBeforeMinor: beforeMinor,
          providerKey: charge.providerKey,
          providerRef: charge.providerRef,
          idempotencyKey,
          claimedAt,
        },
        select: { id: true },
      });
      parts.push({
        providerKey: charge.providerKey,
        providerRef: charge.providerRef,
        amountMinor: partMinor,
        idempotencyKey,
        attemptId: attempt.id,
      });
      leftMinor -= partMinor;
      leftPastTotalMinor -= partPastTotalMinor;
      beforeMinor += partMinor;
    }

    return {
      orderId,
      allocation: allocateRefundForOrder(
        order,
        amountMinor + (paidBefore ? earlier!.paidMinor : 0),
        pastTotalMinor + (paidBefore ? earlier!.paidPastTotalMinor : 0),
      ),
      refundedBeforeMinor: order.refundedCents,
      currencyCode: order.currency,
      parts,
      alreadyPaid: false,
    };
  });
}

/** What a gateway's refund notice did to the order, decided under its lock. */
export interface GatewayRefundNoticeVerdict {
  /** The part the notice added to `refundedCents`; 0 when it was all counted. */
  addedMinor: number;
  /**
   * Every charge is back in full. The caller moves the order to refunded on
   * this, never on `addedMinor`: our own refund of the whole card part was
   * counted when it was claimed, so its notice adds nothing and must still move
   * the order.
   */
  whole: boolean;
}

/** The key of the attempt a gateway's notice writes. Never one a claim derives. */
export function gatewayNoticeKey(orderId: string, refundedTotalMinor: number): string {
  return `refund:gateway-notice:${orderId}:${refundedTotalMinor}`;
}

/**
 * Records a refund the gateway announced in a notice, partial or whole: the one
 * writer of a notice's money (#9: F-103).
 *
 * `gatewayRefundedMinor` is the charge's refunded total so far, as the notice
 * names it, or null when it names none, which means all of the charge that is
 * left. The charge is the one `providerRef` names, else the order's own, and it
 * is what the gateway took (`gatewayChargesOf`): the wallet's part never reached
 * it, and money a person took or gave back by hand is not on it. A gateway
 * totals a charge and knows no order, so a notice is compared with what went
 * back from THAT charge, and the order is refunded once every charge is.
 *
 * 🔴 It used to write only a part. A notice for the whole changed the order's
 * state and left `refundedCents` where it was, so an order refunded in full
 * from the gateway's dashboard said 3000 of 12000 refunded, and the sales and
 * tax reports counted the other 9000 as income. A part had no attempt either,
 * so the reports could not date it.
 *
 * Under the order's row lock, like every other writer of `refundedCents`
 * (#573). The total is RAISED to the gateway's figure, never lowered, and the
 * raise is written as an attempt for exactly the difference, SUCCEEDED, from
 * a `NOTICE`. So:
 *   - a repeated, late or out-of-order notice finds its figure counted and
 *     writes nothing;
 *   - a refund we started was counted when it was claimed, before the gateway
 *     was called, so its notice finds it counted, whether our call has
 *     answered yet (PENDING) or never will (ERROR). An ERROR attempt is left
 *     to the person who resolves it: the notice names a total and no refund,
 *     so it cannot say which attempt went through.
 */
export async function recordGatewayRefundNotice(
  orderId: string,
  gatewayRefundedMinor: number | null,
  providerRef?: string,
): Promise<GatewayRefundNoticeVerdict | null> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: REFUND_CLAIM_SELECT,
    });
    if (!order) return null;

    const byHand = await moneyByHand(orderId, tx);
    const charges = await gatewayChargesOf(order, byHand, tx);
    const charge = charges.find((one) =>
      providerRef === undefined ? one.own : one.providerRef === providerRef,
    );
    if (!charge) return null;
    // The most the gateway can have refunded: its charge, which an edit that
    // brought the total down has not changed (#79).
    const gatewayMostMinor = charge.chargedMinor;
    if (gatewayRefundedMinor !== null && gatewayRefundedMinor > gatewayMostMinor) {
      logger.warn(
        { orderId, gatewayRefundedMinor, gatewayMostMinor },
        "a gateway refund notice names more than its charge holds; counted up to the charge",
      );
    }
    const gatewayMinor = Math.min(gatewayRefundedMinor ?? gatewayMostMinor, gatewayMostMinor);
    const others = charges.filter((one) => one !== charge);
    // Another charge is back when its refund was answered, not when it was
    // claimed: the parts of one refund are sent one by one, and the notice of the
    // first may come before the next is sent, or refused.
    const othersAreBack =
      others.every((one) => one.heldMinor === 0) &&
      (others.length === 0 ||
        (await tx.orderRefundAttempt.count({
          where: {
            orderId,
            outcome: { in: ["PENDING", "ERROR"] },
            providerRef: { in: others.map((one) => one.providerRef) },
          },
        })) === 0);
    const whole = byHand.heldMinor === 0 && gatewayMinor >= gatewayMostMinor && othersAreBack;
    const addedMinor = Math.max(0, gatewayMinor - charge.backMinor);
    if (addedMinor === 0) return { addedMinor, whole };
    const pastTotalMinor = await pastTotalOf(
      order,
      {
        amountMinor: addedMinor,
        heldMinor: byHand.heldMinor + charges.reduce((total, one) => total + one.heldMinor, 0),
      },
      tx,
    );

    await tx.order.update({
      where: { id: orderId },
      // An increment by the attempt's own amount, like a claim's: the two
      // cannot disagree, and the value under this lock is the one raised.
      data: { refundedCents: { increment: addedMinor } },
    });
    const now = new Date();
    await tx.orderRefundAttempt.create({
      data: {
        orderId,
        outcome: "SUCCEEDED",
        amountMinor: addedMinor,
        pastTotalMinor,
        currencyCode: order.currency,
        refundedBeforeMinor: order.refundedCents,
        providerKey: charge.providerKey,
        providerRef: charge.providerRef,
        // Its own prefix, so a claim's lookup by key can never take it for an
        // open claim of its own.
        idempotencyKey: partKey(
          // The gateway counts its own refunds; what went back by hand is on top.
          gatewayNoticeKey(orderId, gatewayMinor + byHand.refundedMinor),
          charge,
        ),
        claimedAt: now,
        answeredAt: now,
        refundRef: null,
        refundRefSource: "NOTICE",
      },
    });
    if (!whole) {
      await appendOrderEvent(
        orderId,
        {
          type: "partially_refunded",
          messageKey: "order.event.partially_refunded",
          metadata: {
            refundedMinor: gatewayMinor + others.reduce((total, one) => total + one.backMinor, 0),
          },
        },
        tx,
      );
    }
    return { addedMinor, whole };
  });
}

/**
 * Give a claim back, inside a transaction the CALLER has already locked the
 * order in.
 *
 * ⚠️ The caller must hold `SELECT … FOR UPDATE` on the order. This function
 * cannot take it, because it does not own the transaction — and a decrement
 * taken outside the lock is the lost write #573 is.
 *
 * Exported for one reason: an operator resolving a stuck attempt as FAILED
 * releases the claim too (M68 T68.2, #678 AC1), and it must be the SAME release
 * rather than a second decrement that agrees with this one today. Two
 * implementations of "give the money back" is how the pair silently diverges —
 * one of them growing a guard the other never hears about.
 */
export async function releaseRefundClaimLocked(
  tx: Prisma.TransactionClient,
  orderId: string,
  amountMinor: number,
): Promise<void> {
  await tx.order.update({
    where: { id: orderId },
    data: { refundedCents: { decrement: amountMinor } },
  });
}

/**
 * Did the gateway ANSWER, or did we never hear back? (#667 AC3/AC4.)
 *
 * The distinction decides two things at once — what the attempt row records,
 * and whether the claim is given back — and it is the difference between "the
 * money certainly did not move" and "we do not know".
 *
 *   - **`AppError`** — ours, thrown before anything left this process. The
 *     commonest is an unregistered provider key. Nothing was sent, so nothing
 *     moved: `FAILED`.
 *   - **A network failure** — `fetch` itself rejecting, which surfaces as a
 *     `TypeError` carrying a `cause` with a system error code. The request may
 *     have arrived and been acted on; we simply never saw the reply: `ERROR`.
 *   - **Anything else** — the transport worked and the gateway said no, which
 *     is how `stripeRequest` reports a non-OK response: `FAILED`.
 *
 * ⚠️ A timeout AFTER the gateway accepted the request is indistinguishable at
 * this layer from a connection that never opened. Both are `ERROR`, which is
 * the honest answer, and it is exactly why the idempotency key is derived from
 * the claim: a retry presents the same key and Stripe answers from its first
 * response instead of paying again.
 */
export function classifyRefundFailure(error: unknown): "FAILED" | "ERROR" {
  if (error instanceof AppError) return "FAILED";
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  if (error instanceof TypeError || typeof cause?.code === "string") return "ERROR";
  return "FAILED";
}

/** What the gateway said, trimmed to something a column can hold. */
function refusalReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 500);
}

/**
 * What the gateway called the refund, as the attempt row records it (#677).
 *
 * The two columns are written together and only together. Leaving
 * `refundRefSource` null while setting `refundRef` — or the reverse — would
 * reintroduce exactly the ambiguity the pair exists to remove, so the mapping
 * lives in one function rather than at each call site.
 */
function referenceColumns(reference: RefundReference): {
  refundRef: string | null;
  refundRefSource: RefundRefSource;
} {
  return reference.kind === "gateway"
    ? { refundRef: reference.ref, refundRefSource: "GATEWAY" }
    : // A gateway that issues none says so, and the row says so too. `NONE`
      // with a null reference is a FACT — distinct from the null/null a call
      // that never answered leaves behind.
      { refundRef: null, refundRefSource: "NONE" };
}

/**
 * Answer the attempt row this claim wrote, and give the claim back where the
 * gateway refused it. Never throws over the real error.
 *
 * 🔒 One transaction under the order's lock, and only while the row is still
 * PENDING (#254). A person may have decided it meanwhile, by which the claim was
 * given back or kept: an answer written over that would lose the decision, and
 * a second release would make the same money refundable twice.
 */
async function answerAttempt(
  claim: Pick<RefundClaim, "orderId">,
  part: RefundPart,
  outcome: "SUCCEEDED" | "FAILED" | "ERROR",
  failureReason?: string,
  reference?: RefundReference,
): Promise<void> {
  const { orderId } = claim;
  const { attemptId } = part;
  try {
    const answered = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
      const { count } = await tx.orderRefundAttempt.updateMany({
        where: { id: attemptId, outcome: "PENDING" },
        // The reference columns are touched ONLY when the gateway answered
        // (#677 AC4). A FAILED or ERROR row leaves both null, which is the
        // "nothing was established" row of the pair's table — an ERROR attempt
        // in particular must not look as though somebody found out what
        // happened to it, because the entire point of #678 is that nobody has.
        data: {
          outcome,
          // Only an ANSWER is stamped (#9: F-100): an ERROR is the gateway's
          // silence, and `answeredAt` beside a later `resolvedAt` is the pair the
          // schema calls impossible.
          ...(outcome === "ERROR" ? {} : { answeredAt: new Date() }),
          failureReason: failureReason ?? null,
          ...(reference ? referenceColumns(reference) : {}),
        },
      });
      if (count === 0) return false;
      // 🔒 A FAILED claim is given back; an ERROR one is NOT (#667 AC3/AC4).
      //
      // Releasing means "this amount is refundable again". That is right when
      // the gateway answered no, and dangerous when we never heard: the money
      // may already be on its way, and giving the claim back would let the next
      // refund allocate it a second time. An unreleased claim is recoverable —
      // an operator reconciles against the provider and releases it by hand —
      // and it is VISIBLE as an ERROR attempt rather than as a number that grew.
      if (outcome === "FAILED") {
        await releaseRefundClaimLocked(tx, orderId, part.amountMinor);
      }
      return true;
    });
    if (!answered) {
      logger.error(
        { attemptId, orderId, outcome },
        "a gateway answered a refund that a person had already decided; compare the two by hand",
      );
    }
  } catch (error) {
    // The ledger must never be the reason a refund path fails. A row left
    // PENDING is exactly what an unanswerable attempt should look like, and it
    // is discoverable by the same query that finds a crashed one.
    logger.error(
      { attemptId, outcome, error: error instanceof Error ? error.message : String(error) },
      "could not answer an order refund attempt; it stays PENDING",
    );
  }
}

/**
 * Claim a refund and pay it out — the smallest unit that carries "the money
 * leaves at most once", and therefore the unit the concurrency tests race.
 *
 * Racing `transitionOrder` instead would prove nothing: two of those serialise
 * on the connection pool long before they reach the decision, so they pass
 * against the broken implementation too.
 *
 * Returns the claim that was paid, or null when there was nothing to refund.
 * Throws what the person who pressed is told ({@link refusalForOperator}), the
 * gateway's own error as its cause, with what it refused released first: a
 * refund that failed at its first charge leaves the order exactly as it found it,
 * one that failed later leaves counted what the charges before it gave back, and
 * in both the caller's transition never happens.
 */
export async function refundOrderPayment(
  orderId: string,
  requestedMinor?: number,
  options: RefundOptions = {},
): Promise<RefundClaim | null> {
  const claim = await claimOrderRefund(orderId, requestedMinor, options);
  if (!claim) return null;
  // Paid by an earlier call under the same key: nothing is sent again.
  if (claim.alreadyPaid) return claim;

  for (const [index, part] of claim.parts.entries()) {
    let reference: RefundReference | undefined;
    try {
      // Refund through the SAME provider that took the charge (M29 T29.24), read
      // under the lock — Stripe today, any registered gateway tomorrow. The
      // lookup is inside the try because an unregistered key throws, and a claim
      // nobody can pay out must still be given back.
      const provider = requirePaymentProvider(part.providerKey);
      reference = await provider.refund({
        providerRef: part.providerRef,
        amountMinor: part.amountMinor,
        currencyCode: claim.currencyCode,
        idempotencyKey: part.idempotencyKey,
      });
    } catch (error) {
      const outcome = classifyRefundFailure(error);
      await answerAttempt(claim, part, outcome, refusalReason(error));
      for (const unsent of claim.parts.slice(index + 1)) {
        await answerAttempt(claim, unsent, "FAILED", NOT_SENT);
      }
      const sent = claim.parts.slice(0, index);
      if (index > 0) await sayWhatWentBack(claim, sent);
      throw await refusalForOperator(error, outcome, claim.currencyCode, sent);
    }
    await answerAttempt(claim, part, "SUCCEEDED", undefined, reference);
  }
  return claim;
}

/**
 * What the person who pressed is told (#79): that the gateway said no and nothing
 * went back, how much did before it said no, or that it never answered and nobody
 * knows. It was a 500 with no words. A refusal of our own (a gateway that gives
 * nothing back, or is not set up) says so itself. The gateway's words stay in the
 * error, for the log and the attempt, and never reach the answer: they can carry
 * a key or a customer's details.
 */
async function refusalForOperator(
  error: unknown,
  outcome: "FAILED" | "ERROR",
  currencyCode: string,
  sent: readonly RefundPart[],
): Promise<unknown> {
  if (error instanceof AppError) return error;
  const message = refusalReason(error);
  let refusal: BadGatewayError;
  if (outcome === "ERROR") {
    refusal = new BadGatewayError(undefined, {
      message,
      messageKey: "order_payment.refund_unanswered",
    });
  } else if (sent.length > 0) {
    const sentMinor = sent.reduce((total, part) => total + part.amountMinor, 0);
    refusal = new BadGatewayError(undefined, {
      message,
      messageKey: "order_payment.refund_refused_in_part",
      params: { amount: await amountForReader(sentMinor, currencyCode) },
    });
  } else {
    refusal = new BadGatewayError(undefined, {
      message,
      messageKey: "order_payment.refund_refused",
    });
  }
  refusal.cause = error;
  return refusal;
}

/** Why a part was closed that never reached its gateway. */
const NOT_SENT = "Not sent: the refund of a newer payment of this order did not go through.";

/** The order's history says a refund stopped half way, and how much went back. */
async function sayWhatWentBack(
  claim: Pick<RefundClaim, "orderId">,
  sent: readonly RefundPart[],
): Promise<void> {
  try {
    await appendOrderEvent(claim.orderId, {
      type: "partially_refunded",
      messageKey: "order.event.partially_refunded",
      metadata: { refundedMinor: sent.reduce((total, part) => total + part.amountMinor, 0) },
    });
  } catch (error) {
    // The attempts say it already; the gateway's own refusal is what the caller needs.
    logger.error(
      { orderId: claim.orderId, error: error instanceof Error ? error.message : String(error) },
      "could not write on the order that its refund went through in part",
    );
  }
}
