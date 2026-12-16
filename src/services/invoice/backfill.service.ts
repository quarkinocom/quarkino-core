import { prisma } from "../../database/prisma.js";
import { INVOICE_SERIES_KEY } from "../numbering/numbering.service.js";
import { orderInclude } from "../../repositories/order/order.repository.js";
import type { OrderWithDetail } from "../../repositories/order/order.repository.js";
import {
  documentInsufficiency,
  issueInvoiceForOrder,
  parseStoredInvoiceNumber,
  type DocumentInsufficiency,
} from "./invoice.service.js";

/**
 * Backfilling stored invoices from history (M40 T40.2d).
 *
 * ## The rule this file is built around
 *
 * **A fabricated historical invoice is worse than a missing one.** It is a
 * document asserting facts nobody verified, it is immutable the moment it is
 * written, and there is no way to tell it from a real one afterwards. So an
 * order whose frozen snapshot cannot support a faithful document is REPORTED
 * with the missing fields named, and nothing is written for it.
 *
 * That case is not hypothetical. Orders placed before M29 T29.14 have
 * `netCents`/`taxCents` null on their lines by design — the schema comment says
 * so — and may carry no `rulesSnapshot` at all. Those are exactly the orders a
 * naive backfill would quietly invent figures for.
 *
 * ## Numbers are reused, never reallocated
 *
 * A historical invoice keeps the number it was issued with. It has been sent to
 * a customer and filed by their accountant; allocating a fresh one would
 * renumber a document that already exists in the world.
 *
 * ## Idempotent and resumable
 *
 * The unit of work is one order, and the record that it is done is the document
 * itself — so a run that dies halfway resumes by simply skipping what already
 * has one. There is no cursor to keep and nothing to reconcile if the process
 * is killed.
 */

export interface BackfillOptions {
  /** Report what would happen and write nothing. */
  dryRun?: boolean;
  /** Stop after this many orders — for a cautious first pass. */
  limit?: number;
  /** How many orders to load at a time. */
  batchSize?: number;
}

export interface BackfillResult {
  /** Orders considered. */
  scanned: number;
  /** Orders that already had a stored document. */
  skipped: number;
  /** Documents written (or that would be, on a dry run). */
  issued: number;
  /** Orders whose snapshot cannot support a document, with the fields named. */
  insufficient: DocumentInsufficiency[];
  /** Orders whose stored number does not parse, so it cannot be reused. */
  unparseable: { orderId: string; orderNumber: string; invoiceNumber: string }[];
  dryRun: boolean;
}

/**
 * Whether this order should get a backfilled document, and why not if it should
 * not. Pure, so the dry run and the real run cannot disagree about the answer.
 */
export function backfillVerdict(
  order: OrderWithDetail,
):
  | { action: "issue"; number: { periodKey: string; number: number; formatted: string } }
  | { action: "insufficient"; report: DocumentInsufficiency }
  | { action: "unparseable" } {
  const insufficiency = documentInsufficiency(order);
  if (insufficiency) return { action: "insufficient", report: insufficiency };

  const parsed = order.invoiceNumber ? parseStoredInvoiceNumber(order.invoiceNumber) : null;
  if (!parsed) return { action: "unparseable" };
  return { action: "issue", number: parsed };
}

/**
 * Walks every order that carries an invoice number and has no stored document.
 *
 * A dry run reports exactly what the real run would do, because both ask
 * `backfillVerdict` — the two cannot drift into disagreeing.
 */
export async function backfillInvoices(options: BackfillOptions = {}): Promise<BackfillResult> {
  const batchSize = options.batchSize ?? 100;
  const result: BackfillResult = {
    scanned: 0,
    skipped: 0,
    issued: 0,
    insufficient: [],
    unparseable: [],
    dryRun: options.dryRun === true,
  };

  let cursor: string | undefined;
  for (;;) {
    if (options.limit !== undefined && result.scanned >= options.limit) break;
    const take =
      options.limit === undefined ? batchSize : Math.min(batchSize, options.limit - result.scanned);
    if (take <= 0) break;

    const orders = await prisma.order.findMany({
      where: { invoiceNumber: { not: null } },
      include: orderInclude,
      orderBy: { id: "asc" },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (orders.length === 0) break;
    cursor = orders[orders.length - 1]?.id;

    for (const order of orders) {
      result.scanned += 1;

      // Resumability, and it needs no state of its own: the document IS the
      // record that this order is done.
      const existing = await prisma.legalDocument.count({
        where: { orderId: order.id, kind: "INVOICE" },
      });
      if (existing > 0) {
        result.skipped += 1;
        continue;
      }

      const verdict = backfillVerdict(order);
      if (verdict.action === "insufficient") {
        result.insufficient.push(verdict.report);
        continue;
      }
      if (verdict.action === "unparseable") {
        result.unparseable.push({
          orderId: order.id,
          orderNumber: order.orderNumber,
          invoiceNumber: order.invoiceNumber ?? "",
        });
        continue;
      }

      result.issued += 1;
      if (result.dryRun) continue;

      await prisma.$transaction((tx) =>
        issueInvoiceForOrder(tx, order, {
          // Dated from the ORDER, never from the day the migration ran. A
          // document stamped with the backfill's date would claim a supply
          // happened on a day nothing happened.
          at: order.paidAt ?? order.createdAt,
          effectiveAt: order.effectiveAt ?? order.paidAt ?? order.createdAt,
          reuseNumber: { seriesKey: INVOICE_SERIES_KEY, ...verdict.number },
        }),
      );
    }

    if (orders.length < take) break;
  }

  return result;
}
