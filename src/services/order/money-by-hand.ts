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

/** What a gateway may still be asked to give back. */
export function gatewayRefundableMinor(
  order: { totalCents: number; walletAppliedCents: number; refundedCents: number },
  heldByHandMinor: number,
): number {
  // The gateway only ever captured what neither the store credit nor a person
  // took (M29 T29.17c, #9: F-101).
  return Math.max(
    0,
    order.totalCents - order.walletAppliedCents - order.refundedCents - heldByHandMinor,
  );
}
