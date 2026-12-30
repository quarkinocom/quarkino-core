import { randomUUID } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import {
  appendOrderEvent,
  findOrderById,
  findOrderInOrganization,
  updateOrder,
} from "../../repositories/order/order.repository.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import type { OrgReach } from "../authz/org-reach.js";
import {
  dueByHandOf,
  heldByWhom,
  pastTotalOf,
  RETURN_BY_HAND_REF,
  wasSettled,
} from "./money-by-hand.js";
import {
  parsePaymentDate,
  paymentStatusFor,
  recomputePaidCents,
} from "./order-payment-record.service.js";
import {
  assertTransitionPermitted,
  availableTransitions,
  transitionOrder,
} from "./workflow/transition.service.js";
import type { TransitionActor } from "./workflow/types.js";
import { resolveOrderState } from "./workflow/workflow.service.js";
import { amountForReader } from "../currency/format-amount.js";

/**
 * Money an operator gave back (#9: F-101): the other direction of
 * `recordOrderPayment`, under the same capability and as closely audited.
 *
 * Cash and a bank transfer have no gateway to ask, and some gateways have no
 * refund to ask for (#79), so the shop returns that money and says so here. It
 * is a record of what happened, never an instruction to pay: nothing is sent.
 * The order follows from it. A deposit given back leaves the order as unpaid as
 * before, so it can be cancelled; the last of a paid order's money given back
 * makes it refunded, through its own move.
 */
export interface ReturnPaymentInput {
  /** In minor units. Never more than is held that only a person can give back. */
  amountCents: number;
  /** How it went back: `cash`, `bank_transfer`, … */
  method: string;
  /** Why. Mandatory: money leaves on one person's word. */
  reason: string;
  /** When it went back. Defaults to now. */
  effectiveAt?: string | null;
  bankRef?: string | null;
  receiptAssetId?: string | null;
  idempotencyKey?: string | null;
}

