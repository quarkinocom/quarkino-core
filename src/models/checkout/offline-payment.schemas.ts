/**
 * JSON schemas for the customer's side of the offline / manual payment path
 * (M29 T29.25(b)): starting an attempt against an order, and submitting its
 * receipt. With the checkout since M81 T81.7; the operator's side is the
 * payments module's (`models/payments/offline-payment.schemas.ts`).
 */

const offlinePaymentSchema = {
  type: "object",
  required: ["transactionId", "status", "providerKey", "amountMinor", "currencyCode"],
  properties: {
    transactionId: { type: "string" },
    trackingCode: { type: ["string", "null"] },
    status: { type: "string" },
    providerKey: { type: "string" },
    amountMinor: { type: "integer" },
    currencyCode: { type: "string" },
    instructions: { type: ["string", "null"] },
  },
} as const;

export const offlinePaymentResponseSchema = {
  type: "object",
  required: ["payment"],
  properties: { payment: offlinePaymentSchema },
} as const;

export const startOfflinePaymentBodySchema = {
  type: "object",
  required: ["paymentMethodKey"],
  properties: { paymentMethodKey: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

export const submitReceiptBodySchema = {
  type: "object",
  properties: {
    reference: { type: ["string", "null"], maxLength: 200 },
    receiptAssetId: { type: ["string", "null"] },
  },
  additionalProperties: false,
} as const;

/**
 * What the receipt upload answers: the id to cite, and nothing locating it
 * (#1091).
 *
 * The storage key is never a thing a caller is told, and a private asset has no
 * public URL to hand back — the same shape the claim evidence upload answers
 * with, for the same reason.
 */
export const paymentReceiptUploadResponseSchema = {
  type: "object",
  required: ["assetId"],
  properties: {
    assetId: { type: "string" },
    mimeType: { type: "string" },
    originalName: { type: "string" },
  },
  additionalProperties: false,
} as const;
