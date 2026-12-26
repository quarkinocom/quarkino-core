import {
  ensureInvoiceNumber,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import {
  findInvoiceForOrder,
  listDocumentsForOrder,
  type StoredDocument,
} from "../invoice/invoice.service.js";
import { getLegalEntity } from "../settings/legal-settings.js";
import {
  currencyFromSnapshot,
  isReverseCharge,
  jurisdictionsFromSnapshot,
  readOrderRulesSnapshot,
  readTaxBreakdown,
  taxNoteKeyFromSnapshot,
  taxNoteKeysFromSnapshot,
  taxNoteKeysOf,
} from "./order-rules-snapshot.js";
import {
  readRenderedPdf,
  requestDocumentRender,
  waitForDocumentRender,
} from "../invoice/render.service.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { loadMyOrder } from "./order-read.service.js";

export interface InvoiceDTO {
  invoiceNumber: string;
  orderNumber: string;
  issuedAt: string;
  currency: string;
  seller: {
    legalName: string;
    vatNumber: string | null;
    address: string | null;
    governingLaw: string | null;
  };
  customer: { name: string | null; email: string | null; phone: string | null };
  lines: {
    title: string;
    reference: string | null;
    unitPriceCents: number;
    /** The line's own frozen split — null on orders placed before T29.14. */
    netCents: number | null;
    taxCents: number | null;
    taxClassKey: string | null;
  }[];
  totals: {
    subtotalCents: number;
    discountCents: number;
    shippingCents: number;
    totalCents: number;
    netCents: number;
    vatCents: number;
    /**
     * The effective rate, DERIVED from the frozen figures rather than read from
     * a live setting — an invoice reprinted after a rate change must still say
     * what it said (M29 T29.14 AC2).
     */
    vatRatePercent: number;
  };
  /** The tax split by component, as it was charged. */
  taxBreakdown: { key: string; label: string; percent: number; amountMinor: number }[];
  /** Where the tax was due, and which components applied there (AC9). */
  jurisdictions: {
    countryCode: string | null;
    regionCode: string | null;
    zoneKey: string | null;
    components: { key: string; percent: number; kind: string }[];
  }[];
  /** True when the buyer accounts for the tax themselves. */
  reverseCharge: boolean;
  /**
   * The statutory note this treatment requires, as an i18n KEY — the caller
   * localizes it, so the same invoice prints correctly in any locale (AC8).
   */
  taxNoteKey: string | null;
  /**
   * The same, one key each (#1326): an order of mixed supplies may owe more
   * than one note, and `taxNoteKey` then holds them separated by a space.
   */
  taxNoteKeys: string[];
  /** What has already been refunded against this invoice, in minor units. */
  refundedCents: number;
  shipTo: unknown;
}

/**
 * The rate this invoice actually charged, to two decimals, worked back from the
 * money. A single stored percentage would be wrong the moment a shop uses two
 * components or an exempt line; the ratio is right in every case.
 */
function effectiveRatePercent(netCents: number, vatCents: number): number {
  if (netCents <= 0 || vatCents <= 0) return 0;
  return Math.round((vatCents / netCents) * 10000) / 100;
}

/** Derives the customer's display name from the order's address snapshot. */
function customerName(order: OrderWithDetail): string | null {
  const ship = order.shipTo as { firstName?: string; lastName?: string } | null;
  const name = [ship?.firstName, ship?.lastName].filter(Boolean).join(" ").trim();
  return name || null;
}

/**
 * The stored document, in the shape the endpoint has always returned.
 *
 * The DTO is a CONTRACT, and it does not move because its source did. What the
 * caller gets is now what was issued rather than what today's code would
 * compute — which is the point — but every field lands where it always did.
 *
 * `refundedCents` still comes from the ORDER, deliberately: it is the running
 * total of money returned, which is a fact about the order rather than about
 * this document. The credit notes say the same thing more precisely, and a
 * later contract version can expose them; changing this field's meaning now
 * would break a consumer that reads it today.
 */
function fromStoredDocument(document: StoredDocument, order: OrderWithDetail): InvoiceDTO {
  return {
    invoiceNumber: document.documentNumber,
    orderNumber: order.orderNumber,
    issuedAt: document.issuedAt.toISOString(),
    currency: document.currency,
    seller: {
      legalName: document.sellerLegalName,
      vatNumber: document.sellerVatNumber,
      address: document.sellerAddress,
      governingLaw: document.sellerGoverningLaw,
    },
    customer: {
      name: document.buyerName,
      email: document.buyerEmail ?? order.email,
      phone: document.buyerPhone,
    },
    lines: document.lines.map((line) => ({
      title: line.title,
      reference: line.reference,
      unitPriceCents: line.unitPriceMinor,
      netCents: line.netMinor,
      taxCents: line.taxMinor,
      taxClassKey: line.taxClassKey,
    })),
    totals: {
      subtotalCents: order.subtotalCents,
      discountCents: document.discountMinor,
      shippingCents: document.shippingMinor,
      totalCents: document.grossMinor,
      netCents: document.netMinor,
      vatCents: document.taxMinor,
      vatRatePercent: effectiveRatePercent(document.netMinor, document.taxMinor),
    },
    taxBreakdown: readTaxBreakdown(document.taxBreakdown),
    jurisdictions: readJurisdictions(document.jurisdictions),
    reverseCharge: document.reverseCharge,
    taxNoteKey: document.taxNoteKey,
    taxNoteKeys: taxNoteKeysOf(document.taxNoteKey),
    refundedCents: order.refundedCents,
    shipTo: order.shipTo ?? null,
  };
}

/** The stored jurisdictions, in the DTO's shape. */
function readJurisdictions(raw: unknown): InvoiceDTO["jurisdictions"] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    const components = Array.isArray(record.components) ? record.components : [];
    return [
      {
        countryCode: typeof record.countryCode === "string" ? record.countryCode : null,
        regionCode: typeof record.regionCode === "string" ? record.regionCode : null,
        zoneKey: typeof record.zoneKey === "string" ? record.zoneKey : null,
        components: components.flatMap((component) => {
          if (!component || typeof component !== "object") return [];
          const item = component as Record<string, unknown>;
          return [
            {
              key: typeof item.key === "string" ? item.key : "",
              percent: typeof item.percent === "number" ? item.percent : 0,
              kind: typeof item.kind === "string" ? item.kind : "VAT",
            },
          ];
        }),
      },
    ];
  });
}

