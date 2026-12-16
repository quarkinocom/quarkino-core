/** Request/response schemas for authored per-currency prices (M29 T29.9). */
import { paginationMetaProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { paginationQueryProperties } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/** What the entry prices list can be sorted and bounded by (#544 T544.4). */
export const entryPriceListContract = defineListContract({
  model: "EntryPrice",
  sortable: { currencyCode: "currencyCode", createdAt: "createdAt" },
  defaultSort: ["currencyCode"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

export const entryPriceListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...entryPriceListContract.queryProperties, ...paginationQueryProperties },
} as const;

const entryPriceSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    currencyCode: { type: "string" },
    priceListId: { type: ["string", "null"] },
    /** The unit this price overrides the product's for; null on the product's own price. */
    productUnitId: { type: ["string", "null"] },
    amountMinor: { type: "integer" },
    compareAtMinor: { type: ["integer", "null"] },
    validFrom: { type: ["string", "null"] },
    validTo: { type: ["string", "null"] },
    onSale: { type: "boolean" },
  },
  required: ["id", "currencyCode", "amountMinor"],
} as const;

export const entryPriceListResponseSchema = {
  type: "object",
  properties: {
    prices: { type: "array", items: entryPriceSchema },
    /** The base `price_cents` these rows override, for the authoring screen. */
    base: {
      type: "object",
      properties: {
        amountMinor: { type: ["integer", "null"] },
        compareAtMinor: { type: ["integer", "null"] },
      },
    },
    ...paginationMetaProperties,
  },
  required: ["prices", "base", "total", "page", "pageSize"],
} as const;

export const entryPriceResponseSchema = {
  type: "object",
  properties: { price: entryPriceSchema },
  required: ["price"],
} as const;

export const saveEntryPriceBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    currencyCode: { type: "string", minLength: 3, maxLength: 3 },
    amountMinor: { type: "integer" },
    compareAtMinor: { type: ["integer", "null"] },
    priceListId: { type: ["string", "null"] },
    /** One of the product's units: the price is written as that unit's override. */
    productUnitId: { type: ["string", "null"], maxLength: 64 },
    validFrom: { type: ["string", "null"] },
    validTo: { type: ["string", "null"] },
  },
  required: ["currencyCode", "amountMinor"],
  examples: [{ currencyCode: "USD", amountMinor: 139000, compareAtMinor: 159000 }],
} as const;

export const entryPriceParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1 },
    priceId: { type: "string", minLength: 1 },
  },
  required: ["id", "priceId"],
} as const;
