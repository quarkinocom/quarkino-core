import {
  actorSchema,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { defineListContract, SEARCH_MAX_CHARS } from "../../utils/list-query.js";
import { adminUnitSchema } from "./inventory.schemas.js";

/** Stock across products, and the count of it (D5 of #1470). */

export const stockOverviewListContract = defineListContract({
  model: "ProductUnit",
  sortable: { quantity: "quantity", code: "code", createdAt: "createdAt" },
  // The emptiest shelf first: the list is read to find what to order.
  defaultSort: "quantity",
});

export const stocktakeListContract = defineListContract({
  model: "Stocktake",
  sortable: { openedAt: "openedAt", completedAt: "completedAt" },
  defaultSort: "-openedAt",
  dateRanges: ["openedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const stocktakeLineListContract = defineListContract({
  model: "StocktakeLine",
  sortable: { createdAt: "createdAt", countedAt: "countedAt", adjustment: "adjustment" },
  defaultSort: "createdAt",
});

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;

/** The product a unit is of; null when its entry is in the trash. */
const productSchema = {
  type: ["object", "null"],
  additionalProperties: false,
  required: ["entryId", "title"],
  properties: { entryId: { type: "string" }, title: { type: "string" } },
} as const;

export const stockOverviewQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...paginationQueryProperties,
    ...stockOverviewListContract.queryProperties,
    q: {
      type: "string",
      maxLength: SEARCH_MAX_CHARS,
      description: "Part of a unit's code or of its product's title, in any language.",
    },
    stock: {
      type: "string",
      enum: ["low", "out"],
      description:
        "`low`: at or under the unit's low-stock threshold, as the alert counts it. `out`: a " +
        "unit whose quantity is tracked and is nought.",
    },
    includeRetired: { type: "boolean", default: false },
  },
} as const;

export const stockOverviewResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["units", "total", "page", "pageSize"],
  properties: {
    units: {
      type: "array",
      items: {
        ...adminUnitSchema,
        required: [...adminUnitSchema.required, "product"],
        properties: { ...adminUnitSchema.properties, product: productSchema },
      },
    },
    ...paginationMetaProperties,
  },
} as const;

export const stocktakeParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: ID },
} as const;

export const stocktakeListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...paginationQueryProperties,
    ...stocktakeListContract.queryProperties,
    state: { type: "string", enum: ["OPEN", "COMPLETED", "ABANDONED"] },
  },
} as const;

const stocktakeSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "id",
    "state",
    "note",
    "openedAt",
    "completedAt",
    "openedBy",
    "closedBy",
    "lines",
    "linesCounted",
    "linesAdjusted",
  ],
  properties: {
    id: { type: "string" },
    state: { type: "string", enum: ["OPEN", "COMPLETED", "ABANDONED"] },
    note: { type: ["string", "null"] },
    openedAt: { type: "string", format: "date-time" },
    completedAt: { type: ["string", "null"], format: "date-time" },
    openedBy: { anyOf: [actorSchema, { type: "null" }] },
    /** Who completed or abandoned it. */
    closedBy: { anyOf: [actorSchema, { type: "null" }] },
    lines: { type: "integer" },
    linesCounted: { type: "integer" },
    /** How many lines the close wrote a movement for; 0 while it is open. */
    linesAdjusted: { type: "integer" },
  },
} as const;

export const stocktakeResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["stocktake"],
  properties: { stocktake: stocktakeSchema },
} as const;

export const stocktakeListResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["stocktakes", "total", "page", "pageSize"],
  properties: {
    stocktakes: { type: "array", items: stocktakeSchema },
    ...paginationMetaProperties,
  },
} as const;

export const stocktakeLineQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...paginationQueryProperties,
    ...stocktakeLineListContract.queryProperties,
    counted: { type: "boolean", description: "Only the lines that were, or were not, counted." },
    adjusted: {
      type: "boolean",
      description: "Only the lines the close wrote, or did not write, a movement for.",
    },
  },
} as const;

export const stocktakeLineListResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["lines", "total", "page", "pageSize"],
  properties: {
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "productUnitId",
          "inventoryItemId",
          "product",
          "code",
          "optionValues",
          "expectedAtSnapshot",
          "snapshotAt",
          "countedQuantity",
          "countedAt",
          "movedSinceSnapshot",
          "adjustment",
          "movementId",
          "discrepancy",
          "note",
        ],
        properties: {
          id: { type: "string" },
          productUnitId: { type: "string" },
          inventoryItemId: { type: ["string", "null"] },
          product: productSchema,
          code: { type: ["string", "null"] },
          optionValues: openResponse(
            "a variant's option values are keyed by the option fields of its product type, which operators define at runtime",
          ),
          /** The balance when the line was opened, and when that was. */
          expectedAtSnapshot: { type: "integer" },
          snapshotAt: { type: "string", format: "date-time" },
          countedQuantity: { type: ["integer", "null"] },
          countedAt: { type: ["string", "null"], format: "date-time" },
          /** Filled by the close: what moved while the count ran, and what reconciled it. */
          movedSinceSnapshot: { type: ["integer", "null"] },
          adjustment: { type: ["integer", "null"] },
          movementId: { type: ["string", "null"] },
          discrepancy: { type: ["string", "null"], enum: ["PRESENT_BUT_SOLD", null] },
          note: { type: ["string", "null"] },
        },
      },
    },
    ...paginationMetaProperties,
  },
} as const;

export const openStocktakeBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    note: { type: ["string", "null"], maxLength: 2000 },
    productUnitIds: {
      type: "array",
      minItems: 1,
      maxItems: 500,
      uniqueItems: true,
      items: ID,
      description: "Count only these units. Without it, every unit whose quantity is tracked.",
    },
  },
} as const;

export const recordCountsBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["counts"],
  properties: {
    counts: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["productUnitId", "countedQuantity"],
        properties: {
          productUnitId: ID,
          countedQuantity: { type: "integer", minimum: 0, maximum: 2147483647 },
          note: { type: ["string", "null"], maxLength: 2000 },
        },
      },
    },
  },
} as const;

export const recordCountsResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["recorded", "stocktake"],
  properties: { recorded: { type: "integer" }, stocktake: stocktakeSchema },
} as const;
