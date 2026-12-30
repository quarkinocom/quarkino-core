import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { logger } from "../../lib/logger.js";
import {
  allocateNumber,
  INVOICE_SERIES_KEY,
  raiseSeriesFloor,
} from "../numbering/numbering.service.js";
import { resolvePaymentTermDays } from "../commerce/commerce-settings.js";
import { getSellerIdentity } from "../settings/legal-settings.js";
import {
  currencyFromSnapshot,
  isReverseCharge,
  jurisdictionsFromSnapshot,
  readOrderRulesSnapshot,
  readTaxBreakdown,
  taxNoteKeyFromSnapshot,
} from "../order/order-rules-snapshot.js";
import type { OrderWithDetail } from "../../repositories/order/order.repository.js";
import { CURRENT_HASH_VERSION, hashDocument } from "./document-hash.js";

/**
 * Issuing a fiscal document (M40 T40.2a).
 *
 * ## What changes, in one sentence
 *
 * The invoice stops being something the code COMPUTES on every request and
 * becomes something the database STORED once. `order-invoice.service.ts`
 * assembled an `InvoiceDTO` from the order plus `getLegalEntity()` at read time,
 * which means editing that file rewrote every historical invoice, and moving the
 * company's registered address rewrote them again.
 *
 * ## The snapshot discipline underneath is already good
 *
 * `rulesSnapshot`, `taxSnapshot`, `taxBreakdown` and the per-line
 * `netCents`/`taxCents`/`taxClassKey` were frozen at order time by M29 T29.14.
 * That is what makes this task tractable at all: the numbers are already right,
 * and what was missing was the ARTEFACT. So the seller identity is read once
 * here, at issue, and stored as values — never read again to render.
 *
 * ## Nothing here reads live rules
 *
 * The one live read is `getSellerIdentity()`, and it happens exactly once, at
 * the moment of issue, because that IS the fact the document records: who the
 * seller was when the document was issued. Everything else comes from the
 * order's own frozen snapshot.
 */

/** What an issue needs beyond the order itself. */
export interface IssueInvoiceOptions {
  /**
   * When the document is issued. Defaults to now; the backfill (T40.2d) passes
   * the historical date so a reconstructed document is not stamped with the day
   * the migration ran.
   */
  at?: Date;
  /**
   * When the supply happened, where that differs from the issue date
   * (Art. 226(7)). Defaults to the order's `effectiveAt`, then its `paidAt`.
   */
  effectiveAt?: Date;
  /** Payment terms in days from issue; 0 is immediate, which is today's behaviour. */
  paymentTermDays?: number;
  /**
   * Reuse a number this order ALREADY carries, instead of allocating one.
   *
   * The backfill's path, and the reason T40.4c AC1 holds: a historical invoice
   * keeps the number it was issued with. Allocating a fresh one would renumber
   * a document that has already been sent to a customer and filed by their
   * accountant, which is never acceptable.
   */
  reuseNumber?: { seriesKey: string; periodKey: string; number: number; formatted: string };
}

/**
 * Splits a stored `INV-2026-000123` into the parts a document records.
 *
 * Returns null for anything that does not match the seeded format. Deliberately
 * strict: a number nobody can parse is a number nobody should silently
 * reinterpret, and the backfill reports it rather than guessing at it.
 */
export function parseStoredInvoiceNumber(
  value: string,
): { periodKey: string; number: number; formatted: string } | null {
  const match = /^INV-(\d{4})-(\d+)$/.exec(value.trim());
  if (!match) return null;
  return { periodKey: match[1]!, number: Number(match[2]), formatted: value.trim() };
}

/** Why an order's frozen snapshot cannot support a faithful document. */
export interface DocumentInsufficiency {
  orderId: string;
  orderNumber: string;
  /** The fields that are missing, named so the report is actionable. */
  missing: string[];
}

/**
 * Whether this order can produce a faithful document, and what is missing if not.
 *
 * Used by the backfill (T40.2d) to REPORT rather than approximate. A fabricated
 * historical invoice is worse than a missing one: it is a document asserting
 * facts nobody verified, and it is immutable the moment it is written.
 *
 * Orders placed before M29 T29.14 have null `netCents`/`taxCents` on their lines
 * by design — the schema comment says so — and no `rulesSnapshot` at all. Those
 * are exactly the orders a naive backfill would quietly invent figures for.
 */
