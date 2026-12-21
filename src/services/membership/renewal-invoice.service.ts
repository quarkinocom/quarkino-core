import { prisma } from "../../database/prisma.js";
import { NotFoundError } from "../../utils/app-error.js";
import { documentPdf, type MyDocumentPdfResult } from "../order/order-invoice.service.js";

/**
 * The invoice of one of the caller's own renewals, as the branded PDF (F-159).
 *
 * A renewal has no order, and the document routes hang off an order, so the
 * member could see an invoice number and not open the invoice. The lookup goes
 * through the subscription's owner and nothing else: another account's
 * membership, a cycle that does not exist, a cycle not yet paid and one paid
 * by an order (which has its invoice under the order) are one and the same 404.
 */
export async function getMyRenewalInvoicePdf(
  userId: string,
  subscriptionId: string,
  cycleNumber: number,
  locale: string,
): Promise<MyDocumentPdfResult> {
  const cycle = await prisma.subscriptionCycle.findFirst({
    where: { subscriptionId, cycleNumber, subscription: { userId } },
    select: { document: { select: { id: true, documentNumber: true } } },
  });
  if (!cycle?.document) throw new NotFoundError({ messageKey: "invoice.document_not_found" });
  return documentPdf(cycle.document, locale);
}
