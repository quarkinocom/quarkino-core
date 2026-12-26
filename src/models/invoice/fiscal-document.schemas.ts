import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/**
 * Invoices and credit notes at the desk (#1470 D1).
 *
 * The customer reads the documents of one of their own orders; an operator
 * reads the documents of the organisation they act in, across orders. The
 * shapes are money in integer minor units, as the stored document holds them.
 */

export const fiscalDocumentListContract = defineListContract({
  model: "LegalDocument",
  sortable: {
    issuedAt: "issuedAt",
    number: "documentNumber",
    total: "grossMinor",
  },
  defaultSort: "-issuedAt",
  dateRanges: ["issuedAt", "effectiveAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const listFiscalDocumentsQuerySchema = {
  type: "object",
  properties: {
    ...fiscalDocumentListContract.queryProperties,
    kind: { type: "string", enum: ["INVOICE", "CREDIT_NOTE"] },
    orderId: { type: "string", minLength: 1, maxLength: 40 },
    q: {
      type: "string",
      minLength: 1,
      maxLength: 80,
      description: "Part of the document's number or of its order's number, in any case.",
    },
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

const summaryProperties = {
  id: { type: "string" },
  kind: { type: "string", enum: ["INVOICE", "CREDIT_NOTE"] },
  documentNumber: { type: "string" },
  issuedAt: { type: "string", format: "date-time" },
  effectiveAt: { type: "string", format: "date-time" },
  currency: { type: "string" },
  netMinor: { type: "integer" },
  taxMinor: { type: "integer" },
  grossMinor: { type: "integer" },
  orderId: { type: ["string", "null"] },
  orderNumber: { type: ["string", "null"] },
  reversesDocumentId: {
    type: ["string", "null"],
    description: "The invoice a credit note corrects; null on an invoice.",
  },
  reversesDocumentNumber: { type: ["string", "null"] },
  buyerName: { type: ["string", "null"] },
} as const;

const summaryRequired = [
  "id",
  "kind",
  "documentNumber",
  "issuedAt",
  "effectiveAt",
  "currency",
  "netMinor",
  "taxMinor",
  "grossMinor",
  "orderId",
  "orderNumber",
  "reversesDocumentId",
  "reversesDocumentNumber",
  "buyerName",
] as const;

export const fiscalDocumentSummarySchema = {
  type: "object",
  required: summaryRequired,
  properties: summaryProperties,
} as const;

export const listFiscalDocumentsResponseSchema = {
  type: "object",
  required: ["documents", "total", "page", "pageSize"],
  properties: {
    documents: { type: "array", items: fiscalDocumentSummarySchema },
    ...paginationMetaProperties,
  },
} as const;

const partySchema = (fields: readonly string[]) => ({
  type: "object",
  required: [...fields],
  properties: Object.fromEntries(fields.map((field) => [field, { type: ["string", "null"] }])),
});

const renderSchema = {
  type: "object",
  required: ["id", "locale", "calendar", "status", "attemptCount", "renderedAt", "sizeBytes"],
  properties: {
    id: { type: "string" },
    locale: { type: "string" },
    calendar: { type: "string" },
    status: { type: "string", enum: ["PENDING", "RUNNING", "READY", "FAILED"] },
    attemptCount: { type: "integer" },
    renderedAt: { type: ["string", "null"], format: "date-time" },
    sizeBytes: { type: ["integer", "null"] },
  },
} as const;

export const fiscalDocumentDetailSchema = {
  type: "object",
  required: [
    ...summaryRequired,
    "dueAt",
    "discountMinor",
    "shippingMinor",
    "seller",
    "buyer",
    "taxBreakdown",
    "reverseCharge",
    "taxNoteKey",
    "reasonKey",
    "reasonNote",
    "paymentReference",
    "lines",
    "creditNotes",
    "renders",
  ],
  properties: {
    ...summaryProperties,
    dueAt: { type: "string", format: "date-time" },
    discountMinor: { type: "integer" },
    shippingMinor: { type: "integer" },
    seller: partySchema([
      "legalName",
      "vatNumber",
      "registrationNumber",
      "address",
      "postalCode",
      "city",
      "countryCode",
    ]),
    buyer: partySchema([
      "name",
      "email",
      "phone",
      "vatNumber",
      "address",
      "postalCode",
      "city",
      "countryCode",
    ]),
    taxBreakdown: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          percent: { type: "number" },
          amountMinor: { type: "integer" },
        },
      },
    },
    reverseCharge: { type: "boolean" },
    taxNoteKey: { type: ["string", "null"] },
    reasonKey: { type: ["string", "null"], description: "Why a credit note was issued." },
    reasonNote: { type: ["string", "null"] },
    paymentReference: { type: ["string", "null"] },
    lines: {
      type: "array",
      items: {
        type: "object",
        required: [
          "title",
          "reference",
          "quantity",
          "unit",
          "unitPriceMinor",
          "netMinor",
          "taxMinor",
          "grossMinor",
        ],
        properties: {
          title: { type: "string" },
          reference: { type: ["string", "null"] },
          quantity: { type: "integer" },
          unit: { type: "string" },
          unitPriceMinor: { type: "integer" },
          netMinor: { type: "integer" },
          taxMinor: { type: "integer" },
          grossMinor: { type: "integer" },
        },
      },
    },
    creditNotes: {
      type: "array",
      description: "The credit notes that correct this invoice, in issue order.",
      items: {
        type: "object",
        required: ["id", "documentNumber", "grossMinor", "issuedAt"],
        properties: {
          id: { type: "string" },
          documentNumber: { type: "string" },
          grossMinor: { type: "integer" },
          issuedAt: { type: "string", format: "date-time" },
        },
      },
    },
    renders: {
      type: "array",
      description:
        "The rendered pages this document has, one per language and calendar. A page that " +
        "failed says so; the reason is in the server's log and not here.",
      items: renderSchema,
    },
  },
} as const;

export const fiscalDocumentResponseSchema = {
  type: "object",
  required: ["document"],
  properties: { document: fiscalDocumentDetailSchema },
} as const;

export const fiscalDocumentRenderResponseSchema = {
  type: "object",
  required: ["render"],
  properties: { render: renderSchema },
} as const;

export const fiscalDocumentParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 40 } },
  additionalProperties: false,
} as const;

const LOCALE = {
  type: "string",
  pattern: "^[a-z]{2}(-[A-Za-z0-9]{2,8})?$",
  maxLength: 16,
} as const;

export const fiscalDocumentPdfQuerySchema = {
  type: "object",
  properties: {
    locale: { ...LOCALE, description: "The page's language. Defaults to the request's." },
  },
  additionalProperties: false,
} as const;

export const fiscalDocumentRenderBodySchema = {
  type: "object",
  properties: {
    locale: { ...LOCALE, description: "The page's language. Defaults to the request's." },
  },
  additionalProperties: false,
} as const;
