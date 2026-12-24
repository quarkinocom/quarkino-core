/** Request/response schemas for currency + exchange-rate administration (M29 T29.5). */

import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/** What the currencies list can be sorted and bounded by (#544 T544.4). */
export const currencyListContract = defineListContract({
  model: "Currency",
  sortable: { sortOrder: "sortOrder", code: "code", createdAt: "createdAt" },
  defaultSort: ["sortOrder", "code"],
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  // A currency's primary key is its ISO code; there is no `id` column, so the
  // default tiebreaker would order by a field that does not exist and the read
  // would 500.
  tiebreaker: "code",
  search: ["code", "name"],
  flags: { isActive: "isActive" },
});

export const currencyListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...currencyListContract.queryProperties, ...paginationQueryProperties },
} as const;

/** What the exchange rates list can be sorted and bounded by (#544 T544.4). */
export const exchangeRateListContract = defineListContract({
  model: "ExchangeRate",
  sortable: { effectiveAt: "effectiveAt", createdAt: "createdAt" },
  defaultSort: "-effectiveAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

const roundingModes = ["HALF_UP", "HALF_EVEN", "DOWN", "UP"] as const;
const symbolPositions = ["BEFORE", "AFTER"] as const;

const currencyProps = {
  code: { type: "string", minLength: 3, maxLength: 3 },
  name: { type: "string", minLength: 1, maxLength: 100 },
  symbol: { type: "string", minLength: 1, maxLength: 8 },
  minorUnit: { type: "integer", minimum: 0, maximum: 8 },
  symbolPosition: { type: "string", enum: symbolPositions },
  decimalSeparator: { type: ["string", "null"], maxLength: 4 },
  thousandSeparator: { type: ["string", "null"], maxLength: 4 },
  roundingMode: { type: "string", enum: roundingModes },
  isDefault: { type: "boolean" },
  isActive: { type: "boolean" },
  sortOrder: { type: "integer" },
} as const;

/** A currency: the `Currency` component (#20). */
export const currencyComponentSchema = {
  $id: "Currency",
  type: "object",
  properties: currencyProps,
  required: ["code", "name", "symbol", "minorUnit", "symbolPosition"],
  examples: [
    {
      code: "EUR",
      name: "Euro",
      symbol: "€",
      minorUnit: 2,
      symbolPosition: "BEFORE",
      roundingMode: "HALF_UP",
      isDefault: true,
      isActive: true,
      sortOrder: 0,
    },
  ],
} as const;

/** A currency, by reference to the `Currency` component. */
export const currencyResponseSchema = { $ref: "Currency#" } as const;

export const currencyListResponseSchema = {
  type: "object",
  properties: {
    currencies: { type: "array", items: currencyResponseSchema },
    ...paginationMetaProperties,
  },
  required: ["currencies", "total", "page", "pageSize"],
} as const;

export const createCurrencyBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: currencyProps,
  required: ["code", "name", "symbol"],
  examples: [{ code: "USD", name: "US dollar", symbol: "$", minorUnit: 2 }],
} as const;

export const updateCurrencyBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: currencyProps.name,
    symbol: currencyProps.symbol,
    minorUnit: currencyProps.minorUnit,
    symbolPosition: currencyProps.symbolPosition,
    decimalSeparator: currencyProps.decimalSeparator,
    thousandSeparator: currencyProps.thousandSeparator,
    roundingMode: currencyProps.roundingMode,
    isDefault: currencyProps.isDefault,
    isActive: currencyProps.isActive,
    sortOrder: currencyProps.sortOrder,
  },
  examples: [{ isActive: false }],
} as const;

export const currencyCodeParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { code: { type: "string", minLength: 3, maxLength: 3 } },
  required: ["code"],
} as const;

const rateSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    fromCode: { type: "string" },
    toCode: { type: "string" },
    // A decimal STRING, never a float — the rate is exact as published.
    rate: { type: "string" },
    effectiveAt: { type: "string" },
    source: { type: "string" },
  },
  required: ["fromCode", "toCode", "rate", "effectiveAt", "source"],
} as const;

export const rateResponseSchema = rateSchema;

export const rateListResponseSchema = {
  type: "object",
  properties: { rates: { type: "array", items: rateSchema }, ...paginationMetaProperties },
  required: ["rates", "total", "page", "pageSize"],
} as const;

export const createRateBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    toCode: { type: "string", minLength: 3, maxLength: 3 },
    rate: { type: "string", minLength: 1 },
    effectiveAt: { type: "string" },
  },
  required: ["toCode", "rate"],
  examples: [{ toCode: "USD", rate: "1.0856" }],
} as const;

export const rateQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...exchangeRateListContract.queryProperties,
    to: { type: "string", minLength: 3, maxLength: 3 },
    ...paginationQueryProperties,
  },
} as const;