export function documentInsufficiency(order: OrderWithDetail): DocumentInsufficiency | null {
  const missing: string[] = [];
  const snapshot = readOrderRulesSnapshot(order.rulesSnapshot);
  if (!snapshot) missing.push("rulesSnapshot");
  if (!order.paidAt) missing.push("paidAt");
  if (order.lines.length === 0) missing.push("lines");
  for (const line of order.lines) {
    // Per LINE, and named per line: "some line is missing its split" is not a
    // report anybody can act on.
    if (line.netCents === null) missing.push(`lines[${line.id}].netCents`);
    if (line.taxCents === null) missing.push(`lines[${line.id}].taxCents`);
  }
  if (missing.length === 0) return null;
  return { orderId: order.id, orderNumber: order.orderNumber, missing };
}

/** The customer's display name, from the order's frozen address snapshot. */
function buyerFrom(order: OrderWithDetail): {
  name: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  countryCode: string | null;
} {
  const ship = (order.shipTo ?? {}) as Record<string, unknown>;
  const str = (value: unknown): string | null =>
    typeof value === "string" && value.trim() ? value : null;
  const name = [str(ship.firstName), str(ship.lastName)].filter(Boolean).join(" ").trim() || null;
  return {
    name,
    address: str(ship.address1),
    postalCode: str(ship.zip),
    city: str(ship.city),
    countryCode: str(ship.countryCode),
  };
}

/**
 * The buyer's VAT id, from the order's frozen tax reasoning.
 *
 * Mandatory on a reverse-charge supply (Art. 226(4)) and read from the SNAPSHOT
 * rather than from the customer's current tax profile, because a customer who
 * later corrects their VAT number must not silently correct a document that was
 * issued against the old one.
 */
function buyerVatNumber(order: OrderWithDetail): string | null {
  const snapshot = readOrderRulesSnapshot(order.rulesSnapshot);
  const validation = snapshot?.tax.buyer as { vatNumber?: string | null } | undefined;
  return validation?.vatNumber ?? null;
}

/**
 * The tax the line actually bore, in hundredths of a percent.
 *
 * Worked back from the line's own money rather than read from a rate, for the
 * same reason `effectiveRatePercent` does it on the DTO: a stored percentage is
 * wrong the moment a shop uses two components, and the ratio is right in every
 * case. Hundredths so 21.5% is exact — a float here is how a total stops
 * reconciling.
 */
function linePercentBasis(netCents: number, taxCents: number): number {
  if (netCents <= 0 || taxCents <= 0) return 0;
  return Math.round((taxCents / netCents) * 10000);
}

/** Resolves a reused number to the series row it belongs to, without allocating. */
async function reuseAllocation(
  tx: Prisma.TransactionClient,
  reuse: NonNullable<IssueInvoiceOptions["reuseNumber"]>,
): Promise<{
  seriesId: string;
  seriesKey: string;
  periodKey: string;
  number: number;
  formatted: string;
}> {
  const series = await tx.numberingSeries.findUnique({
    where: { key: reuse.seriesKey },
    select: { id: true, key: true },
  });
  if (!series) throw new NotFoundError({ messageKey: "numbering.series_not_found" });
  // The counter is NOT touched. A historical number is already spent; moving the
  // counter to it would be either a no-op or a step backwards, and T40.4c's
  // migration has already put the counter past all of history.
  return {
    seriesId: series.id,
    seriesKey: series.key,
    periodKey: reuse.periodKey,
    number: reuse.number,
    formatted: reuse.formatted,
  };
}

/**
 * Builds and stores the invoice for one order, inside the caller's transaction.
 *
 * Idempotent by construction rather than by a check-then-write: the unique index
 * on `(orderId, kind)` — expressed as a partial unique index in the migration —
 * is what makes a replayed effect issue nothing further. A check would lose the
 * race the replay creates.
 *
 * The number is allocated in THIS transaction (T40.4a), so a failure anywhere
 * below returns it rather than burning it.
 */
