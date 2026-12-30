/**
 * JSON schemas for a payment for any module's record (M81 T81.8): the methods
 * a payer may choose among, starting one, the payer's own payments, the
 * receipt of an offline one, and the gateway's return.
 */

import { RETURN_URL_DESCRIPTION } from "../common.schemas.js";
import { cursorPageSchema, cursorQueryProperties } from "../../utils/cursor.js";
import { namedSchema } from "../named-schema.js";
import { PAYMENT_FAILURE_REASONS } from "../../services/payments/payment-failure.js";

const STATUSES = ["PENDING", "CLAIMED", "CONFIRMED", "FAILED", "CANCELLED"] as const;

/** A payable kind's key, as `PaymentTransaction.relatedType` holds it. */
const kindKey = { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-z][a-z0-9_]*$" };

export const payableMethodsQuerySchema = {
  type: "object",
  properties: {
    currency: { type: "string", minLength: 3, maxLength: 3 },
    kind: kindKey,
  },
  additionalProperties: false,
} as const;

const methodRef = {
  type: "object",
  required: ["key", "label"],
  properties: { key: { type: "string" }, label: { type: "string" } },
  additionalProperties: false,
} as const;

/** How the payer finishes: one of four shapes, told apart by `kind`. */
const nextStepSchema = {
  type: "object",
  required: ["kind"],
  properties: {
    kind: { type: "string", enum: ["redirect", "client_secret", "offline", "relay"] },
    /** `redirect`: where to send the browser. */
    redirectUrl: { type: "string" },
    /** `client_secret`: what a browser SDK finishes the payment with. */
    clientSecret: { type: "string" },
    publishableKey: { type: "string" },
    /** `offline`: how to pay, as the operator wrote it. A receipt follows. */
    instructions: { type: ["string", "null"] },
    /** `relay`: the reference another party will name when it reports the payment. */
    reference: { type: "string" },
  },
  additionalProperties: false,
} as const;

const paymentSessionSchema = {
  type: "object",
  required: [
    "transactionId",
    "trackingCode",
    "status",
    "amountMinor",
    "currencyCode",
    "method",
    "next",
  ],
  properties: {
    transactionId: { type: "string" },
    trackingCode: { type: "string" },
    status: { type: "string", enum: [...STATUSES] },
    amountMinor: { type: "integer" },
    currencyCode: { type: "string" },
    method: methodRef,
    next: nextStepSchema,
  },
  additionalProperties: false,
} as const;

export const startPaymentBodySchema = {
  type: "object",
  required: ["payable", "methodKey"],
  properties: {
    payable: {
      type: "object",
      required: ["kind", "id"],
      properties: { kind: kindKey, id: { type: "string", minLength: 1, maxLength: 64 } },
      additionalProperties: false,
    },
    methodKey: { type: "string", minLength: 1, maxLength: 64 },
    returnUrl: {
      type: "string",
      minLength: 1,
      maxLength: 2048,
      description: RETURN_URL_DESCRIPTION,
    },
  },
  additionalProperties: false,
} as const;

export const startPaymentResponseSchema = {
  type: "object",
  required: ["payment"],
  properties: { payment: paymentSessionSchema },
  additionalProperties: false,
} as const;

/**
 * Why a payment ended without paying; null while it is open and once it is
 * paid. `reasonKey` is one of a closed list, `reason` its sentence in the
 * reader's language, and `rejectionReason` what the operator who refused a
 * receipt wrote to the payer (null for any other reason). Never a gateway's
 * code or text. An order's latest payment says it in the same shape.
 */
export const paymentFailureSchema = {
  type: ["object", "null"],
  required: ["reasonKey", "reason", "rejectionReason"],
  properties: {
    reasonKey: { type: "string", enum: PAYMENT_FAILURE_REASONS },
    reason: { type: "string" },
    rejectionReason: { type: ["string", "null"] },
  },
} as const;

/** One payment as its payer reads it: no bank reference and no gateway id. */
const paymentRecordSchema = namedSchema("CustomerPayment", {
  type: "object",
  required: [
    "transactionId",
    "trackingCode",
    "status",
    "amountMinor",
    "currencyCode",
    "method",
    "payable",
    "awaitingReceipt",
    "failure",
    "createdAt",
  ],
  properties: {
    transactionId: { type: "string" },
    trackingCode: { type: "string" },
    status: { type: "string", enum: [...STATUSES] },
    amountMinor: { type: "integer" },
    currencyCode: { type: "string" },
    method: methodRef,
    payable: {
      type: ["object", "null"],
      required: ["kind", "id"],
      properties: { kind: { type: "string" }, id: { type: "string" } },
      additionalProperties: false,
    },
    awaitingReceipt: { type: "boolean" },
    instructions: { type: ["string", "null"] },
    rejectionReason: { type: ["string", "null"] },
    failure: paymentFailureSchema,
    createdAt: { type: "string", format: "date-time" },
    claimedAt: { type: ["string", "null"], format: "date-time" },
    confirmedAt: { type: ["string", "null"], format: "date-time" },
    failedAt: { type: ["string", "null"], format: "date-time" },
    cancelledAt: { type: ["string", "null"], format: "date-time" },
  },
  additionalProperties: false,
} as const);

export const paymentRecordResponseSchema = {
  type: "object",
  required: ["payment"],
  properties: { payment: paymentRecordSchema },
  additionalProperties: false,
} as const;

export const myPaymentsQuerySchema = {
  type: "object",
  properties: {
    ...cursorQueryProperties,
    status: { type: "string", enum: [...STATUSES] },
    kind: kindKey,
  },
  additionalProperties: false,
} as const;

/**
 * A page of the person's payments: `items`, `nextCursor`, `limit`. Spread into
 * a literal so the rules that index response schemas by reading this file find
 * it by name, as the wallet's statement is.
 */
export const myPaymentsResponseSchema = {
  ...cursorPageSchema(paymentRecordSchema),
} as const;

export const paymentIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

export const paymentReceiptBodySchema = {
  type: "object",
  properties: {
    reference: { type: ["string", "null"], maxLength: 200 },
    receiptAssetId: { type: ["string", "null"], maxLength: 64 },
  },
  additionalProperties: false,
} as const;

/**
 * What the receipt upload answers: the id to cite, and nothing locating it
 * (#1091). A private asset has no public URL to hand back.
 */
export const paymentReceiptUploadedSchema = {
  type: "object",
  required: ["assetId"],
  properties: {
    assetId: { type: "string" },
    mimeType: { type: "string" },
    originalName: { type: "string" },
  },
  additionalProperties: false,
} as const;

export const gatewayReturnParamsSchema = {
  type: "object",
  required: ["providerKey"],
  properties: { providerKey: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

/**
 * Whatever the gateway put on the URL. Unvalidated ON PURPOSE and passed to the
 * provider as opaque strings: every gateway names its parameters differently,
 * and nothing here is believed, so a schema over them would be a schema over
 * an attacker's choices.
 */
export const gatewayReturnQuerySchema = {
  type: "object",
  // Empty, and it has to be present (#1131): with no `properties`, the
  // document generator reads the schema's own keywords as the parameter list.
  properties: {},
  additionalProperties: { type: "string" },
} as const;

/** The fields a gateway posts the payer back with: opaque strings, as the query's are. */
export const gatewayReturnBodySchema = {
  type: "object",
  properties: {},
  additionalProperties: { type: "string" },
} as const;

export const gatewayRedirectQuerySchema = {
  type: "object",
  required: ["ref"],
  properties: { ref: { type: "string", minLength: 1, maxLength: 200 } },
  additionalProperties: false,
} as const;
