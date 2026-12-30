import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { appendOrderEvent } from "../../repositories/order/order.repository.js";
import { notify } from "../notifications/notify.js";
import type { ResolvedOrderState } from "./workflow/types.js";

/**
 * A paid order without an invoice says so: on its own history, and to the people
 * who can put it right (F-135). A log line is read by neither the shop nor its
 * accountant. The message is returned, for the caller to send once it has
 * committed; an order is told of once.
 */
export async function sayNotInvoiced(
  order: { id: string; orderNumber: string },
  missing: readonly string[],
  db: Prisma.TransactionClient = prisma,
): Promise<() => Promise<unknown>> {
  await appendOrderEvent(
    order.id,
    {
      type: "invoice_not_issued",
      messageKey: "order.event.invoice_not_issued",
      metadata: { missing: [...missing] },
    },
    db,
  );
  return () =>
    notify(
      "order.invoice_not_issued.ops",
      { orderNumber: order.orderNumber, missing: missing.join(", ") },
      { dedupeKey: `order.invoice_not_issued.ops-${order.id}` },
    );
}

const NO_ISSUING_MOVE = "a move of the order workflow that issues the invoice";

/**
 * An order that has just finished as a sale and was never invoiced: no move it
 * took carried `effect.issue_invoice`. Which move does is the shop's to choose,
 * so a graph of its own can lead past it, and nothing else would ever say so.
 * One that has been told of already is left alone.
 */
export async function tellIfNeverInvoiced(
  order: { id: string; orderNumber: string; paidAt: Date | null },
  state: Pick<ResolvedOrderState, "isTerminal" | "category">,
): Promise<void> {
  if (!state.isTerminal || state.category !== "COMPLETED" || !order.paidAt) return;
  const issued = await prisma.legalDocument.count({
    where: { orderId: order.id, kind: "INVOICE" },
  });
  if (issued > 0) return;
  const told = await prisma.orderEvent.count({
    where: { orderId: order.id, type: "invoice_not_issued" },
  });
  if (told > 0) return;
  await (
    await sayNotInvoiced(order, [NO_ISSUING_MOVE])
  )();
}