export async function issueInvoiceForOrder(
  tx: Prisma.TransactionClient,
  order: OrderWithDetail,
  options: IssueInvoiceOptions = {},
): Promise<{ id: string; documentNumber: string } | null> {
  // One invoice per order, whatever the replay (T40.2b AC1).
  const existing = await tx.legalDocument.findFirst({
    where: { orderId: order.id, kind: "INVOICE" },
    select: { id: true, documentNumber: true },
  });
  if (existing) return existing;

  const insufficiency = documentInsufficiency(order);
  if (insufficiency) {
    throw new ConflictError({
      messageKey: "invoice.snapshot_insufficient",
      params: { fields: insufficiency.missing.join(", ") },
    });
  }

  const snapshot = readOrderRulesSnapshot(order.rulesSnapshot);
  const currency = currencyFromSnapshot(snapshot, order.currency);
  const issuedAt = options.at ?? new Date();
  const effectiveAt = options.effectiveAt ?? order.effectiveAt ?? order.paidAt ?? issuedAt;
  // The ORDER's terms, then the instance default, then immediate. Resolved once
  // at issue and STORED on the document, never derived at read time — the due
  // date of a document is part of what it said (T40.2f AC1).
  const termDays =
    options.paymentTermDays !== undefined
      ? Math.max(0, Math.trunc(options.paymentTermDays))
      : await resolvePaymentTermDays(order.paymentTermDays);

  const reuseNumber = options.reuseNumber ?? (await heldNumber(tx, order));
  const buyer = buyerFrom(order);
  return createInvoiceDocument(tx, {
    orderId: order.id,
    issuedAt,
    effectiveAt,
    termDays,
    buyer: {
      name: buyer.name,
      email: order.email,
      phone: order.email ? null : order.phone,
      vatNumber: buyerVatNumber(order),
      address: buyer.address,
      postalCode: buyer.postalCode,
      city: buyer.city,
      countryCode: buyer.countryCode,
    },
    currency: currency.code,
    netMinor: order.netCents,
    taxMinor: order.vatCents,
    grossMinor: order.totalCents,
    discountMinor: order.discountCents,
    shippingMinor: order.shippingCents,
    taxBreakdown: readTaxBreakdown(order.taxBreakdown),
    jurisdictions: jurisdictionsFromSnapshot(snapshot),
    reverseCharge: isReverseCharge(snapshot),
    taxNoteKey: taxNoteKeyFromSnapshot(snapshot),
    paymentReference: order.paymentIntentId,
    lines: order.lines.map((line) => {
      const netMinor = line.netCents ?? 0;
      const taxMinor = line.taxCents ?? 0;
      return {
        title: line.title,
        reference: line.reference,
        quantity: line.quantity,
        unitPriceMinor: line.unitPriceCents,
        netMinor,
        taxMinor,
        taxClassKey: line.taxClassKey,
        kind: line.kind,
      };
    }),
    ...(reuseNumber ? { reuseNumber } : {}),
  });
}

/**
 * The number an order carries from before it was invoiced: a customer read its
 * invoice early, in a release where the read took one. They hold a paper with
 * it, so the invoice is issued under it and never under a second.
 *
 * Asked holding the series' row, which every allocation writes, so nobody takes
 * the number in between; and the counter is moved past it, or the series would
 * reach it later and could issue nothing more. That number came from another
 * counter (#872) and may already be on another order's invoice. Then it cannot
 * be this one's as well, and the invoice takes the series' next.
 */
