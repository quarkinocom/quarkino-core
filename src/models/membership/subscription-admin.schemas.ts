import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { subscriptionResponseSchema } from "./plan.schemas.js";

/**
 * Memberships across customers (#1470 D8): the list an operator opens to see
 * who holds what, who is about to lose it and who was given it. A customer's
 * own memberships, and granting or revoking one, stay on the customer.
 */

export const subscriptionListContract = defineListContract({
  model: "Subscription",
  sortable: { createdAt: "createdAt", startsAt: "startsAt", endsAt: "endsAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const listMembershipsQuerySchema = {
  type: "object",
  properties: {
    ...subscriptionListContract.queryProperties,
    planId: { type: "string", minLength: 1, maxLength: 40 },
    status: { type: "string", enum: ["PENDING", "ACTIVE", "EXPIRED", "CANCELLED", "SUSPENDED"] },
    source: { type: "string", enum: ["PURCHASED", "GRANTED"] },
    userId: { type: "string", minLength: 1, maxLength: 40 },
    expiringBefore: {
      type: "string",
      format: "date-time",
      description:
        "Memberships whose end is before this instant. One with no end never matches. Add " +
        "`status=ACTIVE` for the ones still running.",
    },
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

export const membershipRowSchema = {
  ...subscriptionResponseSchema,
  required: [...subscriptionResponseSchema.required, "userId"],
  properties: {
    ...subscriptionResponseSchema.properties,
    userId: {
      type: "string",
      description: "The customer. Their name and address are on the customer, not here.",
    },
  },
} as const;

export const listMembershipsResponseSchema = {
  type: "object",
  required: ["subscriptions", "total", "page", "pageSize"],
  properties: {
    subscriptions: { type: "array", items: membershipRowSchema },
    ...paginationMetaProperties,
  },
} as const;
