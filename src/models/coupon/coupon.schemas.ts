/** JSON schemas for the admin coupon API. */
import { labelFilterQueryProperty } from "../labels/label.schemas.js";
import { OPEN_REASON, openResponse, paginationMetaProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { paginationQueryProperties } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

const ruleSchema = {
  type: "object",
  required: ["type"],
  properties: {
    type: { type: "string", examples: ["PERCENTAGE", "MIN_TOTAL"] },
    config: openResponse(OPEN_REASON.featureConfig),
  },
  additionalProperties: false,
} as const;

const couponSchema = {
  type: "object",
  required: ["id", "code", "isActive", "rules", "timesUsed", "createdAt"],
  properties: {
    id: { type: "string" },
    code: { type: "string" },
    description: { type: ["string", "null"] },
    isActive: { type: "boolean" },
    rules: { type: "array", items: ruleSchema },
    /**
     * Which rulebook backs this code, and the version governing it (#830).
     *
     * `rulebookPublishedVersionId: null` is the ONLY state in which `rules`
     * above is what the cart evaluates. With a published version the column is
     * retained and decides nothing — which is why `PATCH … { rules }` is a 409
     * rather than a 200 echoing a value nobody reads.
     */
    rulebookId: { type: "string" },
    rulebookPublishedVersionId: { type: ["string", "null"] },
    timesUsed: { type: "integer" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

export const createCouponBodySchema = {
  type: "object",
  required: ["code", "rules"],
  properties: {
    code: { type: "string", minLength: 1, maxLength: 64, examples: ["PRIVATE10"] },
    description: { type: ["string", "null"], maxLength: 500 },
    isActive: { type: "boolean", default: true },
    rules: { type: "array", items: ruleSchema, default: [] },
  },
  additionalProperties: false,
} as const;

export const updateCouponBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    code: { type: "string", minLength: 1, maxLength: 64 },
    description: { type: ["string", "null"], maxLength: 500 },
    isActive: { type: "boolean" },
    rules: { type: "array", items: ruleSchema },
  },
  additionalProperties: false,
} as const;

/** What the coupons list can be sorted and bounded by (#544 T544.4). */
export const couponListContract = defineListContract({
  model: "Coupon",
  sortable: { createdAt: "createdAt", code: "code", timesUsed: "timesUsed" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["code", "description"],
});

export const couponListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...couponListContract.queryProperties,
    label: labelFilterQueryProperty,
    ...paginationQueryProperties,
  },
} as const;

export const couponResponseSchema = {
  type: "object",
  required: ["coupon"],
  properties: { coupon: couponSchema },
} as const;

export const couponListResponseSchema = {
  type: "object",
  required: ["coupons", "total", "page", "pageSize"],
  properties: { coupons: { type: "array", items: couponSchema }, ...paginationMetaProperties },
} as const;

export const couponIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;
