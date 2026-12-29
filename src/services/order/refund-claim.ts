import type { Prisma } from "../../generated/prisma/client.js";
import type { RefundRefSource } from "../../generated/prisma/enums.js";
import { prisma } from "../../database/prisma.js";
import { appendOrderEvent } from "../../repositories/order/order.repository.js";
import { logger } from "../../lib/logger.js";
import { AppError, ConflictError } from "../../utils/app-error.js";
import { allocateRefund, type RefundAllocation } from "../checkout/order-money.js";
import {
  DEFAULT_PAYMENT_PROVIDER,
  requirePaymentProvider,
  type RefundReference,
} from "../../modules/payments/public/index.js";
import { gatewayRefundableMinor, heldMinorOf, moneyByHand, wasSettled } from "./money-by-hand.js";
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

/** A refund that has been reserved against the order and not yet paid out. */
export interface RefundClaim {
  orderId: string;
  /** How much, and how the tax inside it splits — from the LOCKED figures. */
  allocation: RefundAllocation;
  /** `refundedCents` before the claim. Part of the idempotency key. */
  refundedBeforeMinor: number;
  /** The gateway that took the payment, and its own reference for it. */
  providerKey: string;
  providerRef: string;
  currencyCode: string;
  idempotencyKey: string;
  /**
   * The `OrderRefundAttempt` written with this claim (#667). Its id rather than
   * the row, because the only thing the caller does with it is answer it.
   */
  attemptId: string;
  /**
   * The refund this caller's key names had already been paid (#9: F-096): this
   * is that attempt, presented again, and nothing is to be sent. Only a caller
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
   * is refused, and a refused one is tried again under the same key.
   */
  key?: string;
}

/**
 * What a refund of this order takes back, from its OWN frozen money (T29.14).
 * Without an explicit amount the whole remaining balance goes; with one, that
 * much — and the tax inside it is allocated proportionally, never recomputed.
 */
