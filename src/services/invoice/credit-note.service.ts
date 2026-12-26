import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { allocateNumber, CREDIT_NOTE_SERIES_KEY } from "../numbering/numbering.service.js";
import type { TaxComponentAmount } from "../commerce/tax/compute.js";
import { CURRENT_HASH_VERSION, hashDocument } from "./document-hash.js";
import {
  allocateCreditByAmount,
  allocateCreditByLines,
  type CreditAllocation,
  type CreditableLine,
} from "./credit-allocation.js";

/**
 * Issuing a credit note (M40 T40.3a, T40.3c).
 *
 * ## One issuing point, and it is this file
 *
 * Every money-returning path — a claim finalising, an operator refund, a
 * cancellation after invoicing, a wallet refund — calls `issueCreditNote`. None
 * of them writes its own note. The alternative is a rule enforced by remembering
 * ("each caller must issue one"), which rots the moment somebody adds a fifth
 * path, and the symptom is books that stop balancing months later.
 *
 * ## The bound is in the database, not here
 *
 * `Σcredits ≤ invoice.grossMinor` is enforced by a trigger that locks the parent
 * invoice row. Two concurrent refunds each reading the current total and each
 * deciding there is room is exactly how an application-level check is defeated —
 * it is the same defect `Order.refundedCents` has today. The check below is a
 * courtesy that produces a keyed error before a provider is called; the
 * constraint is what makes the invariant true.
 *
 * ## A credit note is the same table (D40.1)
 *
 * `kind = CREDIT_NOTE` with `reversesDocumentId` required by a check
 * constraint. It gets the same numbering mechanism, the same immutability
 * triggers and the same content hash as the invoice — which is the whole
 * argument for one table: two tables would mean two implementations of "the
 * number is assigned once and never reused".
 */

/** What to credit: an amount spread across the invoice, or named lines. */
export type CreditSelection =
  | { by: "amount"; grossMinor: number }
  | { by: "lines"; lines: readonly { lineId: string; grossMinor?: number }[] }
  /** The whole remaining balance of the invoice. */
  | { by: "remainder" };

export interface IssueCreditNoteInput {
  invoiceId: string;
  selection: CreditSelection;
  /**
   * The idempotency key of the REFUND this note accompanies.
   *
   * A replayed effect must issue one note, not a second identical one, and the
   * refund is what identifies "the same credit" — not the amount, which two
   * genuinely different partial refunds may share. Stored as the payment
   * reference so a replay finds the note that already exists.
   */
  refundReference: string;
  at?: Date;
  reasonKey?: string | null;
  reasonNote?: string | null;
}

/** What was issued, or the note that already existed for this refund. */
export interface IssuedCreditNote {
  id: string;
  documentNumber: string;
  grossMinor: number;
  netMinor: number;
  taxMinor: number;
  /** True when a replay found the note rather than writing one. */
  alreadyIssued: boolean;
}

const invoiceForCredit = {
  id: true,
  kind: true,
  currency: true,
  netMinor: true,
  taxMinor: true,
  grossMinor: true,
  taxBreakdown: true,
  jurisdictions: true,
  reverseCharge: true,
  taxNoteKey: true,
  effectiveAt: true,
  orderId: true,
  sellerLegalName: true,
  sellerVatNumber: true,
  sellerRegistrationNumber: true,
  sellerAddress: true,
  sellerPostalCode: true,
  sellerCity: true,
  sellerCountryCode: true,
  sellerPhone: true,
  sellerGoverningLaw: true,
  buyerName: true,
  buyerEmail: true,
  buyerPhone: true,
  buyerVatNumber: true,
  buyerAddress: true,
  buyerPostalCode: true,
  buyerCity: true,
  buyerCountryCode: true,
  lines: {
    select: {
      id: true,
      sortOrder: true,
      title: true,
      reference: true,
      quantity: true,
      unit: true,
      unitPriceMinor: true,
      netMinor: true,
      taxMinor: true,
      grossMinor: true,
      taxClassKey: true,
      taxPercentBasis: true,
      kind: true,
    },
    orderBy: { sortOrder: "asc" },
  },
} satisfies Prisma.LegalDocumentSelect;

function readBreakdown(raw: unknown): TaxComponentAmount[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is TaxComponentAmount =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as TaxComponentAmount).key === "string" &&
      typeof (item as TaxComponentAmount).amountMinor === "number",
  );
}

/** What has already been credited against an invoice, in total and per line. */
export async function creditedSoFar(
  tx: Prisma.TransactionClient,
  invoiceId: string,
): Promise<{ totalGrossMinor: number; byLineId: Map<string, number> }> {
  const notes = await tx.legalDocument.findMany({
    where: { reversesDocumentId: invoiceId, kind: "CREDIT_NOTE" },
    select: {
      grossMinor: true,
      lines: { select: { reversesLineId: true, grossMinor: true } },
    },
  });
  const byLineId = new Map<string, number>();
  let totalGrossMinor = 0;
  for (const note of notes) {
    totalGrossMinor += note.grossMinor;
    for (const line of note.lines) {
      if (!line.reversesLineId) continue;
      byLineId.set(line.reversesLineId, (byLineId.get(line.reversesLineId) ?? 0) + line.grossMinor);
    }
  }
  return { totalGrossMinor, byLineId };
}