async function heldNumber(
  tx: Prisma.TransactionClient,
  order: Pick<OrderWithDetail, "id" | "invoiceNumber">,
): Promise<IssueInvoiceOptions["reuseNumber"]> {
  const held = order.invoiceNumber ? parseStoredInvoiceNumber(order.invoiceNumber) : null;
  if (!held) return undefined;
  const [series] = await tx.$queryRaw<{ id: string; periodKey: string; currentValue: number }[]>`
    SELECT id, period_key AS "periodKey", current_value AS "currentValue"
      FROM numbering_series WHERE key = ${INVOICE_SERIES_KEY} FOR UPDATE`;
  if (!series) return undefined;
  const taken = await tx.legalDocument.count({
    where: {
      OR: [
        { documentNumber: held.formatted },
        { seriesId: series.id, periodKey: held.periodKey, number: held.number },
      ],
    },
  });
  if (taken > 0) {
    logger.warn(
      { orderId: order.id, invoiceNumber: held.formatted },
      "the invoice number this order carried is on another invoice; it is issued under a new one",
    );
    return undefined;
  }
  // A series counting a later period never comes back to this one.
  if (series.currentValue === 0 || series.periodKey === held.periodKey) {
    await raiseSeriesFloor(tx, INVOICE_SERIES_KEY, held.periodKey, held.number);
  }
  return { seriesKey: INVOICE_SERIES_KEY, ...held };
}

/** What an invoice states, whatever it was issued for. */
export interface InvoiceFacts {
  /** The order behind it, or null for a renewal cycle's invoice (F-159). */
  orderId: string | null;
  issuedAt: Date;
  effectiveAt: Date;
  termDays: number;
  buyer: {
    name: string | null;
    email: string | null;
    /** Named where there is no email to name (#68). */
    phone: string | null;
    vatNumber: string | null;
    address: string | null;
    postalCode: string | null;
    city: string | null;
    countryCode: string | null;
  };
  currency: string;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  discountMinor: number;
  shippingMinor: number;
  taxBreakdown: ReturnType<typeof readTaxBreakdown>;
  jurisdictions: ReturnType<typeof jurisdictionsFromSnapshot>;
  reverseCharge: boolean;
  taxNoteKey: string | null;
  paymentReference: string | null;
  lines: {
    title: string;
    reference: string | null;
    quantity: number;
    unitPriceMinor: number;
    netMinor: number;
    taxMinor: number;
    taxClassKey: string | null;
    kind: string;
  }[];
  reuseNumber?: IssueInvoiceOptions["reuseNumber"];
}

/**
 * The part of issuing an invoice that does not depend on what it is for: the
 * seller as it is now, the number, the content hash, the row (F-159).
 *
 * An order's invoice and a renewal cycle's invoice are one thing with two
 * origins, and one function writes both — a second copy would be a second place
 * for the numbering and the hash to drift. The document's fields are assembled
 * in the same order and the same shape as they always were, so the content hash
 * of an order's invoice is what it was.
 */