export function allocateRefundForOrder(
  order: Pick<
    RefundableOrder,
    "currency" | "totalCents" | "vatCents" | "walletAppliedCents" | "refundedCents"
  > & { rulesSnapshot: unknown; taxBreakdown: unknown },
  requestedMinor: number | undefined,
  /** Taken by hand and still held: the gateway never had it (#9: F-101). */
  heldByHandMinor = 0,
): RefundAllocation {
  const snapshot = readOrderRulesSnapshot(order.rulesSnapshot);
  const currency = currencyFromSnapshot(snapshot, order.currency);
  // The gateway only ever captured the CARD portion — `total − walletApplied` —
  // so that is the ceiling a card refund may reach (M29 T29.17c). The store
  // credit portion is returned separately by `effect.refund_to_wallet`; asking
  // the gateway to refund it would exceed what it captured and be rejected. For
  // a card-only order `walletAppliedCents` is 0, so this is byte-for-byte the
  // old behaviour.
  const remaining = gatewayRefundableMinor(order, heldByHandMinor);
  return allocateRefund(
    {
      currency,
      totalMinor: order.totalCents,
      taxMinor: order.vatCents,
      refundedMinor: order.refundedCents,
      breakdown: readTaxBreakdown(order.taxBreakdown),
    },
    Math.min(requestedMinor ?? remaining, remaining),
  );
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
    if (options.key) {
      const earlier = await tx.orderRefundAttempt.findFirst({
        where: { orderId, idempotencyKey: options.key, outcome: { not: "FAILED" } },
        select: {
          id: true,
          outcome: true,
          amountMinor: true,
          refundedBeforeMinor: true,
          providerKey: true,
          providerRef: true,
          currencyCode: true,
          claimedAt: true,
        },
      });
      if (earlier?.outcome === "PENDING" && isRefundInFlight(earlier.claimedAt)) {
        // Still at the gateway, for the first caller: its answer decides. One
        // whose process died there never answers: it is refused below as
        // unanswered, and resolved by a person
        // (`POST /admin/refund-attempts/{id}/resolve` takes a PENDING row).
        throw new ConflictError({ messageKey: "refund_resolution.attempt_in_flight" });
      }
      if (earlier?.outcome === "SUCCEEDED") {
        return {
          orderId,
          // The same figures the first call allocated from: what the order had
          // refunded before it, and the amount it sent.
          allocation: allocateRefundForOrder(
            { ...order, refundedCents: earlier.refundedBeforeMinor },
            earlier.amountMinor,
          ),
          refundedBeforeMinor: earlier.refundedBeforeMinor,
          providerKey: earlier.providerKey,
          providerRef: earlier.providerRef,
          currencyCode: earlier.currencyCode,
          idempotencyKey: options.key,
          attemptId: earlier.id,
          alreadyPaid: true,
        };
      }
      // An ERROR, or a PENDING nobody will answer, is refused below.
    }

    // Settled once is enough: one that owes again after an edit still holds the card's
    // money, and a cancellation has to give it back (#79).
    if (!wasSettled(order) || !order.paymentIntentId) return null;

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
    const { heldMinor } = await moneyByHand(orderId, tx);
    // Its total then counts a line nobody has paid for: never more than was taken.
    const taken =
      order.paymentStatus === "PAID"
        ? requestedMinor
        : Math.min(
            requestedMinor ?? Number.MAX_SAFE_INTEGER,
            Math.max(0, (await heldMinorOf(order, tx)) - heldMinor),
          );
    if (taken === 0) return null;
    const allocation = allocateRefundForOrder(order, taken, heldMinor);
    if (allocation.amountMinor === 0) return null;

    await tx.order.update({
      where: { id: orderId },
      // NEVER an absolute assignment. The value is already correct in the row
      // under this lock; recomputing it from a number read elsewhere is the
      // lost write that let the books disagree with the money.
      data: { refundedCents: { increment: allocation.amountMinor } },
    });

    const providerKey = order.paymentProviderKey ?? DEFAULT_PAYMENT_PROVIDER;
    const idempotencyKey =
      options.key ?? refundIdempotencyKey(orderId, order.refundedCents, allocation.amountMinor);

    // 🔒 THE ATTEMPT IS WRITTEN HERE, INSIDE THE LOCK, BEFORE THE GATEWAY CALL
    // (#667 AC1). Same transaction as the increment, so the two can never
    // disagree: a committed claim always has its row, and a rolled-back one
    // never does. Answered by `refundOrderPayment` once the gateway replies —
    // and left PENDING when nothing ever replies, which is the case the table
    // exists for.
    //
    // An unanswered attempt never reaches this line (refused above), so what
    // is found under this key is one that was paid; it is returned rather than
    // duplicated (AC7) — the ledger must never itself become a source of
    // double counting.
    //
    // A FAILED one is not. A refusal releases the claim, so a retry re-derives
    // the identical key and is a second ATTEMPT (AC6, and see D50.14). It gets
    // its own row: a FAILED row contributes nothing to the SUCCEEDED sum, so
    // two rows double-count nothing, and collapsing them would erase the
    // failure — which is the single thing this table exists to keep.
    //
    // Safe without a unique index because this runs inside the order's
    // `FOR UPDATE`: claims for one order are serialised, and the key embeds the
    // order id, so two orders can never contend for one key.
    const paid = await tx.orderRefundAttempt.findFirst({
      where: { orderId, idempotencyKey, outcome: { not: "FAILED" } },
      select: { id: true },
    });
    const attempt =
      paid ??
      (await tx.orderRefundAttempt.create({
        data: {
          orderId,
          outcome: "PENDING",
          amountMinor: allocation.amountMinor,
          currencyCode: order.currency,
          refundedBeforeMinor: order.refundedCents,
          providerKey,
          providerRef: order.paymentIntentId,
          idempotencyKey,
        },
        select: { id: true },
      }));

    return {
      orderId,
      allocation,
      refundedBeforeMinor: order.refundedCents,
      providerKey,
      providerRef: order.paymentIntentId,
      currencyCode: order.currency,
      idempotencyKey,
      attemptId: attempt.id,
      alreadyPaid: false,
    };
  });
}

