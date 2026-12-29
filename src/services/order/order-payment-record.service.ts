import { randomUUID } from "node:crypto";
import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import {
  findOrderInOrganization,
  updateOrder,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import type { OrgReach } from "../authz/org-reach.js";
import { assertMayDriveOrderToPaid, driveOrderToPaid } from "./order-payment-settlement.service.js";
import type { TransitionActor } from "./workflow/types.js";
import { payableCentsOf } from "../checkout/payment-link.service.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { resolveOrderState } from "./workflow/workflow.service.js";
import { DRAFT_STATE_KEY } from "./order-desk.service.js";
import { getOrderBackdateMaxDays } from "../commerce/commerce-settings.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";

/**
 * Money that arrived somewhere other than the gateway (M39 T39.5c, T39.5d).
 *
 * Not in issue #70, and surfaced by the Quark study: for a relationship sale
 * most money arrives by bank transfer, in cash, or on a card machine. Without
 * this the operator has no way to say so and the order never settles.
 *
 * The offline path that already existed is CUSTOMER-initiated — the customer
 * claims a payment with a receipt and an admin confirms it. This is the other
 * direction, and it is exactly as sensitive as the refund endpoint: it marks an
 * order paid on an operator's word. So it has its own capability
 * (`order_desk.payments.create`, held by no seeded role that also builds
 * drafts — D39.5), it is audited, it is idempotent, and it settles through the
 * SAME `driveOrderToPaid` a Stripe webhook uses rather than writing
 * `paymentStatus` directly.
 */

export interface RecordPaymentInput {
  /** In minor units. Must not exceed what is still owed. */
  amountCents: number;
  /** The offline method — `bank_transfer`, `cash`, `card_machine`, … */
  method: string;
  /** When the money actually arrived. Defaults to now. */
  effectiveAt?: string | null;
  /** The bank's own reference, when there is one. */
  bankRef?: string | null;
  /** A receipt image, stored non-public. */
  receiptAssetId?: string | null;
  /** So a double-click settles once. */
  idempotencyKey?: string | null;
}

/**
 * `paidCents`, recomputed from the transactions (T39.5d AC2/AC10).
 *
 * DERIVED and never incremented. A counter that is written is a counter that
 * drifts, and a payment total that drifts is a reconciliation nobody can close.
 * Confirmed IN transactions minus confirmed OUT ones — a refund reduces what
 * has been received, so the status follows back down by the same derivation
 * rather than by a second rule (AC13).
 */
export async function recomputePaidCents(orderId: string): Promise<number> {
  const paid = await receivedCentsOf(orderId);
  await prisma.order.update({ where: { id: orderId }, data: { paidCents: paid } });
  return paid;
}

/** What the ledger says an order has received and still holds. */
async function receivedCentsOf(
  orderId: string,
  client: Prisma.TransactionClient = prisma,
): Promise<number> {
  const rows = await client.paymentTransaction.groupBy({
    by: ["direction"],
    where: {
      relatedType: "order",
      relatedId: orderId,
      status: "CONFIRMED",
    },
    _sum: { amountMinor: true },
  });
  const inbound = rows.find((row) => row.direction === "IN")?._sum.amountMinor ?? 0;
  const outbound = rows.find((row) => row.direction === "OUT")?._sum.amountMinor ?? 0;
  return Math.max(0, inbound - outbound);
}

/**
 * What `paymentStatus` should be, given what has arrived.
 *
 * `PARTIALLY_PAID` is a NEW member of the enum and nothing may silently treat
 * it as PAID (D39.2). This is the ONE place the three states are decided from
 * an amount, so a reader looking for "when does an order become partially paid"
 * finds one answer.
 *
 * A fully-paid order is byte-identical to what it was before this task: the
 * same status through the same transition with the same effects.
 */
export function paymentStatusFor(
  paidCents: number,
  payableTotalCents: number,
): "PENDING" | "PARTIALLY_PAID" | "PAID" {
  if (paidCents <= 0) return "PENDING";
  if (paidCents >= payableTotalCents) return "PAID";
  return "PARTIALLY_PAID";
}

/**
 * Whether an order can still be brought to paid: open, in a state that has
 * somewhere to go, and not paid yet. One that has since been refunded,
 * cancelled or closed keeps what it says, and a replay of the money that once
 * arrived must not write a status back over it.
 */
async function mayStillBePaid(order: OrderWithDetail): Promise<boolean> {
  if (order.closedAt) return false;
  if (order.paymentStatus !== "PENDING" && order.paymentStatus !== "PARTIALLY_PAID") return false;
  const state = await resolveOrderState(order.stateKey);
  return state !== null && !state.isTerminal;
}

/**
 * Finishes what the request that recorded the money started (F-109): the row
 * is committed before the move, so a refused or crashed transition left the
 * order unpaid with its money on the ledger. Writes no money; brings the order
 * to what its ledger says, where it may still be paid.
 */
async function finishRecordedPayment(
  order: OrderWithDetail,
  actor: TransitionActor,
): Promise<{ paidCents: number; status: string }> {
  const paidCents = await recomputePaidCents(order.id);
  const status = paymentStatusFor(paidCents, order.totalCents - order.walletAppliedCents);
  if (await mayStillBePaid(order)) {
    if (status === "PAID") {
      await assertMayDriveOrderToPaid(order.id, actor);
      await driveOrderToPaid(order.id, actor, "order.event.payment_recorded_at_desk");
    } else if (order.paymentStatus !== status) {
      await updateOrder(order.id, { paymentStatus: status });
    }
  }
  return { paidCents, status };
}

/**
 * Records money an operator received, and settles the order if it covers it.
 *
 * The order settles through `driveOrderToPaid` — the same transition a Stripe
 * webhook drives, with the same effects and the same event sequence. The
 * money's provenance differs; the fulfilment does not.
 *
 * Resolved inside the caller's organisation, and refused with the order's own
 * 404 otherwise (#1110): it read `findOrderById`, and an operator in one
 * organisation moved another's order to `PARTIALLY_PAID` while the order's
 * by-id read told them it did not exist.
 */
export async function recordOrderPayment(
  orderId: string,
  access: OrgReach,
  input: RecordPaymentInput,
  actor: { adminUserId: string; capabilities: ReadonlySet<string> },
): Promise<{ transactionId: string; paidCents: number; status: string }> {
  const order = await findOrderInOrganization(orderId, access);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });

  const operatorActor: TransitionActor = {
    kind: "operator",
    adminUserId: actor.adminUserId,
    capabilities: actor.capabilities,
    reason: "operator-recorded-payment",
  };

  // Idempotency FIRST, before any amount check. A double-click's second request
  // arrives when the first has already been recorded, so the order may have
  // nothing left owing — refusing it for that would turn "you clicked twice"
  // into an error, which is precisely what the key exists to prevent.
  //
  // Only a key the CLIENT sent is a statement that two requests are one
  // (F-107). The default used to be order + amount + method, which is also what
  // a second, equal instalment looks like: the desk recorded "two payments of
  // 400 in cash" as one and answered 201 both times. A request with no key is
  // now a payment of its own; a client that wants double-click safety sends a
  // key, as every payment API that offers idempotency asks it to.
  const idempotencyKey = input.idempotencyKey ?? `desk-payment:${orderId}:${randomUUID()}`;
  const already = await prisma.paymentTransaction.findUnique({ where: { idempotencyKey } });
  if (already) {
    // The key is unique across the ledger, so a key spent on another order
    // found THAT order's row and answered with it as though it were this one's
    // (F-107). A replay is a replay of the same request, on the same order.
    if (already.relatedType !== "order" || already.relatedId !== orderId) {
      throw new ConflictError({ messageKey: "order_payment.key_reused" });
    }
    return { transactionId: already.id, ...(await finishRecordedPayment(order, operatorActor)) };
  }

  // A closed order belongs to a settled period (F-112): nothing about it moves
  // until it is reopened, and money is the first thing that must not.
  if (order.closedAt) throw new ConflictError({ messageKey: "order_payment.order_closed" });

  // What the order IS decides whether money may land on it (F-108). A draft has
  // not been finalised — no stock is held and no move to paid exists from it —
  // and an order that has ended (delivered, cancelled, refunded) has no paid
  // state to go to either: the money was recorded, the move came back
  // `no_paid_state`, and this caller dropped that answer.
  if (order.stateKey === DRAFT_STATE_KEY) {
    throw new ConflictError({ messageKey: "order_payment.order_draft" });
  }
  const state = await resolveOrderState(order.stateKey);
  if (!state || state.isTerminal) {
    throw new ConflictError({
      messageKey: "order_payment.order_ended",
      details: { status: order.stateKey },
    });
  }

  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new ValidationError(
      { amountCents: "order_desk.payment_amount_invalid" },
      { messageKey: "order_desk.payment_amount_invalid" },
    );
  }
  // Never more than is owed (AC3). What is "owed" is `payableCentsOf`, which
  // already subtracts store credit and everything received so far — so this
  // stays correct once deposits exist rather than needing a second rule.
  //
  // What was received is read from the ledger as well as from the order's own
  // figure: a first request that died between the two left money the order does
  // not count, and its retry was a second payment of the same money.
  const paidCents = Math.max(order.paidCents, await receivedCentsOf(orderId));
  const owed = payableCentsOf({ ...order, paidCents });
  // The same payment again, with no key to say so (F-109, #255): the money is
  // on the ledger, nothing is owed, and the order never moved. It is finished
  // from the row there is, and no second one is written. Only a request that
  // names the amount and the method of a payment recorded here says that; any
  // other is money this order does not want.
  if (owed === 0 && (await mayStillBePaid(order))) {
    const recorded = await prisma.paymentTransaction.findFirst({
      where: {
        relatedType: "order",
        relatedId: orderId,
        direction: "IN",
        status: "CONFIRMED",
        providerKey: input.method,
        amountMinor: input.amountCents,
      },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (recorded) {
      return { transactionId: recorded.id, ...(await finishRecordedPayment(order, operatorActor)) };
    }
  }
  // Nothing owed is asked BEFORE "more than owed" (F-639): with nothing owed
  // every amount is more than owed, so the order-level answer could never be
  // reached and a paid order was told its amount was too large.
  if (owed === 0) throw new ConflictError({ messageKey: "checkout.order_not_payable" });
  if (input.amountCents > owed) {
    throw new ValidationError(
      { amountCents: "order_desk.payment_exceeds_owed" },
      { messageKey: "order_desk.payment_exceeds_owed", params: { owed } },
    );
  }

  // 🔒 If this payment SETTLES the order, ask now whether the operator may make
  // the move it will drive (#987) — before the ledger row exists. A refusal
  // afterwards leaves money recorded against an order that never moved (a
  // replay now drives it, F-109, but only for an operator who may). A deposit
  // drives nothing and is asked nothing: `amountCents` has already been clamped
  // to `owed`, so equality is exactly "this finishes it", and refusing a part
  // payment for a capability it never needs would be the opposite error.
  if (input.amountCents === owed) await assertMayDriveOrderToPaid(orderId, operatorActor);

  const effectiveAt = await parsePaymentDate(input.effectiveAt);

  // 🔒 Everything above was decided from a read. Two requests at the same moment
  // each found the whole amount owed, and both recorded it. So the order is
  // locked, and what is owed is asked again with nobody else recording.
  //
  // 🔒 The one terminal write outside `settle` (M81 T81.8, D81.6), and pinned
  // as that in `test/unit/payment-terminal-writer.test.ts`. An operator
  // recording a payment by hand is its own authority: there is no attempt
  // that was open, no gateway's word to compare with an amount, and the
  // amount is the one the operator states, under a capability of its own
  // (`order_payments:manage`). A second writer beside this one is a defect.
  const recorded = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
    const earlier = await tx.paymentTransaction.findUnique({ where: { idempotencyKey } });
    if (earlier) return { id: earlier.id, replayed: true };
    const now = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { totalCents: true, walletAppliedCents: true, paidCents: true, paymentStatus: true },
    });
    const owedNow = payableCentsOf({
      ...now,
      paidCents: Math.max(now.paidCents, await receivedCentsOf(orderId, tx)),
    });
    if (owedNow === 0 || now.paymentStatus === "PAID") {
      throw new ConflictError({ messageKey: "checkout.order_not_payable" });
    }
    if (input.amountCents > owedNow) {
      throw new ValidationError(
        { amountCents: "order_desk.payment_exceeds_owed" },
        { messageKey: "order_desk.payment_exceeds_owed", params: { owed: owedNow } },
      );
    }
    // A part payment that a colleague's has just made the last one.
    if (input.amountCents === owedNow && owedNow !== owed) {
      await assertMayDriveOrderToPaid(orderId, operatorActor);
    }
    const row = await tx.paymentTransaction.create({
      data: {
        providerKey: input.method,
        direction: "IN",
        amountMinor: input.amountCents,
        currencyCode: order.currency,
        // CONFIRMED on creation: an operator saying the money arrived IS the
        // confirmation here, which is exactly why the capability is separate
        // from the one that builds the order.
        status: "CONFIRMED",
        confirmedAt: effectiveAt,
        relatedType: "order",
        relatedId: orderId,
        organizationId: order.organizationId,
        userId: order.userId,
        bankRef: input.bankRef ?? null,
        receiptAssetId: input.receiptAssetId ?? null,
        reason: `Recorded by an operator (${actor.adminUserId}).`,
        idempotencyKey,
      },
      select: { id: true },
    });
    return { id: row.id, replayed: false };
  });
  if (recorded.replayed) {
    return { transactionId: recorded.id, ...(await finishRecordedPayment(order, operatorActor)) };
  }

  const paidNow = await recomputePaidCents(orderId);
  const status = paymentStatusFor(paidNow, order.totalCents - order.walletAppliedCents);

  if (status === "PAID") {
    // The same transition a webhook drives — stock commit, coupon count, both
    // notifications — rather than a direct write of `paymentStatus`.
    // 🔒 An `operator` move, not a system one (#987). This is the third path
    // through `driveOrderToPaid` and the second with a person behind it: the
    // operator recorded the MONEY and the workflow chose the state, so the
    // order's event names them and the settling transition's own capability is
    // put to them. It said `{ kind: "system" }` here until the census, and the
    // reason string it passed — "operator-recorded-payment" — said so.
    await driveOrderToPaid(orderId, operatorActor, "order.event.payment_recorded_at_desk");
  } else {
    // A deposit. The order is NOT paid and must not read as though it is; the
    // workflow stays where it is and the balance is owed.
    // Through the repository's edit path, which reads the before-state inside
    // the write's own transaction and captures (#756). `paymentStatus` is
    // tracked with its values, and a deposit recorded at the desk moved it —
    // the one paymentStatus writer that recorded nothing while the Stripe
    // refund beside it already went through this same function.
    await updateOrder(orderId, { paymentStatus: status });
  }

  return { transactionId: recorded.id, paidCents: paidNow, status };
}

