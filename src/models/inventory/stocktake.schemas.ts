import {
  actorSchema,
  openResponse,
  paginationMetaProperties,
  paginationQueryProperties,
} from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { defineListContract, SEARCH_MAX_CHARS } from "../../utils/list-query.js";
import { adminUnitSchema, reasonLabelProperties } from "./inventory.schemas.js";
import { namedSchema } from "../named-schema.js";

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

/** The movements of one unit, newest first (#93): the answer to "why is this three?". */
export const unitMovementListContract = defineListContract({
  model: "StockMovement",
  sortable: { occurredAt: "occurredAt", quantity: "quantity" },
  defaultSort: "-occurredAt",
  dateRanges: ["occurredAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;

export const unitMovementQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...paginationQueryProperties,
    ...unitMovementListContract.queryProperties,
    reasonKey: { ...ID, description: "Only the movements filed under this reason." },
  },
} as const;

export const unitMovementListResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["movements", "balance", "total", "page", "pageSize"],
  properties: {
    /** What every movement of the unit adds up to, whatever the filter. */
    balance: { type: "integer", description: "The sum of all the unit's movements." },
    movements: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "quantity",
          "kind",
          "reason",
          "occurredAt",
          "actor",
          "note",
          "documentType",
          "documentId",
          "inventoryItemId",
          "location",
        ],
        properties: {
          id: { type: "string" },
          quantity: { type: "integer", description: "Positive came in, negative went out." },
          kind: { type: "string" },
          reason: {
            type: "object",
            additionalProperties: false,
            required: ["key", "name", "label", "labelKey"],
            properties: {
              key: { type: "string" },
              name: { type: "string" },
              ...reasonLabelProperties,
            },
          },
          occurredAt: { type: "string", format: "date-time" },
          /** Who recorded it; null for one the system wrote. */
          actor: { anyOf: [actorSchema, { type: "null" }] },
          note: { type: ["string", "null"] },
          /** What caused it, such as `order` and that order's id. */
          documentType: { type: ["string", "null"] },
          documentId: { type: ["string", "null"] },
          /** The piece that moved, for a unit tracked by serial. */
          inventoryItemId: { type: ["string", "null"] },
          location: {
            type: "object",
            additionalProperties: false,
            required: ["id", "key", "name"],
            properties: {
              id: { type: "string" },
              key: { type: "string" },
              name: { type: "string" },
            },
            description: "The place it came into or left, a retired one included.",
          },
        },
      },
    },
    ...paginationMetaProperties,
  },
} as const;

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
    locationId: {
      ...ID,
      description:
        "Only the units this location holds, each with what it holds there in " +
        "`quantityAtLocation`. `stock` and the sort still read the unit's whole stock.",
    },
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
        required: [...adminUnitSchema.required, "product", "quantityAtLocation"],
        properties: {
          ...adminUnitSchema.properties,
          product: productSchema,
          quantityAtLocation: {
            type: ["integer", "null"],
            description: "What the location of `locationId` holds; null without that filter.",
          },
        },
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

const stocktakeSchema = namedSchema("Stocktake", {
  type: "object",
  additionalProperties: false,
  required: [
    "id",
    "state",
    "note",
    "location",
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
    /** The place counted; null on a count opened before counts had one, which is of every place. */
    location: {
      type: ["object", "null"],
      additionalProperties: false,
      required: ["id", "key", "name"],
      properties: { id: { type: "string" }, key: { type: "string" }, name: { type: "string" } },
    },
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
} as const);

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
    stockLocationId: {
      ...ID,
      description:
        "The place counted; the organisation's default location when left out. What is expected, " +
        "what moved and every correction are that place's.",
    },
    productUnitIds: {
      type: "array",
      minItems: 1,
      maxItems: 500,
      uniqueItems: true,
      items: ID,
      description:
        "Count only these units. Without it, every unit whose quantity is tracked at the default " +
        "location, and at another the ones it holds.",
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
          countedAt: {
            type: ["string", "null"],
            format: "date-time",
            description:
              "When it was counted, for a count taken offline. Not in the future and not before the stocktake opened; absent means now.",
          },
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
