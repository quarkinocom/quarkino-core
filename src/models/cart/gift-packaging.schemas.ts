import { MONEY_AMOUNT_MAX } from "../../lib/money/amount-ceiling.js";
import { namedSchema } from "../named-schema.js";

/** The shop's gift packaging options, as an operator manages them. */

const priceSchema = {
  type: "object",
  required: ["currencyCode", "amountMinor"],
  properties: {
    currencyCode: { type: "string", pattern: "^[A-Z]{3}$", maxLength: 3 },
    amountMinor: { type: "integer", minimum: 0, maximum: MONEY_AMOUNT_MAX },
  },
  additionalProperties: false,
} as const;

export const giftPackagingOptionSchema = namedSchema("GiftPackagingOption", {
  type: "object",
  required: [
    "id",
    "key",
    "name",
    "nameKey",
    "imageAssetId",
    "isActive",
    "position",
    "prices",
    "missingCurrencies",
    "createdAt",
    "updatedAt",
  ],
  properties: {
    id: { type: "string" },
    key: { type: "string" },
    name: { type: "string" },
    /** A catalogue key read in the buyer's language, with `name` as its fallback. */
    nameKey: { type: ["string", "null"] },
    imageAssetId: { type: ["string", "null"] },
    isActive: { type: "boolean" },
    /** Lowest first; the lowest active one is the default. */
    position: { type: "integer" },
    prices: { type: "array", items: priceSchema },
    /** Active currencies with no price: a basket in one of them is not offered this option. */
    missingCurrencies: { type: "array", items: { type: "string" } },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const);

export const giftPackagingListResponseSchema = {
  type: "object",
  required: ["options"],
  properties: { options: { type: "array", items: giftPackagingOptionSchema } },
} as const;

export const giftPackagingEnvelopeSchema = {
  type: "object",
  required: ["option"],
  properties: { option: giftPackagingOptionSchema },
} as const;

const optionProperties = {
  // Kept in lower case by the service, so `Box` and `box` are one key.
  key: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$", maxLength: 64 },
  name: { type: "string", minLength: 1, maxLength: 160 },
  nameKey: { type: ["string", "null"], pattern: "^[a-z0-9_]+(\\.[a-z0-9_]+)+$", maxLength: 128 },
  imageAssetId: { type: ["string", "null"], minLength: 1, maxLength: 64 },
  isActive: { type: "boolean" },
  position: { type: "integer", minimum: 0, maximum: 10_000 },
  /** One price per currency; on an edit, the whole list, replacing the old one. */
  prices: { type: "array", maxItems: 50, items: priceSchema },
} as const;

export const createGiftPackagingBodySchema = {
  type: "object",
  required: ["key", "name"],
  properties: optionProperties,
  additionalProperties: false,
} as const;

export const updateGiftPackagingBodySchema = {
  type: "object",
  minProperties: 1,
  properties: optionProperties,
  additionalProperties: false,
} as const;

export const giftPackagingIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;
