import { inAsciiDigits } from "../../utils/phone.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { pageMeta } from "../../utils/pagination.js";
import { NotFoundError } from "../../utils/app-error.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { fiscalDocumentListContract } from "../../models/invoice/fiscal-document.schemas.js";
import type { OrgReach } from "../authz/org-reach.js";
import { whereForOrg } from "../authz/scope.js";
import { listDateContext } from "../settings/report-settings.js";
import { escapeLikePattern } from "../../utils/like-pattern.js";
import { readTaxBreakdown } from "../order/order-rules-snapshot.js";
import { readRenderedPdf, requestDocumentRender, waitForDocumentRender } from "./render.service.js";

/**
 * Invoices and credit notes at the desk (#1470 D1).
 *
 * A fiscal document has no organisation column of its own: it belongs to the
 * organisation of the ORDER it was issued for, and that is the narrowing every
 * read here applies (`order: { organizationId }`), the same one the document
 * reports use. A document without an order is therefore reached by no
 * organisation-limited operator, which is the safe direction for a row that
 * names none.
 *
 * Money is as stored (integer minor units); nothing is recomputed from today's
 * settings, because a document reprinted after a rate change must say what it
 * said.
 */

export interface ListFiscalDocumentsQuery extends ListQueryInput {
  kind?: "INVOICE" | "CREDIT_NOTE";
  orderId?: string;
  q?: string;
}

/** The documents an operator may read: the organisation's, by the order. */
const reachOf = (reach: OrgReach): Prisma.LegalDocumentWhereInput => ({
  order: whereForOrg(reach.orgScope, reach.organizationId),
});

const summarySelect = {
  id: true,
  kind: true,
  documentNumber: true,
  issuedAt: true,
  effectiveAt: true,
  currency: true,
  netMinor: true,
  taxMinor: true,
  grossMinor: true,
  orderId: true,
  order: { select: { orderNumber: true } },
  reversesDocumentId: true,
  reverses: { select: { documentNumber: true } },
  buyerName: true,
} satisfies Prisma.LegalDocumentSelect;

type SummaryRow = Prisma.LegalDocumentGetPayload<{ select: typeof summarySelect }>;

function toSummary(row: SummaryRow) {
  return {
    id: row.id,
    kind: row.kind,
    documentNumber: row.documentNumber,
    issuedAt: row.issuedAt.toISOString(),
    effectiveAt: row.effectiveAt.toISOString(),
    currency: row.currency,
    netMinor: row.netMinor,
    taxMinor: row.taxMinor,
    grossMinor: row.grossMinor,
    orderId: row.orderId,
    orderNumber: row.order?.orderNumber ?? null,
    reversesDocumentId: row.reversesDocumentId,
    reversesDocumentNumber: row.reverses?.documentNumber ?? null,
    buyerName: row.buyerName,
  };
}