/**
 * The legal invoice **data** for one of the caller's paid orders (net/VAT split
 * + seller legal fields). The PDF layout is deferred to the client's template
 * (IDEA-6.1) — this endpoint is the data source. Owner-scoped: a cross-user or
 * unknown id is a 404; an unpaid order has no invoice yet (409).
 */
export async function getMyInvoice(userId: string, orderId: string): Promise<InvoiceDTO> {
  const order = await loadMyOrder(userId, orderId);
  if (!order.paidAt) {
    throw new ConflictError({ messageKey: "order.invoice_after_paid" });
  }

  // The STORED document is the answer wherever there is one (M40 T40.2e). Its
  // response shape is unchanged, so every existing consumer keeps working — a
  // contract test asserts that against the previous schema.
  const stored = await findInvoiceForOrder(orderId);
  if (stored) return fromStoredDocument(stored, order);

  // No stored document. That is an order the backfill reported as insufficient,
  // or one issued before M40 that has not been backfilled yet — and it is
  // DOCUMENTED behaviour rather than a 500: the customer still sees the invoice
  // their order can support, computed as it always was. The path goes when the
  // backfill is complete and reconciled.
  const [withNumber, seller] = await Promise.all([ensureInvoiceNumber(orderId), getLegalEntity()]);

  // Everything below reads the ORDER, and the rules frozen onto it — never the
  // shop's live configuration. That is the whole point of the snapshot.
  const snapshot = readOrderRulesSnapshot(withNumber.rulesSnapshot);

  return {
    invoiceNumber: withNumber.invoiceNumber!,
    orderNumber: withNumber.orderNumber,
    issuedAt: (withNumber.paidAt ?? withNumber.createdAt).toISOString(),
    currency: currencyFromSnapshot(snapshot, withNumber.currency).code,
    seller,
    customer: {
      name: customerName(withNumber),
      email: withNumber.email,
      phone: withNumber.email ? null : withNumber.phone,
    },
    lines: withNumber.lines.map((l) => ({
      title: l.title,
      reference: l.reference,
      unitPriceCents: l.unitPriceCents,
      netCents: l.netCents,
      taxCents: l.taxCents,
      taxClassKey: l.taxClassKey,
    })),
    totals: {
      subtotalCents: withNumber.subtotalCents,
      discountCents: withNumber.discountCents,
      shippingCents: withNumber.shippingCents,
      totalCents: withNumber.totalCents,
      netCents: withNumber.netCents,
      vatCents: withNumber.vatCents,
      vatRatePercent: effectiveRatePercent(withNumber.netCents, withNumber.vatCents),
    },
    taxBreakdown: readTaxBreakdown(withNumber.taxBreakdown),
    jurisdictions: jurisdictionsFromSnapshot(snapshot),
    reverseCharge: isReverseCharge(snapshot),
    taxNoteKey: taxNoteKeyFromSnapshot(snapshot),
    taxNoteKeys: taxNoteKeysFromSnapshot(snapshot),
    refundedCents: withNumber.refundedCents,
    shipTo: withNumber.shipTo ?? null,
  };
}