/** What a gateway's refund notice did to the order, decided under its lock. */
export interface GatewayRefundNoticeVerdict {
  /** The part the notice added to `refundedCents`; 0 when it was all counted. */
  addedMinor: number;
  /**
   * The card's part is back in full. The caller moves the order to refunded on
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
 * names it, or null when it names none, which means all of the card's part
 * that is left. The card's part is `total − walletApplied`: the wallet's part
 * never reached the gateway, and money a person took or gave back by hand is
 * not on the charge.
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
): Promise<GatewayRefundNoticeVerdict | null> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: {
        totalCents: true,
        walletAppliedCents: true,
        refundedCents: true,
        currency: true,
        paymentProviderKey: true,
        paymentIntentId: true,
      },
    });
    if (!order?.paymentIntentId) return null;

    const byHand = await moneyByHand(orderId, tx);
    const cardMinor = Math.max(0, order.totalCents - order.walletAppliedCents);
    // The most the gateway can have refunded: its charge, less what went back
    // by hand, which `refundedCents` counts already.
    const gatewayMostMinor = Math.max(0, cardMinor - byHand.heldMinor - byHand.refundedMinor);
    if (gatewayRefundedMinor !== null && gatewayRefundedMinor > gatewayMostMinor) {
      logger.warn(
        { orderId, gatewayRefundedMinor, gatewayMostMinor },
        "a gateway refund notice names more than its charge holds; counted up to the charge",
      );
    }
    const gatewayMinor = Math.min(gatewayRefundedMinor ?? gatewayMostMinor, gatewayMostMinor);
    // The gateway counts its own refunds; what went back by hand is on top.
    const target = gatewayMinor + byHand.refundedMinor;
    const whole = target >= cardMinor;
    const addedMinor = Math.max(0, target - order.refundedCents);
    if (addedMinor === 0) return { addedMinor, whole };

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
        currencyCode: order.currency,
        refundedBeforeMinor: order.refundedCents,
        providerKey: order.paymentProviderKey ?? DEFAULT_PAYMENT_PROVIDER,
        providerRef: order.paymentIntentId,
        // Its own prefix, so a claim's lookup by key can never take it for an
        // open claim of its own.
        idempotencyKey: gatewayNoticeKey(orderId, target),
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
          metadata: { refundedMinor: gatewayMinor },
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
  claim: RefundClaim,
  outcome: "SUCCEEDED" | "FAILED" | "ERROR",
  failureReason?: string,
  reference?: RefundReference,
): Promise<void> {
  const { attemptId, orderId } = claim;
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
        await releaseRefundClaimLocked(tx, orderId, claim.allocation.amountMinor);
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
 * Throws whatever the gateway threw, with the claim released first — so a
 * failed refund leaves the order exactly as it found it and the caller's
 * transition never happens.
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

  let reference: RefundReference | undefined;
  try {
    // Refund through the SAME provider that took the payment (M29 T29.24), read
    // from the order under the lock — Stripe today, any registered gateway
    // tomorrow. The lookup is inside the try because an unregistered key throws,
    // and a claim nobody can pay out must still be given back.
    const provider = requirePaymentProvider(claim.providerKey);
    reference = await provider.refund({
      providerRef: claim.providerRef,
      amountMinor: claim.allocation.amountMinor,
      currencyCode: claim.currencyCode,
      idempotencyKey: claim.idempotencyKey,
    });
  } catch (error) {
    await answerAttempt(claim, classifyRefundFailure(error), refusalReason(error));
    throw error;
  }

  await answerAttempt(claim, "SUCCEEDED", undefined, reference);
  return claim;
}
