import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";

/**
 * Money on an order that no gateway can give back (#9: F-101): what an
 * operator recorded (cash, a transfer, a card machine), and a receipt an
 * operator confirmed. A person took it, so a person returns it, and the order
 * may say it was refunded only when that is on the ledger.
 */

/** The provider of a transfer with a receipt. Its `refund` moves nothing. */
const RECEIPT_PROVIDER_KEY = "offline";

/** How the refund attempt of a return by hand is told from a gateway's. */
export const RETURN_BY_HAND_REF = "by-hand:";

export interface MoneyByHand {
  /** Received by hand and not given back. */
  heldMinor: number;
  /** Given back by hand from a settled order, and so inside `refundedCents`. */
  refundedMinor: number;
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
  };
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
  if (inMinor > 0) return Math.max(0, inMinor - outMinor - byGateway);
  if (order.paidCents > 0) return order.paidCents;
  if (order.paymentStatus !== "PAID" || !order.paymentIntentId) return 0;
  return Math.max(0, order.totalCents - order.walletAppliedCents - byGateway);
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
 * What the order's gateway charge took in all, whatever has gone back since.
 *
 * From the payment's own row on the ledger, so a total an edit brought down
 * does not hide what was charged (#79). A paid order's charge is never taken as
 * less than its total asks of it: one older than the ledger has no such row,
 * and there the total is all that is known.
 */
export async function gatewayChargedMinor(
  order: HeldFigures & { paidAt: Date | null },
  hand: MoneyByHand,
  db: Prisma.TransactionClient = prisma,
): Promise<number> {
  if (!order.paymentIntentId) return 0;
  // The gateway only ever captured what neither the store credit nor a person
  // took (M29 T29.17c, #9: F-101).
  const byTotal = Math.max(
    0,
    order.totalCents - order.walletAppliedCents - hand.heldMinor - hand.refundedMinor,
  );
  const { inMinor } = await ledgerOf(
    order.id,
    { providerRef: order.paymentIntentId, providerKey: { not: RECEIPT_PROVIDER_KEY } },
    db,
  );
  if (order.paymentStatus === "PAID") return Math.max(byTotal, inMinor);
  if (inMinor > 0) return inMinor;
  // Its total counts a line nobody has paid for: what the edit wrote as paid.
  return wasSettled(order) ? Math.max(0, order.paidCents - hand.heldMinor) : byTotal;
}

/** What the gateway holds now, and so may still be asked to give back. */
export async function gatewayHeldMinor(
  order: HeldFigures & { paidAt: Date | null },
  hand: MoneyByHand,
  db: Prisma.TransactionClient = prisma,
): Promise<number> {
  const back = Math.max(0, order.refundedCents - hand.refundedMinor);
  return Math.max(0, (await gatewayChargedMinor(order, hand, db)) - back);
}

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
  const earlier = await db.orderRefundAttempt.aggregate({
    where: { orderId: order.id, outcome: { not: "FAILED" } },
    _sum: { pastTotalMinor: true },
  });
  const ofSaleBefore = order.refundedCents - (earlier._sum.pastTotalMinor ?? 0);
  const saleLeft = Math.max(0, order.totalCents - order.walletAppliedCents - ofSaleBefore);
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