export async function listFiscalDocuments(query: ListFiscalDocumentsQuery, reach: OrgReach) {
  const { kind, orderId, q, ...listQuery } = query;
  const dateContext = listQuery.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = fiscalDocumentListContract.resolve(listQuery, dateContext);
  // `contains` hands the text to LIKE as written, so `%` and `_` are escaped.
  const words = q?.trim() ? escapeLikePattern(q.trim()) : undefined;
  // An order's number typed on a Persian or an Arabic keyboard.
  const folded = inAsciiDigits(q ?? "");
  const filter: Prisma.LegalDocumentWhereInput = {
    AND: [
      where,
      reachOf(reach),
      {
        ...(kind ? { kind } : {}),
        ...(orderId ? { orderId } : {}),
        ...(words
          ? {
              OR: [
                { documentNumber: { contains: words, mode: "insensitive" } },
                { order: { orderNumber: { contains: words, mode: "insensitive" } } },
                ...(folded
                  ? [
                      {
                        order: {
                          orderNumber: {
                            contains: escapeLikePattern(folded),
                            mode: "insensitive" as const,
                          },
                        },
                      },
                    ]
                  : []),
              ],
            }
          : {}),
      },
    ],
  };
  const [rows, total] = await prisma.$transaction([
    prisma.legalDocument.findMany({
      where: filter,
      select: summarySelect,
      orderBy: orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.legalDocument.count({ where: filter }),
  ]);
  return { documents: rows.map(toSummary), ...pageMeta(total, page) };
}

const detailSelect = {
  ...summarySelect,
  dueAt: true,
  discountMinor: true,
  shippingMinor: true,
  sellerLegalName: true,
  sellerVatNumber: true,
  sellerRegistrationNumber: true,
  sellerAddress: true,
  sellerPostalCode: true,
  sellerCity: true,
  sellerCountryCode: true,
  buyerEmail: true,
  buyerPhone: true,
  buyerVatNumber: true,
  buyerAddress: true,
  buyerPostalCode: true,
  buyerCity: true,
  buyerCountryCode: true,
  taxBreakdown: true,
  reverseCharge: true,
  taxNoteKey: true,
  reasonKey: true,
  reasonNote: true,
  paymentReference: true,
  lines: { orderBy: { sortOrder: "asc" } },
  reversedBy: {
    select: { id: true, documentNumber: true, grossMinor: true, issuedAt: true },
    orderBy: { issuedAt: "asc" },
  },
  renders: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.LegalDocumentSelect;

async function loadDocument(id: string, reach: OrgReach) {
  const row = await prisma.legalDocument.findFirst({
    where: { id, ...reachOf(reach) },
    select: detailSelect,
  });
  if (!row) throw new NotFoundError({ messageKey: "invoice.document_not_found" });
  return row;
}

type RenderRow = Prisma.LegalDocumentRenderGetPayload<object>;

export function toRender(render: RenderRow) {
  return {
    id: render.id,
    locale: render.locale,
    calendar: render.calendar,
    status: render.status,
    attemptCount: render.attemptCount,
    renderedAt: render.renderedAt?.toISOString() ?? null,
    sizeBytes: render.sizeBytes,
  };
}

export async function getFiscalDocument(id: string, reach: OrgReach) {
  const row = await loadDocument(id, reach);
  return {
    ...toSummary(row),
    dueAt: row.dueAt.toISOString(),
    discountMinor: row.discountMinor,
    shippingMinor: row.shippingMinor,
    seller: {
      legalName: row.sellerLegalName,
      vatNumber: row.sellerVatNumber,
      registrationNumber: row.sellerRegistrationNumber,
      address: row.sellerAddress,
      postalCode: row.sellerPostalCode,
      city: row.sellerCity,
      countryCode: row.sellerCountryCode,
    },
    buyer: {
      name: row.buyerName,
      email: row.buyerEmail,
      phone: row.buyerPhone,
      vatNumber: row.buyerVatNumber,
      address: row.buyerAddress,
      postalCode: row.buyerPostalCode,
      city: row.buyerCity,
      countryCode: row.buyerCountryCode,
    },
    taxBreakdown: readTaxBreakdown(row.taxBreakdown),
    reverseCharge: row.reverseCharge,
    taxNoteKey: row.taxNoteKey,
    reasonKey: row.reasonKey,
    reasonNote: row.reasonNote,
    paymentReference: row.paymentReference,
    lines: row.lines.map((line) => ({
      title: line.title,
      reference: line.reference,
      quantity: line.quantity,
      unit: line.unit,
      unitPriceMinor: line.unitPriceMinor,
      netMinor: line.netMinor,
      taxMinor: line.taxMinor,
      grossMinor: line.grossMinor,
    })),
    creditNotes: row.reversedBy.map((note) => ({
      id: note.id,
      documentNumber: note.documentNumber,
      grossMinor: note.grossMinor,
      issuedAt: note.issuedAt.toISOString(),
    })),
    renders: row.renders.map(toRender),
  };
}

/** What the download answers: the file, or the state to retry on. */
export type FiscalDocumentPdf =
  | { kind: "file"; fileName: string; pdf: Buffer }
  | { kind: "pending"; render: ReturnType<typeof toRender> };

/**
 * The document as the branded PDF, by the same mechanism the customer's
 * download uses: the render is queued work, this waits briefly for it and
 * hands back the file, or the state to retry on. The file is read back out of
 * private storage and streamed through the API; there is no URL to it.
 */
export async function downloadFiscalDocument(
  id: string,
  reach: OrgReach,
  locale: string,
): Promise<FiscalDocumentPdf> {
  const { id: documentId, documentNumber } = await loadDocument(id, reach);
  const requested = await requestDocumentRender(documentId, locale);
  const render =
    requested.render.status === "READY" || requested.enqueueFailed
      ? requested.render
      : ((await waitForDocumentRender(requested.render.id)) ?? requested.render);
  if (render.status === "READY") {
    return {
      kind: "file",
      fileName: `${documentNumber.replace(/[^\w.-]/gu, "_")}.pdf`,
      pdf: await readRenderedPdf(render),
    };
  }
  return { kind: "pending", render: toRender(render) };
}

/**
 * Ask for a page to be rendered, or a failed one to be tried again. Idempotent:
 * a page that exists and is READY or RUNNING is returned as it is, a FAILED
 * one is put back to PENDING and queued once.
 */
export async function requestFiscalDocumentRender(id: string, reach: OrgReach, locale: string) {
  const { id: documentId, documentNumber } = await loadDocument(id, reach);
  const { render, queued } = await requestDocumentRender(documentId, locale);
  return { render: toRender(render), queued, documentId, documentNumber };
}