/** One fiscal document, as a customer sees it. */
export interface CustomerDocumentDTO {
  id: string;
  kind: string;
  documentNumber: string;
  issuedAt: string;
  currency: string;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  /** The invoice a credit note corrects; null on an invoice. */
  reversesDocumentNumber: string | null;
  lines: {
    title: string;
    reference: string | null;
    quantity: number;
    unit: string;
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
  }[];
}

/**
 * Every fiscal document issued for one of the caller's orders (M40 T40.3a AC4).
 *
 * Invoices AND credit notes, in issue order, so a customer whose refund
 * produced a credit note can see the document that says so beside the invoice
 * it corrects. Owner-scoped through the same 404 the invoice endpoint uses: a
 * cross-customer read is not a 403 that confirms the order exists.
 */
export async function getMyOrderDocuments(
  userId: string,
  orderId: string,
): Promise<CustomerDocumentDTO[]> {
  await loadMyOrder(userId, orderId);

  const documents = await listDocumentsForOrder(orderId);
  // One extra lookup rather than a join, because the parent of a credit note is
  // always one of the documents already loaded — and a customer reading their
  // own order never has enough of them for it to matter.
  const numberById = new Map(documents.map((document) => [document.id, document.documentNumber]));

  return documents.map((document) => ({
    id: document.id,
    kind: document.kind,
    documentNumber: document.documentNumber,
    issuedAt: document.issuedAt.toISOString(),
    currency: document.currency,
    netMinor: document.netMinor,
    taxMinor: document.taxMinor,
    grossMinor: document.grossMinor,
    reversesDocumentNumber: document.reversesDocumentId
      ? (numberById.get(document.reversesDocumentId) ?? null)
      : null,
    lines: document.lines.map((line) => ({
      title: line.title,
      reference: line.reference,
      quantity: line.quantity,
      unit: line.unit,
      netMinor: line.netMinor,
      taxMinor: line.taxMinor,
      grossMinor: line.grossMinor,
    })),
  }));
}

/** What the download endpoint answers: the file, or the state to retry on. */
export type MyDocumentPdfResult =
  | { kind: "file"; fileName: string; pdf: Buffer }
  | { kind: "pending"; render: { id: string; status: string } };

/**
 * One of the caller's fiscal documents, as the branded PDF (T62.5, #316).
 *
 * Owner-scoped through the SAME 404 the sibling endpoints use, in the same
 * order — and the document lookup is scoped to the order already proven to be
 * the caller's, so a documentId from another customer's order and one that
 * never existed are indistinguishable: the same refusal, which is AC 5's
 * "does not disclose existence".
 *
 * The render is queued work (AC 7). This path waits briefly (the
 * `waitForTransferJob` shape) and hands back the file when it settles in
 * time, or the render's state for the client to retry on. A FAILED state
 * rides the same answer because asking again re-queues it, and a queue
 * outage parks the row PENDING rather than erroring — either way the
 * customer holds a retryable state, never a broken file.
 */
export async function getMyDocumentPdf(
  userId: string,
  orderId: string,
  documentId: string,
  locale: string,
): Promise<MyDocumentPdfResult> {
  await loadMyOrder(userId, orderId);
  const documents = await listDocumentsForOrder(orderId);
  const document = documents.find((entry) => entry.id === documentId);
  if (!document) {
    throw new NotFoundError({ messageKey: "invoice.document_not_found" });
  }

  return documentPdf(document, locale);
}

/**
 * The branded PDF of one document the caller was already shown to own: the
 * file, or the render's state to retry on. Shared by every owner-scoped route
 * that serves a document, whatever it hangs off.
 */
export async function documentPdf(
  document: { id: string; documentNumber: string },
  locale: string,
): Promise<MyDocumentPdfResult> {
  const requested = await requestDocumentRender(document.id, locale);
  const render =
    requested.render.status === "READY" || requested.enqueueFailed
      ? requested.render // settled already, or nothing is coming — don't hold the connection
      : ((await waitForDocumentRender(requested.render.id)) ?? requested.render);
  if (render.status === "READY") {
    return {
      kind: "file",
      fileName: `${document.documentNumber.replace(/[^\w.-]/gu, "_")}.pdf`,
      pdf: await readRenderedPdf(render),
    };
  }
  return { kind: "pending", render: { id: render.id, status: render.status } };
}
