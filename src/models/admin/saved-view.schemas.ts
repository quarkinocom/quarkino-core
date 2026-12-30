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
import { namedSchema } from "../named-schema.js";

/** What the saved views list can be sorted and bounded by (#544 T544.4). */
export const savedViewListContract = defineListContract({
  model: "SavedView",
  sortable: { isDefault: "isDefault", name: "name", createdAt: "createdAt" },
  defaultSort: ["-isDefault", "name"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["name"],
});

/**
 * The named shape of a view's `query` (#147). Not enforced as the body's type,
 * because views saved before it hold any object: a query that carries any of
 * the three keys is checked, any other is stored as it was.
 */
export const savedViewQueryShapeDescription =
  "The view's query. The named shape is `{ filters, sort, columns }`: `filters` is an object of " +
  "the target list's own query parameters (an unknown one, or a value the list would refuse, is " +
  "a 422 at `query.filters.<name>`), `sort` the list's `sort` value and `columns` the column " +
  "keys to show. A query with none of the three keys is stored as is and cannot be counted.";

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
    withCounts: {
      type: "boolean",
      description:
        "Add `count` to each view: how many rows its list answers for it, got by running the " +
        "list itself as the caller. At most 20 views of a page are counted, each with a two-second " +
        "limit; `count` is null for the rest, for a failure or timeout, for a report favourite " +
        "and for a view whose `query` is not the named shape.",
    },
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
    query: { description: savedViewQueryShapeDescription },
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
    query: { description: savedViewQueryShapeDescription },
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

export const savedViewResponseSchema = namedSchema("SavedView", {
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
    count: {
      type: ["integer", "null"],
      description: "Only with `withCounts`: the rows the view's list answers; null if not counted.",
    },
    scope: scopeSchema,
    isDefault: { type: "boolean" },
    mine: { type: "boolean" },
    createdAt: { type: "string" },
    updatedAt: { type: "string" },
  },
} as const);

export const savedViewListResponseSchema = {
  type: "object",
  required: ["views", "total", "page", "pageSize"],
  properties: {
    views: { type: "array", items: savedViewResponseSchema },
    ...paginationMetaProperties,
  },
} as const;
