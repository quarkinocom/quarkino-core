import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import {
  DEFAULT_PAYMENT_PROVIDER,
  NOT_APPLIED_FLAG,
  providerSupportsRefund,
} from "../../modules/payments/public/index.js";

/**
 * Money on an order that no gateway can give back (#9: F-101): what an
 * operator recorded (cash, a transfer, a card machine), a receipt an operator
 * confirmed, and what a gateway took that has no refund to ask for (#79), as
 * every redirect gateway. A person returns it, and the order may say it was
 * refunded only when that is on the ledger.
 *
 * What people gave back is one sum: it comes off what they received, and past
 * that off the charges no gateway can return ({@link gatewayChargesOf}).
 */

/** The provider of a transfer with a receipt. Its `refund` moves nothing. */
const RECEIPT_PROVIDER_KEY = "offline";

/** Whether a payment that carries a reference was taken by a gateway, and not on a receipt. */
export const isGatewayPayment = (payment: { providerKey: string }): boolean =>
  payment.providerKey !== RECEIPT_PROVIDER_KEY;

/** How the refund attempt of a return by hand is told from a gateway's. */
export const RETURN_BY_HAND_REF = "by-hand:";

export interface MoneyByHand {
  /** Received by hand and not given back. */
  heldMinor: number;
  /** Given back by hand from a settled order, and so inside `refundedCents`. */
  refundedMinor: number;
  /** Given back by hand past what was received by hand: out of a gateway's charge. */
  ofChargesMinor: number;
}