export async function recordPaymentReturned(
  orderId: string,
  access: OrgReach,
  input: ReturnPaymentInput,
  admin: { adminUserId: string; capabilities: ReadonlySet<string> },
): Promise<{ transactionId: string; paidCents: number; status: string }> {
  const order = await findOrderInOrganization(orderId, access);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  const reason = input.reason.trim();
  if (!reason) {
    throw new ValidationError(
      { reason: "order_desk.reason_required" },
      { messageKey: "order_desk.reason_required" },
    );
  }
  const returnedAt = await parsePaymentDate(input.effectiveAt);
  const actor: TransitionActor = {
    kind: "operator",
    adminUserId: admin.adminUserId,
    capabilities: admin.capabilities,
    reason: "operator-recorded-return",
  };

  const idempotencyKey = input.idempotencyKey ?? `desk-return:${orderId}:${randomUUID()}`;
  const isReplay = (await prisma.paymentTransaction.count({ where: { idempotencyKey } })) > 0;
  if (!isReplay) {
    // A closed order belongs to a settled period (F-112).
    if (order.closedAt) throw new ConflictError({ messageKey: "order_payment.order_closed" });
    // Asked before anything is written, as a payment asks (#987): a refusal of
    // the move afterwards would leave the money returned and the order paid.
    const { byPersonMinor, byGatewayMinor } = await heldByWhom(order);
    if (wasSettled(order) && byGatewayMinor === 0 && input.amountCents === byPersonMinor) {
      const target = await refundedStateFrom(order.stateKey, actor);
      if (target) await assertTransitionPermitted(order.stateKey, target, actor);
    }
  }

  const transactionId = await prisma.$transaction(async (tx) => {
    // Every decision about an order's refunds is taken under this lock (#573).
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
    const earlier = await tx.paymentTransaction.findUnique({ where: { idempotencyKey } });
    if (earlier) {
      if (
        earlier.relatedType !== "order" ||
        earlier.relatedId !== orderId ||
        earlier.direction !== "OUT"
      ) {
        throw new ConflictError({ messageKey: "order_payment.key_reused" });
      }
      return earlier.id;
    }

    const current = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        id: true,
        currency: true,
        organizationId: true,
        userId: true,
        paymentStatus: true,
        paidAt: true,
        paidCents: true,
        paymentIntentId: true,
        paymentProviderKey: true,
        totalCents: true,
        walletAppliedCents: true,
        refundedCents: true,
        events: { select: { type: true, metadata: true }, orderBy: { createdAt: "asc" } },
      },
    });
    // Under the lock, with what any refund or other return left: never twice.
    const { byPersonMinor: heldMinor, byGatewayMinor } = await heldByWhom(current, tx);
    if (input.amountCents > heldMinor) {
      throw new ValidationError(
        { amountCents: "order_payment.return_exceeds_held" },
        {
          messageKey: "order_payment.return_exceeds_held",
          params: { held: await amountForReader(heldMinor, current.currency) },
        },
      );
    }

    const { id } = await tx.paymentTransaction.create({
      data: {
        providerKey: input.method,
        direction: "OUT",
        amountMinor: input.amountCents,
        currencyCode: current.currency,
        status: "CONFIRMED",
        confirmedAt: returnedAt,
        relatedType: "order",
        relatedId: orderId,
        organizationId: current.organizationId,
        userId: current.userId,
        bankRef: input.bankRef ?? null,
        receiptAssetId: input.receiptAssetId ?? null,
        reason,
        idempotencyKey,
      },
    });
    // From an order that was settled this is a refund like a gateway's: in its
    // refunded total, with an attempt that dates it for the reports. A deposit
    // is not: nothing was sold yet, and the order may still be paid in full.
    if (wasSettled(current) || current.paymentStatus === "REFUNDED") {
      const pastTotalMinor = await pastTotalOf(
        current,
        {
          amountMinor: input.amountCents,
          heldMinor: heldMinor + byGatewayMinor,
          ofSaleMinor: Math.min(input.amountCents, dueByHandOf(current.events)),
        },
        tx,
      );
      await tx.order.update({
        where: { id: orderId },
        data: { refundedCents: { increment: input.amountCents } },
      });
      await tx.orderRefundAttempt.create({
        data: {
          orderId,
          outcome: "SUCCEEDED",
          amountMinor: input.amountCents,
          pastTotalMinor,
          currencyCode: current.currency,
          refundedBeforeMinor: current.refundedCents,
          providerKey: input.method,
          providerRef: `${RETURN_BY_HAND_REF}${id}`,
          idempotencyKey: `refund:${RETURN_BY_HAND_REF}${id}`,
          answeredAt: returnedAt,
          refundRefSource: "NONE",
        },
      });
    }
    await appendOrderEvent(
      orderId,
      {
        type: "payment_returned",
        messageKey: "order.event.payment_returned",
        metadata: {
          amountMinor: input.amountCents,
          method: input.method,
          reason,
          adminUserId: admin.adminUserId,
          // Which return this is: the order page names who recorded it.
          transactionId: id,
        },
      },
      tx,
    );
    return id;
  });

  const paidCents = await recomputePaidCents(orderId);
  const status = await followTheMoney(orderId, paidCents, actor, reason);
  return { transactionId, paidCents, status };
}

/**
 * What the order becomes. Run again by a replay, so a first request that wrote
 * the money and then failed is finished by the retry (as F-109 for a payment).
 */
async function followTheMoney(
  orderId: string,
  paidCents: number,
  actor: TransitionActor,
  note: string,
): Promise<string> {
  const order = await findOrderById(orderId);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });

  if (order.paymentStatus === "PARTIALLY_PAID" && !wasSettled(order)) {
    const status = paymentStatusFor(paidCents, order.totalCents - order.walletAppliedCents);
    // Never up to PAID from here: only a payment settles an order.
    if (status === "PENDING") await updateOrder(orderId, { paymentStatus: status });
    return status === "PENDING" ? status : order.paymentStatus;
  }
  if (!wasSettled(order)) return order.paymentStatus;

  const { byPersonMinor, byGatewayMinor } = await heldByWhom(order);
  if (byPersonMinor + byGatewayMinor > 0) return order.paymentStatus;

  const target = await refundedStateFrom(order.stateKey, actor);
  if (target) {
    const moved = await transitionOrder(orderId, target, actor, { note });
    return moved.order.paymentStatus;
  }
  // Cancelled or delivered: the state stays, and says its money is back.
  await updateOrder(orderId, { paymentStatus: "REFUNDED" });
  return "REFUNDED";
}

/** The refunded state this order can go to, whoever may take it there. */
async function refundedStateFrom(stateKey: string, actor: TransitionActor): Promise<string | null> {
  for (const move of await availableTransitions(stateKey, { kind: "system", reason: actor.kind })) {
    if ((await resolveOrderState(move.toKey))?.category === "REFUNDED") return move.toKey;
  }
  return null;
}
