import { prisma } from "../../database/prisma.js";
import { formatAmountForMessage } from "../currency/format-amount.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { notify } from "../notifications/notify.js";

/**
 * Invoices that are past due, and telling people about them (M40 T40.2f).
 *
 * ## What "unpaid" means, and why it is not a column
 *
 * A fiscal document is IMMUTABLE, so it cannot carry a payment flag — there is
 * nowhere to write one. Whether an invoice has been settled is a fact about the
 * ORDER, and it is read from there: `paymentStatus` and `refundedCents`. That is
 * not a workaround; it is the correct separation. The document says what was
 * owed and the order says what happened about it.
 *
 * ## The overdue notification fires once
 *
 * The sweep runs every hour and tells each invoice's buyer once: a row in
 * `invoice_overdue_notices` says it was done. A table and not a column, for the
 * same reason as above: there is no column to write. An invoice that fell due
 * before the sweep was scheduled has its row from the migration.
 */

export interface OutstandingInvoice {
  id: string;
  documentNumber: string;
  orderNumber: string | null;
  buyerName: string | null;
  buyerEmail: string | null;
  /** Where the invoice names a phone: a buyer with no email is reached there (#356). */
  buyerPhone: string | null;
  currency: string;
  grossMinor: number;
  issuedAt: Date;
  dueAt: Date;
  /** How many whole days past due, at the moment the report was run. */
  ageDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Every invoice that is past its due date and whose order has not settled.
 *
 * A document whose order was paid, refunded in full, or cancelled is not
 * outstanding — and none of those is a property the document itself can carry.
 */
export async function listOutstandingInvoices(
  asOf: Date = new Date(),
  /** The ones whose buyer has not been told, for the sweep. */
  options: { untoldOnly?: boolean } = {},
): Promise<OutstandingInvoice[]> {
  const rows = await prisma.legalDocument.findMany({
    where: {
      kind: "INVOICE",
      dueAt: { lt: asOf },
      // An order that never settled. `PAID` and `REFUNDED` are both closed as
      // far as "is anybody still owing us this" goes.
      // Nor is anything owed for an order that was cancelled before it was paid.
      order: { paymentStatus: { notIn: ["PAID", "REFUNDED"] }, cancelledAt: null },
      ...(options.untoldOnly ? { overdueNotice: null } : {}),
    },
    select: {
      id: true,
      documentNumber: true,
      buyerName: true,
      buyerEmail: true,
      buyerPhone: true,
      currency: true,
      grossMinor: true,
      issuedAt: true,
      dueAt: true,
      order: { select: { orderNumber: true } },
    },
    // Oldest debt first: the one at risk is the one that has been owing longest.
    orderBy: { dueAt: "asc" },
  });

  return rows.map((row) => ({
    id: row.id,
    documentNumber: row.documentNumber,
    orderNumber: row.order?.orderNumber ?? null,
    buyerName: row.buyerName,
    buyerEmail: row.buyerEmail,
    buyerPhone: row.buyerPhone,
    currency: row.currency,
    grossMinor: row.grossMinor,
    issuedAt: row.issuedAt,
    dueAt: row.dueAt,
    ageDays: Math.floor((asOf.getTime() - row.dueAt.getTime()) / DAY_MS),
  }));
}

export interface OverdueSweepResult {
  checked: number;
  notified: number;
}

/**
 * Tells each overdue invoice's buyer, once.
 *
 * An invoice whose terms were immediate is deliberately NOT swept: `dueAt`
 * equals `issuedAt` on those, so every unpaid storefront order would become an
 * overdue notice the instant it was issued. Reminding somebody about a payment
 * that was never on terms is a different feature — dunning — and it is not this
 * one.
 *
 * By email where the invoice has one, and by text only where it has a phone
 * alone (#356): one reminder, and a shop that turns the text on does not write
 * a second time to everybody it has already emailed.
 */
export async function sweepOverdueInvoices(asOf: Date = new Date()): Promise<OverdueSweepResult> {
  const outstanding = await listOutstandingInvoices(asOf, { untoldOnly: true });
  const onTerms = outstanding.filter(
    (invoice) => invoice.dueAt.getTime() > invoice.issuedAt.getTime(),
  );

  let notified = 0;
  for (const invoice of onTerms) {
    const contact = contactAddressOf({ email: invoice.buyerEmail, phone: invoice.buyerPhone });
    if (!contact) continue;
    const outcome = await notify(
      "invoice.overdue",
      {
        documentNumber: invoice.documentNumber,
        orderNumber: invoice.orderNumber ?? "",
        formattedTotal: await formatAmountForMessage(invoice.grossMinor, invoice.currency),
        dueDate: invoice.dueAt.toISOString().slice(0, 10),
        ageDays: String(invoice.ageDays),
      },
      {
        user: contact,
        // A phone with no text route leaves no row, or the hourly sweep would add one each time.
        addressesByKind: true,
        // For a sweep that stopped between the message and the row below, and
        // for two that run at once: the delivery is not written twice.
        dedupeKey: `invoice.overdue-${invoice.id}`,
      },
    );
    // What failed is asked again by the next sweep; the key writes only what is missing.
    if (outcome.failed > 0 || outcome.notEnqueued > 0) continue;
    // Also where every route is off and nothing went out: switching one on later
    // starts with what falls due from then on, and not with a backlog.
    await prisma.invoiceOverdueNotice.createMany({
      data: [{ documentId: invoice.id }],
      skipDuplicates: true,
    });
    notified += 1;
  }

  return { checked: outstanding.length, notified };
}
