import { paginationMetaProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/** The operator's view of an outbound link check (M65 T65.5, #503). */

export const linkCheckResultListContract = defineListContract({
  model: "LinkCheckResult",
  sortable: { url: "url", outcome: "outcome", statusCode: "statusCode", checkedAt: "checkedAt" },
  defaultSort: ["outcome", "url"],
  dateRanges: ["checkedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const linkCheckRunIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

/**
 * The runs, newest first, and deliberately nothing to filter or sort by.
 *
 * A run has no attribute an operator would search on: it is theirs, it is
 * dated, and the newest is the one that matters. `defineListContract` with an
 * empty `sortable` would be a contract declaring nothing, so this list declares
 * its absence instead — see `linkCheckRunListContract`.
 */
export const linkCheckRunListQuerySchema = {
  type: "object",
  properties: {
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

const runProperties = {
  id: { type: "string" },
  status: { type: "string", enum: ["PENDING", "RUNNING", "COMPLETED", "FAILED"] },
  startedAt: { type: ["string", "null"], format: "date-time" },
  finishedAt: { type: ["string", "null"], format: "date-time" },
  checkedCount: { type: "integer" },
  reachableCount: { type: "integer" },
  brokenCount: { type: "integer" },
  refusedCount: { type: "integer" },
  internalCount: { type: "integer" },
  failureReason: { type: ["string", "null"] },
  createdAt: { type: "string", format: "date-time" },
} as const;

export const linkCheckRunResponseSchema = {
  type: "object",
  properties: { data: { type: "object", properties: runProperties } },
} as const;

/**
 * Paginated, and not because the list is long today.
 *
 * Runs are `retained` — the value of a check is entirely comparative, so
 * nothing deletes them by a clock — which makes this a list that grows for as
 * long as the instance runs. That is exactly the shape
 * `list-pagination-contract.test.ts` exists to catch.
 */
export const linkCheckRunListResponseSchema = {
  type: "object",
  required: ["runs", "total", "page", "pageSize"],
  properties: {
    runs: { type: "array", items: { type: "object", properties: runProperties } },
    ...paginationMetaProperties,
  },
} as const;

/**
 * 🔴 The findings are NOT here, and that is the bound talking.
 *
 * A run reads up to `MAX_ENTRIES_PER_RUN` entries contributing up to
 * `MAX_URLS_PER_ENTRY` links each, so "the results" is a list that can reach
 * five figures. Nesting it in the run would be an unpaginated array whose size
 * is set by how much content the instance has — and the narrowing an operator
 * actually wants (show me the broken ones) has nowhere to live. They are their
 * own list at `/checks/:id/results`.
 */
export const linkCheckRunDetailResponseSchema = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: {
        ...runProperties,
        /**
         * ⚠️ Stated where an operator reads it: entry bodies only, and the
         * instance's single storefront address. A surface silently omitted
         * reads as a surface with no broken links.
         */
        coverage: { type: "string" },
      },
    },
  },
} as const;

const resultProperties = {
  id: { type: "string" },
  url: { type: "string" },
  outcome: { type: "string", enum: ["REACHABLE", "BROKEN", "REFUSED", "INTERNAL"] },
  statusCode: { type: ["integer", "null"] },
  reason: { type: ["string", "null"] },
  entryId: { type: ["string", "null"] },
  checkedAt: { type: "string", format: "date-time" },
} as const;

export const linkCheckResultListQuerySchema = {
  type: "object",
  properties: {
    ...linkCheckResultListContract.queryProperties,
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 50 },
    /** The narrowing an operator opens this screen to make. */
    outcome: { type: "string", enum: ["REACHABLE", "BROKEN", "REFUSED", "INTERNAL"] },
  },
  additionalProperties: false,
} as const;

export const linkCheckResultListResponseSchema = {
  type: "object",
  required: ["results", "total", "page", "pageSize"],
  properties: {
    results: { type: "array", items: { type: "object", properties: resultProperties } },
    ...paginationMetaProperties,
  },
} as const;
