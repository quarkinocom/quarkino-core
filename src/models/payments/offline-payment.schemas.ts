/**
 * JSON schemas for the operator's side of the offline / manual payment path
 * (M29 T29.25(b)): the transactions grid, and confirming or refusing a receipt.
 * The customer's claim against an order is the shop's
 * (`models/checkout/offline-payment.schemas.ts`, M81 T81.7).
 */

import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { defineListContract } from "../../utils/list-query.js";
import { actorSchema } from "../common.schemas.js";

/**
 * What the transactions grid can be sorted and bounded by (#544 T544.5).
 *
 * This is the endpoint that already had a date range, and it had both of the
 * defects #544 was raised for. `createdTo=2026-08-25` parsed to midnight and
 * was compared with `lte`, so the whole of 25 August fell outside the window;
 * and an unparseable date returned undefined, dropped the predicate, and
 * answered 200 with the unfiltered table. The contract's bounds are half-open
 * and its parsing refuses rather than ignores, so both are gone by construction
 * rather than by patch.
 */
export const transactionListContract = defineListContract({
  model: "PaymentTransaction",
  sortable: { createdAt: "createdAt", amount: "amountMinor", status: "status" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  // T62.3 (#405): `createdFrom=1405-01-01&dateCalendar=persian` bounds the
  // grid by Persian civil days. The service passes `listDateContext()`.
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["trackingCode", "providerRef", "bankRef"],
  situations: {
    attention: {
      description:
        "`flagged`: only transactions marked for an operator, whatever the mark (`opsFlag` " +
        "names one).",
      values: { flagged: () => ({ opsFlag: { not: null } }) },
    },
  },
});

export const transactionIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

export const rejectTransactionBodySchema = {
  type: "object",
  properties: { reason: { type: ["string", "null"], maxLength: 500 } },
  additionalProperties: false,
} as const;

export const transactionSettleResponseSchema = {
  type: "object",
  required: ["transaction"],
  properties: {
    transaction: {
      type: "object",
      required: ["id", "status"],
      properties: { id: { type: "string" }, status: { type: "string" } },
    },
  },
} as const;

// --- admin transactions grid (T29.25d) --------------------------------------

export const adminTransactionListQuerySchema = {
  type: "object",
  properties: {
    trackingCode: { type: "string", maxLength: 64 },
    providerKey: { type: "string", maxLength: 64 },
    status: {
      type: "string",
      enum: ["PENDING", "CLAIMED", "CONFIRMED", "FAILED", "CANCELLED"],
    },
    relatedType: { type: "string", maxLength: 64 },
    // The payable kind (M81 T81.8): what `relatedType` holds, by its name.
    kind: { type: "string", maxLength: 64 },
    opsFlag: { type: "string", maxLength: 64 },
    // What the payment paid for (#131): the id of the thing, with `kind` naming its type.
    relatedId: { type: "string", maxLength: 64 },
    // The payments of one order (#131): `relatedId` with the kind `order`.
    orderId: { type: "string", maxLength: 64 },
    amountMin: { type: "integer", minimum: 0 },
    amountMax: { type: "integer", minimum: 0 },
    ...transactionListContract.queryProperties,
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
  },
  additionalProperties: false,
} as const;

const adminTransactionSchema = {
  type: "object",
  required: ["id", "providerKey", "amountMinor", "currencyCode", "status", "createdAt"],
  properties: {
    id: { type: "string" },
    trackingCode: { type: ["string", "null"] },
    providerKey: { type: "string" },
    direction: { type: "string" },
    amountMinor: { type: "integer" },
    currencyCode: { type: "string" },
    status: { type: "string" },
    providerRef: { type: ["string", "null"] },
    bankRef: { type: ["string", "null"] },
    relatedType: { type: ["string", "null"] },
    relatedId: { type: ["string", "null"] },
    organizationId: {
      type: ["string", "null"],
      description:
        "Whose money it is: the organisation of what was paid for. Null: the instance's.",
    },
    userId: { type: ["string", "null"] },
    // Beside the id, never instead of it (#545).
    user: actorSchema,
    receiptAssetId: { type: ["string", "null"] },
    reason: { type: ["string", "null"] },
    methodKey: { type: ["string", "null"] },
    opsFlag: { type: ["string", "null"] },
    createdAt: { type: "string", format: "date-time" },
    claimedAt: { type: ["string", "null"] },
    confirmedAt: { type: ["string", "null"] },
    failedAt: { type: ["string", "null"] },
    cancelledAt: { type: ["string", "null"] },
  },
} as const;

/** A payment transaction as an operator reads it: the `Transaction` component (#20). */
export const transactionComponentSchema = {
  $id: "Transaction",
  ...adminTransactionSchema,
} as const;

/** A transaction, by reference to the `Transaction` component. */
const transactionRef = { $ref: "Transaction#" } as const;

export const adminTransactionListResponseSchema = {
  type: "object",
  required: ["transactions", "total", "page", "pageSize"],
  properties: {
    transactions: { type: "array", items: transactionRef },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;
