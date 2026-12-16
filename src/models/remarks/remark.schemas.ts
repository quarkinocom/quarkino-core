import { actorSchema } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/** JSON schemas for the admin remarks API (M37 T37.3a). */

const remarkSchema = {
  type: "object",
  required: ["id", "targetType", "targetId", "authorId", "body", "isPinned", "createdAt"],
  properties: {
    id: { type: "string" },
    targetType: { type: "string" },
    targetId: { type: "string" },
    authorId: { type: "string" },
    author: actorSchema,
    body: { type: "string" },
    isPinned: { type: "boolean" },
    threadRootId: { type: ["string", "null"] },
    parentId: { type: ["string", "null"] },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

/** Pinned first, then newest — the order the index already serves. */
export const remarkListContract = defineListContract({
  model: "Remark",
  sortable: { createdAt: "createdAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const remarkTargetParamsSchema = {
  type: "object",
  required: ["targetType", "targetId"],
  properties: {
    targetType: { type: "string", examples: ["order", "entry", "user", "case"] },
    targetId: { type: "string", minLength: 1, maxLength: 200 },
  },
  additionalProperties: false,
} as const;

export const remarkIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 200 } },
  additionalProperties: false,
} as const;

export const listRemarksQuerySchema = {
  type: "object",
  properties: {
    ...remarkListContract.queryProperties,
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

export const createRemarkBodySchema = {
  type: "object",
  required: ["body"],
  properties: {
    body: { type: "string", minLength: 1, maxLength: 5000 },
    parentId: { type: "string", minLength: 1, maxLength: 200 },
    isPinned: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

export const updateRemarkBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    body: { type: "string", minLength: 1, maxLength: 5000 },
    isPinned: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

/**
 * The write response: the remark, plus which of ITS mentions went nowhere.
 *
 * A separate schema from the read one because it is the outcome of an action
 * rather than a property of the row — a list of remarks has no business
 * carrying it (M51 T51.7a, #228 AC2).
 *
 * Handles only, and never a reason: an author learning that a colleague lacks
 * `orders:manage` is a smaller disclosure than the record, but it is still one
 * (#228 AC3).
 */
export const remarkWriteResponseSchema = {
  ...remarkSchema,
  properties: {
    ...remarkSchema.properties,
    mentionsNotDelivered: { type: "array", items: { type: "string" } },
  },
} as const;

export const remarkResponseSchema = remarkSchema;

export const remarkListResponseSchema = {
  type: "object",
  required: ["remarks", "total", "page", "pageSize"],
  properties: {
    remarks: { type: "array", items: remarkSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const remarkThreadResponseSchema = {
  type: "object",
  required: ["remarks"],
  properties: { remarks: { type: "array", items: remarkSchema } },
} as const;
