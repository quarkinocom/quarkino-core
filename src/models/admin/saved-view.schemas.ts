/**
 * Schemas for saved views (M21 T21.4). `query` is opaque JSON the backend
 * stores + echoes untouched (an empty schema passes any JSON through).
 */
import {
  OPEN_REASON,
  openValue,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/** What the saved views list can be sorted and bounded by (#544 T544.4). */
export const savedViewListContract = defineListContract({
  model: "SavedView",
  sortable: { isDefault: "isDefault", name: "name", createdAt: "createdAt" },
  defaultSort: ["-isDefault", "name"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["name"],
});

const scopeSchema = { type: "string", enum: ["PRIVATE", "ROLE", "ALL"] } as const;

/**
 * Which screen a view belongs to. `reports` is the one whose views are gated
 * one by one (#406): each names a report, and is reachable while that report is.
 */
const resourceSchema = {
  type: "string",
  description:
    "The admin screen the view belongs to, such as `orders` or `entries`. `reports` holds " +
    "report favourites: `query` is `{ reportKey, …the report's own query }`, and a view is " +
    "listed and usable only while the caller may run that report.",
} as const;

export const listSavedViewsQuerySchema = {
  type: "object",
  required: ["resource"],
  properties: {
    ...savedViewListContract.queryProperties,
    resource: resourceSchema,
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

export const createSavedViewBodySchema = {
  type: "object",
  required: ["resource", "name", "query"],
  properties: {
    resource: resourceSchema,
    name: { type: "string", minLength: 1, maxLength: 120 },
    query: {},
    scope: scopeSchema,
    isDefault: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

export const updateSavedViewBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120 },
    query: {},
    scope: scopeSchema,
  },
  additionalProperties: false,
} as const;

export const savedViewIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string" } },
  additionalProperties: false,
} as const;

export const savedViewResponseSchema = {
  type: "object",
  required: [
    "id",
    "resource",
    "name",
    "query",
    "scope",
    "isDefault",
    "mine",
    "createdAt",
    "updatedAt",
  ],
  properties: {
    id: { type: "string" },
    resource: { type: "string" },
    name: { type: "string" },
    query: openValue(OPEN_REASON.savedViewQuery),
    scope: scopeSchema,
    isDefault: { type: "boolean" },
    mine: { type: "boolean" },
    createdAt: { type: "string" },
    updatedAt: { type: "string" },
  },
} as const;

export const savedViewListResponseSchema = {
  type: "object",
  required: ["views", "total", "page", "pageSize"],
  properties: {
    views: { type: "array", items: savedViewResponseSchema },
    ...paginationMetaProperties,
  },
} as const;
