import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/**
 * What the hold list can be sorted and bounded by (#544 T544.3).
 *
 * `expiresAt` is the only sort that matters and the only one the table is
 * indexed for — `(status, expiresAt)`, there since M5. A list view that sorts
 * by something unindexed is a table scan an operator triggers by clicking a
 * column header, so the contract declares exactly what the index supports. By
 * expiry a placed order's hold, which has no end, is last either way (#358).
 */
export const holdListContract = defineListContract({
  model: "Reservation",
  sortable: { expiry: "expiresAt", created: "createdAt" },
  defaultSort: "expiry",
  dateRanges: ["expiresAt", "createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

/**
 * The operator hold list (M39 T39.4a).
 *
 * The response shape is the disclosure decision, and the thing it exists to
 * keep out is the guest cart token: `additionalProperties: false` on the holder
 * means a future `cart` object cannot arrive by accident.
 */
export const holdListQuerySchema = {
  type: "object",
  properties: {
    ...holdListContract.queryProperties,
    status: { type: "string", enum: ["active", "expiring", "released", "consumed", "all"] },
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

const holdSchema = {
  type: "object",
  required: ["id", "productEntryId", "status", "expiresAt", "holder"],
  properties: {
    id: { type: "string" },
    productEntryId: { type: "string" },
    title: { type: "string" },
    reference: { type: ["string", "null"] },
    quantity: { type: "integer" },
    status: { type: "string" },
    expiresAt: { type: "string" },
    /** Seconds left; null for a placed order's hold, which ends with the order. */
    remainingSeconds: { type: ["integer", "null"] },
    heldSince: {
      type: "string",
      format: "date-time",
      description:
        "When the piece was first kept. A hold moved from a basket to a draft keeps it, so this " +
        "is how long the piece has been off the shelf.",
    },
    extensionCount: { type: "integer", description: "How many times its end was moved by hand." },
    holder: {
      type: "object",
      required: ["kind"],
      properties: {
        kind: { type: "string", enum: ["customer", "guest", "draft", "order", "orphaned"] },
        userId: { type: ["string", "null"] },
        name: {
          type: ["string", "null"],
          description:
            "The name on the order's address; else the customer's own, which an operator of one " +
            "organisation reads only for that organisation's people.",
        },
        email: { type: ["string", "null"] },
        phone: { type: ["string", "null"] },
        orderId: { type: ["string", "null"] },
      },
      // The guest cart token is a bearer credential for that cart. Closing the
      // shape is what stops it arriving here the day somebody adds `cart` to
      // the select list.
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

export const holdListResponseSchema = {
  type: "object",
  required: ["holds", "total", "page", "pageSize"],
  properties: {
    holds: { type: "array", items: holdSchema },
    ...paginationMetaProperties,
  },
} as const;

/** Extending a hold (M39 T39.4b). A reason is required either way. */
export const holdExtendBodySchema = {
  type: "object",
  required: ["hours", "reason"],
  properties: {
    hours: { type: "number", exclusiveMinimum: 0, maximum: 8760 },
    reason: { type: "string", minLength: 1, maxLength: 500 },
  },
  additionalProperties: false,
} as const;

export const holdReleaseBodySchema = {
  type: "object",
  required: ["reason"],
  properties: { reason: { type: "string", minLength: 1, maxLength: 500 } },
  additionalProperties: false,
} as const;

export const holdIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

export const holdActionResponseSchema = {
  type: "object",
  required: ["ok"],
  properties: {
    ok: { type: "boolean" },
    expiresAt: { type: ["string", "null"] },
    /** True when the operator went past the shop's bounds and was allowed to. */
    overridden: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

/** Converting a hold into a line on a draft (M39 T39.4c). */
export const holdConvertBodySchema = {
  type: "object",
  required: ["orderId"],
  properties: { orderId: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;
