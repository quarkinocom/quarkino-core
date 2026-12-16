import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/** JSON schemas for the admin not-found queue (M47 T47.1a). */

export const notFoundPathResponseSchema = {
  type: "object",
  required: ["id", "path", "hitCount", "firstSeenAt", "lastSeenAt"],
  properties: {
    id: { type: "string" },
    path: { type: "string" },
    hitCount: { type: "integer" },
    referrer: { type: ["string", "null"] },
    firstSeenAt: { type: "string", format: "date-time" },
    lastSeenAt: { type: "string", format: "date-time" },
    dismissedAt: { type: ["string", "null"], format: "date-time" },
    dismissedAtHitCount: { type: ["integer", "null"] },
  },
} as const;

/**
 * What the broken-link queue can be sorted and bounded by.
 *
 * `hitCount` descending is the default, because the question the queue answers
 * is "which broken link is costing the most" and the answer to that is never
 * the most recent one. The two dates are the other real question — "what
 * started breaking this week" — and nothing else pretends to be useful.
 */
export const notFoundListContract = defineListContract({
  model: "NotFoundPath",
  sortable: {
    hitCount: "hitCount",
    lastSeenAt: "lastSeenAt",
    firstSeenAt: "firstSeenAt",
    path: "path",
  },
  defaultSort: ["-hitCount", "-lastSeenAt"],
  dateRanges: ["firstSeenAt", "lastSeenAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const notFoundListQuerySchema = {
  type: "object",
  properties: {
    ...notFoundListContract.queryProperties,
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
    /**
     * The queue shows undismissed paths. `true` shows what was dismissed —
     * the review, not a second queue.
     */
    dismissed: { type: "boolean", default: false },
    search: { type: "string", maxLength: 512 },
  },
  additionalProperties: false,
} as const;

export const notFoundListResponseSchema = {
  type: "object",
  required: ["notFoundPaths", "total", "page", "pageSize"],
  properties: {
    notFoundPaths: { type: "array", items: notFoundPathResponseSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const notFoundIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;
