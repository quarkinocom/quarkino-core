import type { Prisma } from "../../generated/prisma/client.js";
import { walletApi } from "../../modules/wallet/public/index.js";

/** The kind every return of an order's store credit is written with. */
export const STORE_CREDIT_REFUND_KIND = "order_refund";

/**
 * The store credit an order took and has not given back (#59).
 *
 * A claim returns its share and a reversal returns the rest. Each used to look
 * at what the order took and not at the other, so an order reversed after a
 * claim gave the claim's share back twice. Both read this, holding the order's
 * row, so the two together never return more than was spent.
 */
export async function storeCreditLeft(
  tx: Prisma.TransactionClient,
  order: { id: string; walletAppliedCents: number },
  /** The caller's own key: a replay does not count its first run against itself. */
  exceptKey?: string,
): Promise<number> {
  await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${order.id} FOR UPDATE`;
  const returned = await walletApi.creditedForInTx(tx, {
    reference: { type: "order", id: order.id },
    kind: STORE_CREDIT_REFUND_KIND,
    ...(exceptKey ? { exceptKey } : {}),
  });
  return Math.max(0, order.walletAppliedCents - returned);
}