/**
 * Reports orders whose stored `paidCents` disagrees with their transactions
 * (T39.5d AC2/AC5).
 *
 * The derived column exists so a list view does not sum a join on every row.
 * This is the thing that proves the shortcut is honest — and it reports rather
 * than repairs, because a silent repair would hide whatever caused the drift.
 */
export async function reconcilePaidCents(): Promise<
  { orderId: string; stored: number; derived: number }[]
> {
  const orders = await prisma.order.findMany({ select: { id: true, paidCents: true } });
  const drift: { orderId: string; stored: number; derived: number }[] = [];
  for (const order of orders) {
    const rows = await prisma.paymentTransaction.groupBy({
      by: ["direction"],
      where: { relatedType: "order", relatedId: order.id, status: "CONFIRMED" },
      _sum: { amountMinor: true },
    });
    const inbound = rows.find((row) => row.direction === "IN")?._sum.amountMinor ?? 0;
    const outbound = rows.find((row) => row.direction === "OUT")?._sum.amountMinor ?? 0;
    const derived = Math.max(0, inbound - outbound);
    // An order settled before M29's transaction table existed has no rows to
    // sum and was backfilled from its status; that is not drift, it is the
    // absence of a history nobody recorded.
    if (derived === 0 && order.paidCents > 0) continue;
    if (derived !== order.paidCents) {
      drift.push({ orderId: order.id, stored: order.paidCents, derived });
    }
  }
  return drift;
}

