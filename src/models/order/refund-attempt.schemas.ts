import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/**
 * The refund-attempt queue and its resolution (M68 T68.2, #678).
 *
 * Its own schema file rather than more keys in `order.schemas.ts`: an attempt
 * is a record of money leaving, addressed by its own id and worked from a queue
 * that spans orders, and a milestone that adds a file cannot conflict with a
 * milestone that adds another one.
 */

export const refundAttemptListContract = defineListContract({
  model: "OrderRefundAttempt",
  sortable: { claimedAt: "claimedAt", amountMinor: "amountMinor" },
  // Oldest first — `claimedAt` without the `-` prefix — like the claim queue:
  // what has been sitting longest is what is at risk. Most admin lists default
  // to newest first because they are logs; this is a work queue.
  defaultSort: "claimedAt",
  dateRanges: ["claimedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["refundRef"],
});

export const refundAttemptQueueQuerySchema = {
  type: "object",
  properties: {
    /**
     * How old a `PENDING` attempt must be before it counts as stuck.
     *
     * Left out, it is the time a call can still be answered in
     * (`REFUND_IN_FLIGHT_MS`): from then on the attempt holds its order's
     * refunds back (#254), so an operator has to see it. A refund claimed
     * seconds ago is a call still in flight, and putting it in front of an
     * operator invites them to resolve something that is about to answer for
     * itself. `ERROR` needs no threshold — it has already failed to answer.
     */
    stalePendingMinutes: { type: "integer", minimum: 1, maximum: 20_160 },
    ...refundAttemptListContract.queryProperties,
    // Without these the closed set refused `page`, and nothing past the first
    // page of the queue could be read.
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

export const refundAttemptIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 40 } },
  additionalProperties: false,
} as const;

export const resolveRefundAttemptBodySchema = {
  type: "object",
  required: ["outcome", "note"],
  properties: {
    /**
     * What the provider's statement said. Two values, and neither is "release"
     * — an operator records what they found out, and the money follows from
     * that. A verb here would make it a button that gives money back, which is
     * the design #678 explicitly does not want.
     */
    outcome: { type: "string", enum: ["SUCCEEDED", "FAILED"] },
    /**
     * The evidence. Required and bounded, never blank — a money decision taken
     * on somebody's word with no note is the database access this endpoint
     * exists to replace.
     */
    note: { type: "string", minLength: 1, maxLength: 2000 },
    /**
     * The gateway's own reference, if they were given one while asking
     * (#677 AC 6). Recorded as entered by a person, never as reported by the
     * gateway.
     */
    refundRef: { type: "string", minLength: 1, maxLength: 200 },
  },
  additionalProperties: false,
} as const;

/** One attempt as an operator reads it. No gateway tokens: see below. */
export const refundAttemptSchema = {
  type: "object",
  required: ["id", "orderId", "orderNumber", "outcome", "amountMinor", "currency", "claimedAt"],
  properties: {
    id: { type: "string" },
    orderId: { type: "string" },
    orderNumber: { type: "string" },
    outcome: { type: "string" },
    amountMinor: { type: "integer" },
    currency: { type: "string" },
    providerKey: { type: "string" },
    /**
     * The gateway's own id for the refund, and where it came from (#677 AC 7).
     *
     * Present on this surface, unlike in the customer's data export: it is not
     * a credential, it is the handle a reconciliation joins on, and the whole
     * point of #677 is that an operator can quote it to the provider. The
     * PAYMENT's `providerRef` and the idempotency key stay out — those are what
     * we sent, not what the gateway called what it did.
     */
    refundRef: { type: ["string", "null"] },
    refundRefSource: { type: ["string", "null"] },
    failureReason: { type: ["string", "null"] },
    claimedAt: { type: "string", format: "date-time" },
    /** When the GATEWAY answered. Null on exactly the rows this queue returns. */
    answeredAt: { type: ["string", "null"], format: "date-time" },
    /** When a PERSON decided. Never set at the same time as `answeredAt`. */
    resolvedAt: { type: ["string", "null"], format: "date-time" },
    resolvedByActorId: { type: ["string", "null"] },
    resolutionNote: { type: ["string", "null"] },
  },
  additionalProperties: false,
} as const;

export const refundAttemptQueueResponseSchema = {
  type: "object",
  required: ["attempts", "total", "page", "pageSize"],
  properties: {
    attempts: { type: "array", items: refundAttemptSchema },
    ...paginationMetaProperties,
  },
  additionalProperties: false,
} as const;

export const refundAttemptResponseSchema = {
  type: "object",
  required: ["attempt"],
  properties: { attempt: refundAttemptSchema },
  additionalProperties: false,
} as const;