/** What is still creditable against an invoice, in minor units. */
export async function remainingCreditable(invoiceId: string): Promise<number> {
  const invoice = await prisma.legalDocument.findUnique({
    where: { id: invoiceId },
    select: { grossMinor: true, kind: true },
  });
  if (!invoice || invoice.kind !== "INVOICE") {
    throw new NotFoundError({ messageKey: "invoice.document_not_found" });
  }
  const { totalGrossMinor } = await creditedSoFar(prisma, invoiceId);
  return Math.max(0, invoice.grossMinor - totalGrossMinor);
}

/**
 * Issues one credit note against an invoice, inside the caller's transaction.
 *
 * Idempotent per REFUND: a replayed effect finds the note already issued and
 * returns it rather than writing a second. Every caller passes the refund's own
 * reference, which is what identifies "the same credit" — the amount does not,
 * because two genuinely different partial refunds may be for the same figure.
 */
export async function issueCreditNote(
  tx: Prisma.TransactionClient,
  input: IssueCreditNoteInput,
): Promise<IssuedCreditNote> {
  const reference = input.refundReference.trim();
  if (!reference) {
    throw new ValidationError({ refundReference: "invoice.credit_reference_required" });
  }

  // The replay check. It is a check-then-write and it is allowed to be, because
  // the DATABASE has the last word: a partial unique index on
  // `(reverses_document_id, payment_reference)` refuses the second write if two
  // replays race past this.
  const existing = await tx.legalDocument.findFirst({
    where: {
      kind: "CREDIT_NOTE",
      reversesDocumentId: input.invoiceId,
      paymentReference: reference,
    },
    select: { id: true, documentNumber: true, grossMinor: true, netMinor: true, taxMinor: true },
  });
  if (existing) return { ...existing, alreadyIssued: true };

  const invoice = await tx.legalDocument.findUnique({
    where: { id: input.invoiceId },
    select: invoiceForCredit,
  });
  if (!invoice || invoice.kind !== "INVOICE") {
    throw new NotFoundError({ messageKey: "invoice.document_not_found" });
  }

  const { totalGrossMinor, byLineId } = await creditedSoFar(tx, invoice.id);
  const currency = { code: invoice.currency, minorUnit: 2 };
  const creditable: CreditableLine[] = invoice.lines.map((line) => ({
    id: line.id,
    sortOrder: line.sortOrder,
    netMinor: line.netMinor,
    taxMinor: line.taxMinor,
    grossMinor: line.grossMinor,
    alreadyCreditedGrossMinor: byLineId.get(line.id) ?? 0,
    taxPercentBasis: line.taxPercentBasis,
  }));
  const parent = { currency, breakdown: readBreakdown(invoice.taxBreakdown) };

  const remaining = Math.max(0, invoice.grossMinor - totalGrossMinor);

  let allocation: CreditAllocation;
  if (input.selection.by === "lines") {
    allocation = allocateCreditByLines(parent, creditable, input.selection.lines);
  } else if (input.selection.by === "remainder") {
    // "Whatever is left" — asking for the remainder can never exceed it.
    allocation = allocateCreditByAmount(parent, creditable, remaining);
  } else {
    // A NAMED amount larger than what is left is REFUSED, not quietly reduced
    // (T40.3c AC3). The allocator clamps, because clamping is the right
    // contract for a pure allocator serving `remainder` — but a caller who asks
    // to return €80 and is silently given €42 believes €80 went back, and the
    // books and the customer then disagree about a figure nobody chose.
    //
    // This is also what makes the concurrency below deterministic in OUTCOME
    // rather than in timing: a second refund that would exceed the invoice is
    // refused here when it reads a fresh total, and by the database trigger
    // when it reads a stale one. Either interleaving, one refusal.
    if (input.selection.grossMinor > remaining) {
      // Two refusals, because they are two different situations for whoever
      // reads them: an invoice with NOTHING left says so plainly, and one with
      // something left names the figure so the caller can ask for it.
      throw new ConflictError(
        remaining === 0
          ? { messageKey: "invoice.nothing_left_to_credit", params: { document: input.invoiceId } }
          : {
              messageKey: "invoice.credit_exceeds_invoice",
              params: { remaining: String(remaining) },
            },
      );
    }
    allocation = allocateCreditByAmount(parent, creditable, input.selection.grossMinor);
  }

  if (allocation.grossMinor <= 0) {
    // Refused BEFORE any money moves (T40.3c AC3), with a key the storefront can
    // render. A refund that would exceed the invoice is a business error, not a
    // constraint violation somebody reads out of a stack trace.
    throw new ConflictError({
      messageKey: "invoice.nothing_left_to_credit",
      params: { document: input.invoiceId },
    });
  }

  const issuedAt = input.at ?? new Date();
  const allocatedNumber = await allocateNumber(tx, CREDIT_NOTE_SERIES_KEY, issuedAt);

  const lineById = new Map(invoice.lines.map((line) => [line.id, line]));
  const lines = allocation.lines.map((credited, index) => {
    const source = lineById.get(credited.lineId)!;
    return {
      sortOrder: index,
      title: source.title,
      reference: source.reference,
      // The quantity a partial credit reverses is not a whole piece, and
      // pretending otherwise would put "1" on a note crediting a third of a
      // line. The AMOUNT is the credit; the quantity is carried only when the
      // line is credited in full.
      quantity: credited.grossMinor === source.grossMinor ? source.quantity : 0,
      unit: source.unit,
      unitPriceMinor: source.unitPriceMinor,
      discountMinor: 0,
      netMinor: credited.netMinor,
      taxMinor: credited.taxMinor,
      grossMinor: credited.grossMinor,
      taxClassKey: source.taxClassKey,
      taxPercentBasis: source.taxPercentBasis,
      kind: source.kind,
      reversesLineId: source.id,
    };
  });

  const documentFields = {
    kind: "CREDIT_NOTE" as const,
    documentNumber: allocatedNumber.formatted,
    periodKey: allocatedNumber.periodKey,
    number: allocatedNumber.number,
    issuedAt,
    // A credit note issued in a later period than its invoice belongs to ITS
    // OWN period — the correct fiscal treatment, and the one a naive
    // implementation gets wrong by inheriting the parent's date (T40.3d AC2).
    effectiveAt: issuedAt,
    documentedAt: issuedAt,
    dueAt: issuedAt,
    paymentTermDays: 0,
    // The counterparties are copied from the parent rather than re-read: a note
    // amending an invoice must name the same two parties the invoice named,
    // even if the seller has since moved and the buyer has since been erased.
    sellerLegalName: invoice.sellerLegalName,
    sellerVatNumber: invoice.sellerVatNumber,
    sellerRegistrationNumber: invoice.sellerRegistrationNumber,
    sellerAddress: invoice.sellerAddress,
    sellerPostalCode: invoice.sellerPostalCode,
    sellerCity: invoice.sellerCity,
    sellerCountryCode: invoice.sellerCountryCode,
    sellerPhone: invoice.sellerPhone,
    sellerGoverningLaw: invoice.sellerGoverningLaw,
    buyerName: invoice.buyerName,
    buyerEmail: invoice.buyerEmail,
    buyerPhone: invoice.buyerPhone,
    buyerVatNumber: invoice.buyerVatNumber,
    buyerAddress: invoice.buyerAddress,
    buyerPostalCode: invoice.buyerPostalCode,
    buyerCity: invoice.buyerCity,
    buyerCountryCode: invoice.buyerCountryCode,
    currency: invoice.currency,
    netMinor: allocation.netMinor,
    taxMinor: allocation.taxMinor,
    grossMinor: allocation.grossMinor,
    discountMinor: 0,
    shippingMinor: 0,
    taxBreakdown: allocation.breakdown,
    // The same treatment the invoice carried: a credit note against a
    // reverse-charge supply is itself reverse-charged, and carries the same
    // statutory note (T40.3b AC4).
    jurisdictions: invoice.jurisdictions,
    reverseCharge: invoice.reverseCharge,
    taxNoteKey: invoice.taxNoteKey,
    reversesDocumentId: invoice.id,
    reasonKey: input.reasonKey ?? null,
    reasonNote: input.reasonNote ?? null,
    paymentReference: reference,
  };

  const contentHash = hashDocument(documentFields, lines, CURRENT_HASH_VERSION);

  const created = await tx.legalDocument.create({
    data: {
      ...documentFields,
      taxBreakdown: documentFields.taxBreakdown as unknown as Prisma.InputJsonValue,
      jurisdictions: documentFields.jurisdictions as Prisma.InputJsonValue,
      seriesId: allocatedNumber.seriesId,
      orderId: invoice.orderId,
      contentHash,
      hashVersion: CURRENT_HASH_VERSION,
      lines: { create: lines },
    },
    select: { id: true, documentNumber: true, grossMinor: true, netMinor: true, taxMinor: true },
  });
  return { ...created, alreadyIssued: false };
}

/** Every credit note against an invoice, oldest first. */
export function listCreditNotes(invoiceId: string) {
  return prisma.legalDocument.findMany({
    where: { kind: "CREDIT_NOTE", reversesDocumentId: invoiceId },
    include: { lines: { orderBy: { sortOrder: "asc" } } },
    orderBy: { issuedAt: "asc" },
  });
}