export async function moneyByHand(
  orderId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<MoneyByHand> {
  const rows = await db.paymentTransaction.groupBy({
    by: ["direction"],
    where: {
      relatedType: "order",
      relatedId: orderId,
      status: "CONFIRMED",
      // A payment a gateway took carries the gateway's reference.
      OR: [{ providerRef: null }, { providerKey: RECEIPT_PROVIDER_KEY }],
    },
    _sum: { amountMinor: true },
  });
  const sum = (direction: "IN" | "OUT") =>
    rows.find((row) => row.direction === direction)?._sum.amountMinor ?? 0;
  const returned = await db.orderRefundAttempt.aggregate({
    where: { orderId, outcome: "SUCCEEDED", providerRef: { startsWith: RETURN_BY_HAND_REF } },
    _sum: { amountMinor: true },
  });
  return {
    heldMinor: Math.max(0, sum("IN") - sum("OUT")),
    refundedMinor: returned._sum.amountMinor ?? 0,
    ofChargesMinor: Math.max(0, sum("OUT") - sum("IN")),
  };
}

/** What an order holds that a person has to give back, and what a gateway can. */
export interface HeldByWhom {
  hand: MoneyByHand;
  charges: GatewayCharge[];
  /** Received by hand, or at a gateway that gives nothing back. */
  byPersonMinor: number;
  /** Of it, what lies at such a gateway. */
  atMuteGatewaysMinor: number;
  byGatewayMinor: number;
}

export async function heldByWhom(
  order: ChargedOrder,
  db: Prisma.TransactionClient = prisma,
): Promise<HeldByWhom> {
  const hand = await moneyByHand(order.id, db);
  // An order never settled has no charge: its open attempt has taken nothing.
  const charges = wasSettled(order) ? await gatewayChargesOf(order, hand, db) : [];
  const byGatewayMinor = sumOf(charges.filter(isRefundableCharge), (charge) => charge.heldMinor);
  const atMuteGatewaysMinor = sumOf(charges, (charge) => charge.heldMinor) - byGatewayMinor;
  return {
    hand,
    charges,
    byPersonMinor: hand.heldMinor + atMuteGatewaysMinor,
    atMuteGatewaysMinor,
    byGatewayMinor,
  };
}

/** {@link heldByWhom} of the order as it is now, for a caller that holds an older reading of it. */
export async function heldByWhomNow(
  orderId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<HeldByWhom> {
  return heldByWhom(await db.order.findUniqueOrThrow({ where: { id: orderId } }), db);
}

/** The figures {@link heldMinorOf} reads of an order. */
export interface HeldFigures {
  id: string;
  totalCents: number;
  walletAppliedCents: number;
  paidCents: number;
  refundedCents: number;
  paymentStatus: string;
  paymentIntentId: string | null;
}

/**
 * What has been received for an order and is still held, at a gateway and by
 * hand together; store credit apart (#79). From the ledger, less what a gateway
 * gave back, which writes no row there. An order with no rows is older than the
 * ledger: what it has stored, or its total where a gateway took the whole of it.
 */
export async function heldMinorOf(
  order: HeldFigures,
  db: Prisma.TransactionClient = prisma,
): Promise<number> {
  const { inMinor, outMinor } = await ledgerOf(order.id, {}, db);
  const { refundedMinor } = await moneyByHand(order.id, db);
  const byGateway = Math.max(0, order.refundedCents - refundedMinor);
  if (inMinor > 0) {
    const onLedger = Math.max(0, inMinor - outMinor - byGateway);
    // A charge older than the ledger beside a payment that is on it (a balance
    // paid since): the rows say less than was received, and what is stored says it.
    return (await ownChargeIsUnrecorded(order, db))
      ? Math.max(order.paidCents, onLedger)
      : onLedger;
  }
  if (order.paidCents > 0) return order.paidCents;
  if (order.paymentStatus !== "PAID" || !order.paymentIntentId) return 0;
  return Math.max(0, order.totalCents - order.walletAppliedCents - byGateway - outMinor);
}

async function ledgerOf(
  orderId: string,
  which: Prisma.PaymentTransactionWhereInput,
  db: Prisma.TransactionClient,
): Promise<{ inMinor: number; outMinor: number }> {
  const rows = await db.paymentTransaction.groupBy({
    by: ["direction"],
    where: { relatedType: "order", relatedId: orderId, status: "CONFIRMED", ...which },
    _sum: { amountMinor: true },
  });
  const sum = (direction: "IN" | "OUT") =>
    rows.find((row) => row.direction === direction)?._sum.amountMinor ?? 0;
  return { inMinor: sum("IN"), outMinor: sum("OUT") };
}

/**
 * Whether the order's payment settled, now or once: one that was paid and owes
 * again after an edit is still a sale whose money can be given back (#79). A
 * deposit on an order never settled is not.
 */
export const wasSettled = (order: { paymentStatus: string; paidAt: Date | null }): boolean =>
  order.paymentStatus === "PAID" ||
  (order.paymentStatus === "PARTIALLY_PAID" && order.paidAt !== null);

/**
 * What an order still owes: its total, less what store credit covers and what
 * has been received. The one answer of the desk, a payment link, the customer's
 * own payment and a transfer, so none refuses what another would take.
 *
 * Received is the larger of two figures. The order's own (`paidCents`) keeps a
 * refund made as a favour from being asked back by an edit (#79). What the
 * ledger says is held counts money a request wrote there and died before the
 * order said so (#255), less what a gateway gave back, which has no row of its
 * own: read without that, a part refund hid a balance that was owed.
 */
export async function owedMinorOf(
  order: HeldFigures,
  db: Prisma.TransactionClient = prisma,
): Promise<number> {
  const received = await receivedMinorOf(order, db);
  return Math.max(0, order.totalCents - order.walletAppliedCents - received);
}

/** What {@link owedMinorOf} takes off: what counts as received for the order. */
export async function receivedMinorOf(
  order: HeldFigures,
  db: Prisma.TransactionClient = prisma,
): Promise<number> {
  return Math.max(order.paidCents, await heldMinorOf(order, db));
}

/** The order names a gateway's charge, and the ledger has never heard of it. */
async function ownChargeIsUnrecorded(
  order: Pick<HeldFigures, "paymentIntentId">,
  db: Prisma.TransactionClient,
): Promise<boolean> {
  if (!order.paymentIntentId) return false;
  const row = await db.paymentTransaction.findUnique({
    where: { providerRef: order.paymentIntentId },
    select: { id: true },
  });
  return row === null;
}

/** What {@link gatewayChargesOf} reads of an order. */
export type ChargedOrder = HeldFigures & {
  paidAt: Date | null;
  paymentProviderKey: string | null;
};

/** One payment a gateway took for an order, and what of it has gone back. */
export interface GatewayCharge {
  providerKey: string;
  providerRef: string;
  chargedMinor: number;
  /** Refunded or claimed at the gateway: every attempt that was not refused. */
  backMinor: number;
  /** What the gateway holds of it, and so may still be asked to give back. */
  heldMinor: number;
  /** The one the order names (`paymentIntentId`). */
  own: boolean;
}

/**
 * The charges a gateway took for an order, the newest first (#79). One order,
 * as a rule, has one: the charge it names. An order that was paid, edited until
 * it owed and paid again has one for each payment, and each is refunded at its
 * own gateway, by its own reference, for no more than it took.
 *
 * The ledger is the record of them. The charge the order names is read by the
 * order's own figures where the ledger has no row for it, because it is older.
 * What went back from a charge is its refund attempts; what no attempt accounts
 * for (older than they are) went back from the order's own charge, else from the
 * oldest. What a person gave back past what people received came out of a
 * charge too: one whose gateway gives nothing back before any other.
 *
 * A payment that arrived for an order already paid by another is not one of
 * these: it paid for nothing here, it is marked `payments.not_applied`, and the
 * operator who was told of it returns it at the gateway.
 */
export async function gatewayChargesOf(
  order: ChargedOrder,
  hand: MoneyByHand,
  db: Prisma.TransactionClient = prisma,
): Promise<GatewayCharge[]> {
  const rows = await db.paymentTransaction.findMany({
    where: {
      relatedType: "order",
      relatedId: order.id,
      direction: "IN",
      status: "CONFIRMED",
      providerKey: { not: RECEIPT_PROVIDER_KEY },
      AND: [
        { providerRef: { not: null } },
        {
          OR: [
            { opsFlag: null },
            { opsFlag: { not: NOT_APPLIED_FLAG } },
            { providerRef: order.paymentIntentId },
          ],
        },
      ],
    },
    orderBy: [{ confirmedAt: "desc" }, { createdAt: "desc" }],
    select: { providerKey: true, providerRef: true, amountMinor: true },
  });
  const charges = rows.map((row) => ({
    providerKey: row.providerKey,
    providerRef: row.providerRef!,
    chargedMinor: row.amountMinor,
    own: row.providerRef === order.paymentIntentId,
  }));
  if (order.paymentIntentId) {
    const own = charges.find((charge) => charge.own);
    const chargedMinor = ownChargeMinor(order, hand, {
      recordedMinor: own?.chargedMinor ?? 0,
      othersMinor: sumOf(charges, (charge) => (charge.own ? 0 : charge.chargedMinor)),
    });
    if (own) own.chargedMinor = chargedMinor;
    else if (chargedMinor > 0) {
      charges.push({
        providerKey: order.paymentProviderKey ?? DEFAULT_PAYMENT_PROVIDER,
        providerRef: order.paymentIntentId,
        chargedMinor,
        own: true,
      });
    }
  }
  if (charges.length === 0) return [];

  const attempts = await db.orderRefundAttempt.groupBy({
    by: ["providerRef"],
    where: {
      orderId: order.id,
      outcome: { not: "FAILED" },
      providerRef: { in: charges.map((charge) => charge.providerRef) },
    },
    _sum: { amountMinor: true },
  });
  const attempted = new Map(attempts.map((row) => [row.providerRef, row._sum.amountMinor ?? 0]));
  const base = charges.find((charge) => charge.own) ?? charges.at(-1)!;
  const backInAll = Math.max(0, order.refundedCents - hand.refundedMinor);
  const backOfOthers = sumOf(charges, (charge) =>
    charge === base ? 0 : (attempted.get(charge.providerRef) ?? 0),
  );
  const held = charges.map((charge) => {
    const backMinor =
      charge === base
        ? Math.max(0, backInAll - backOfOthers)
        : (attempted.get(charge.providerRef) ?? 0);
    return { ...charge, backMinor, heldMinor: Math.max(0, charge.chargedMinor - backMinor) };
  });
  let byHandMinor = hand.ofChargesMinor;
  const mute = held.filter((charge) => !isRefundableCharge(charge));
  for (const charge of [...mute, ...held.filter(isRefundableCharge)]) {
    const takenMinor = Math.min(charge.heldMinor, byHandMinor);
    charge.heldMinor -= takenMinor;
    byHandMinor -= takenMinor;
  }
  return held;
}

const sumOf = <T>(items: readonly T[], amount: (item: T) => number): number =>
  items.reduce((total, item) => total + amount(item), 0);

/**
 * What the charge the order names took, whatever has gone back since.
 *
 * From the payment's own row on the ledger, so a total an edit brought down
 * does not hide what was charged (#79). A paid order's only charge is never
 * taken as less than its total asks of it: one older than the ledger has no
 * such row, and there the total is all that is known. Beside other charges the
 * row is exact, and with no row it is what they leave of the money received.
 */
function ownChargeMinor(
  order: ChargedOrder,
  hand: MoneyByHand,
  ledger: { recordedMinor: number; othersMinor: number },
): number {
  const { recordedMinor, othersMinor } = ledger;
  // The gateway only ever captured what neither the store credit nor a person
  // took (M29 T29.17c, #9: F-101).
  const byTotal = Math.max(
    0,
    order.totalCents -
      order.walletAppliedCents -
      hand.heldMinor -
      // What a person gave back of a charge was charged all the same.
      Math.max(0, hand.refundedMinor - hand.ofChargesMinor),
  );
  if (othersMinor > 0) {
    if (recordedMinor > 0) return recordedMinor;
    const received =
      order.paymentStatus === "PAID"
        ? Math.max(byTotal, order.paidCents - hand.heldMinor)
        : order.paidCents - hand.heldMinor;
    return Math.max(0, received - othersMinor);
  }
  if (order.paymentStatus === "PAID") return Math.max(byTotal, recordedMinor);
  if (recordedMinor > 0) return recordedMinor;
  // Its total counts a line nobody has paid for: what the edit wrote as paid.
  return wasSettled(order) ? Math.max(0, order.paidCents - hand.heldMinor) : byTotal;
}

/** What of the order's total is still sold and paid for: less what refunds took off the sale. */
async function saleLeftOf(
  order: Pick<HeldFigures, "id" | "totalCents" | "walletAppliedCents" | "refundedCents">,
  db: Prisma.TransactionClient,
): Promise<number> {
  const earlier = await db.orderRefundAttempt.aggregate({
    where: { orderId: order.id, outcome: { not: "FAILED" } },
    _sum: { pastTotalMinor: true },
  });
  const ofSaleBefore = order.refundedCents - (earlier._sum.pastTotalMinor ?? 0);
  return Math.max(0, order.totalCents - order.walletAppliedCents - ofSaleBefore);
}

/** What a settled order holds past its total, by hand and at the gateways together (#79). */
export async function heldPastTotal(
  order: ChargedOrder,
  heldMinor: number,
  db: Prisma.TransactionClient = prisma,
): Promise<number> {
  if (!wasSettled(order)) return 0;
  return Math.max(0, heldMinor - (await saleLeftOf(order, db)));
}

/** Whether the gateway that took a charge can be asked to give of it back. */
export const isRefundableCharge = (charge: GatewayCharge): boolean =>
  charge.heldMinor > 0 && providerSupportsRefund(charge.providerKey);

/**
 * How much of a refund gives back money held past the order's total (#79): of
 * no sale, so no part of the revenue figures. Asked under the order's lock,
 * before `refundedCents` moves.
 *
 * What is over goes back first, except for `ofSaleMinor`: a return's own money
 * is for the goods that came back, as its credit note says. No refund takes
 * more off the sale than the sale was.
 */
export async function pastTotalOf(
  order: Pick<HeldFigures, "id" | "totalCents" | "walletAppliedCents" | "refundedCents">,
  refund: { amountMinor: number; heldMinor: number; ofSaleMinor?: number },
  db: Prisma.TransactionClient,
): Promise<number> {
  const saleLeft = await saleLeftOf(order, db);
  const over = Math.max(0, refund.heldMinor - saleLeft);
  const { amountMinor, ofSaleMinor = 0 } = refund;
  return Math.max(0, amountMinor - saleLeft, Math.min(amountMinor - ofSaleMinor, over));
}

/** What accepted returns and a cancellation said is due back by hand, and has not gone back. */
export function dueByHandOf(events: readonly { type: string; metadata: unknown }[]): number {
  let due = 0;
  for (const event of events) {
    const amount = Number((event.metadata as { amountMinor?: unknown } | null)?.amountMinor ?? 0);
    if (event.type === "refund_due") due += amount;
    if (event.type === "payment_returned") due = Math.max(0, due - amount);
  }
  return due;
}