/** The date an operator gives a movement of money, or now; refused outside the window. */
export async function parsePaymentDate(value: string | null | undefined): Promise<Date> {
  const when = value ? new Date(value) : new Date();
  if (Number.isNaN(when.getTime())) {
    throw new ValidationError(
      { effectiveAt: "order_desk.effective_at_invalid" },
      { messageKey: "order_desk.effective_at_invalid" },
    );
  }
  await assertPaymentDateInWindow(when);
  return when;
}

/**
 * When the money arrived, bounded as the desk bounds a sale's date (F-111).
 *
 * The date is the operator's word and lands on the ledger as `confirmedAt`,
 * which is what period reports and the order's close read. Unbounded, a typo
 * of a year moved money into a period that was settled long ago, and a date
 * next month recorded money that has not arrived. The window is the SAME
 * setting the desk's backdating reads (`order_backdate_max_days`), so one shop
 * has one answer to "how far back may a person date something".
 */
async function assertPaymentDateInWindow(when: Date, now: Date = new Date()): Promise<void> {
  if (when.getTime() > now.getTime()) {
    throw new ValidationError(
      { effectiveAt: "order_payment.effective_at_future" },
      { messageKey: "order_payment.effective_at_future" },
    );
  }
  const maxDays = await getOrderBackdateMaxDays(PRODUCT_TYPE_KEY);
  if ((now.getTime() - when.getTime()) / (24 * 60 * 60 * 1000) > maxDays) {
    throw new ValidationError(
      { effectiveAt: "order_payment.effective_at_too_old" },
      { messageKey: "order_payment.effective_at_too_old", params: { maxDays } },
    );
  }
}