export async function createInvoiceDocument(
  tx: Prisma.TransactionClient,
  facts: InvoiceFacts,
): Promise<{ id: string; documentNumber: string }> {
  const dueAt = new Date(facts.issuedAt.getTime() + facts.termDays * 24 * 60 * 60 * 1000);
  const seller = await getSellerIdentity();
  const allocated = facts.reuseNumber
    ? await reuseAllocation(tx, facts.reuseNumber)
    : await allocateNumber(tx, INVOICE_SERIES_KEY, facts.issuedAt);

  const lines = facts.lines.map((line, index) => ({
    sortOrder: index,
    title: line.title,
    reference: line.reference,
    quantity: line.quantity,
    // The unit the quantity is counted in (Art. 226(6)). `piece` is the
    // instance-wide default every order line was counted in before M38's
    // units reached checkout; storing it rather than leaving it null keeps the
    // document self-describing.
    unit: "piece",
    unitPriceMinor: line.unitPriceMinor,
    discountMinor: 0,
    netMinor: line.netMinor,
    taxMinor: line.taxMinor,
    grossMinor: line.netMinor + line.taxMinor,
    taxClassKey: line.taxClassKey,
    taxPercentBasis: linePercentBasis(line.netMinor, line.taxMinor),
    kind: line.kind,
    reversesLineId: null,
  }));

  const documentFields = {
    kind: "INVOICE" as const,
    documentNumber: allocated.formatted,
    periodKey: allocated.periodKey,
    number: allocated.number,
    issuedAt: facts.issuedAt,
    effectiveAt: facts.effectiveAt,
    // "When it was posted to the books" — the same instant as the issue for an
    // automatic issue, and a distinct column so a backfill or a later manual
    // posting can say otherwise without moving the issue date.
    documentedAt: facts.issuedAt,
    dueAt,
    paymentTermDays: facts.termDays,
    sellerLegalName: seller.legalName,
    sellerVatNumber: seller.vatNumber,
    sellerRegistrationNumber: seller.registrationNumber,
    sellerAddress: seller.address,
    sellerPostalCode: seller.postalCode,
    sellerCity: seller.city,
    sellerCountryCode: seller.countryCode,
    sellerPhone: seller.phone,
    sellerGoverningLaw: seller.governingLaw,
    buyerName: facts.buyer.name,
    buyerEmail: facts.buyer.email,
    buyerPhone: facts.buyer.phone,
    buyerVatNumber: facts.buyer.vatNumber,
    buyerAddress: facts.buyer.address,
    buyerPostalCode: facts.buyer.postalCode,
    buyerCity: facts.buyer.city,
    buyerCountryCode: facts.buyer.countryCode,
    currency: facts.currency,
    netMinor: facts.netMinor,
    taxMinor: facts.taxMinor,
    grossMinor: facts.grossMinor,
    discountMinor: facts.discountMinor,
    shippingMinor: facts.shippingMinor,
    taxBreakdown: facts.taxBreakdown,
    jurisdictions: facts.jurisdictions,
    reverseCharge: facts.reverseCharge,
    taxNoteKey: facts.taxNoteKey,
    reversesDocumentId: null,
    reasonKey: null,
    reasonNote: null,
    paymentReference: facts.paymentReference,
  };

  const contentHash = hashDocument(documentFields, lines, CURRENT_HASH_VERSION);

  return tx.legalDocument.create({
    data: {
      ...documentFields,
      taxBreakdown: documentFields.taxBreakdown as unknown as Prisma.InputJsonValue,
      jurisdictions: documentFields.jurisdictions,
      seriesId: allocated.seriesId,
      orderId: facts.orderId,
      contentHash,
      hashVersion: CURRENT_HASH_VERSION,
      lines: { create: lines },
    },
    select: { id: true, documentNumber: true },
  });
}

/** A stored document with its lines, ordered as it prints. */
export const documentInclude = {
  lines: { orderBy: { sortOrder: "asc" } },
} satisfies Prisma.LegalDocumentInclude;

export type StoredDocument = Prisma.LegalDocumentGetPayload<{ include: typeof documentInclude }>;

export function findDocumentById(id: string): Promise<StoredDocument | null> {
  return prisma.legalDocument.findUnique({ where: { id }, include: documentInclude });
}

/** The invoice issued for an order, if one has been. */
export function findInvoiceForOrder(orderId: string): Promise<StoredDocument | null> {
  return prisma.legalDocument.findFirst({
    where: { orderId, kind: "INVOICE" },
    include: documentInclude,
  });
}

/** The number of the invoice issued for each of `orderIds`, by the order's id; one not invoiced is absent. */
export async function issuedInvoiceNumbersFor(
  orderIds: readonly string[],
): Promise<Map<string, string>> {
  const rows = await prisma.legalDocument.findMany({
    where: { orderId: { in: [...orderIds] }, kind: "INVOICE" },
    select: { orderId: true, documentNumber: true },
  });
  return new Map(rows.flatMap((row) => (row.orderId ? [[row.orderId, row.documentNumber]] : [])));
}

/**
 * Whether the order has been invoiced, so its amount is a figure somebody may
 * have filed. The issued document says so; it does not write its number on the
 * order, where only an invoice older than the documents has one (M40).
 */
export async function isInvoiced(
  order: { id: string; invoiceNumber: string | null },
  db: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  if (order.invoiceNumber) return true;
  return (await db.legalDocument.count({ where: { orderId: order.id, kind: "INVOICE" } })) > 0;
}

/** Every document issued for an order, newest last. */
export function listDocumentsForOrder(orderId: string): Promise<StoredDocument[]> {
  return prisma.legalDocument.findMany({
    where: { orderId },
    include: documentInclude,
    orderBy: { issuedAt: "asc" },
  });
}

/** Throws unless the document exists. */
export async function requireDocument(id: string): Promise<StoredDocument> {
  const document = await findDocumentById(id);
  if (!document) throw new NotFoundError({ messageKey: "invoice.document_not_found" });
  return document;
}
