import { openResponse } from "../common.schemas.js";
import { pictureProperties } from "../media/media.schemas.js";
import { productCardSchema, productImageSchema } from "../catalog/catalog-public.schemas.js";

/** How many a basket's suggestions show when the client does not say. */
export const CART_SUGGESTIONS_DEFAULT = 8;
/** The most it may ask for: a row under the basket, not a catalogue. */
export const CART_SUGGESTIONS_MAX = 20;

/**
 * JSON schemas for the public cart API. Mirror the CartView in cart.service.ts.
 *
 * Fastify STRIPS anything not declared here, so every field the service adds
 * must be listed — a missing property is an invisible bug, not an error.
 *
 * The M29 T29.12 contract change (intentional; nothing consumes the API yet):
 * money is stated in a currency **object** and integer **minor units**, not
 * "cents"; VAT is gone in favour of a `tax` block that is `null` when the shop
 * charges no tax; and a cart carries a LIST of coupons.
 */

/**
 * Why a line left the basket. One list, read by the response schema below and
 * by the cart service that fills `removed`, so the contract cannot name fewer
 * reasons than the server sends: `out_of_season` (M55 T55.8 AC6) was sent for
 * a milestone while the schema said only `sold` and `removed` (#1302).
 */
export const CART_REMOVED_REASONS = ["sold", "removed", "out_of_season"] as const;
export type CartRemovedReason = (typeof CART_REMOVED_REASONS)[number];

/** The `MoneyCurrency` component, shared with every price (#1133). */
const currencySchema = { $ref: "MoneyCurrency#" } as const;

const taxSchema = {
  type: ["object", "null"],
  properties: {
    totalMinor: { type: "integer" },
    exemptAmountMinor: { type: "integer" },
    zeroRatedReason: { type: "string" },
    breakdown: {
      type: "array",
      items: {
        type: "object",
        // Deliberately NOT the rate id, the zone or the class: a customer is
        // told what they are paying, never how the shop is configured (AC9).
        required: ["key", "label", "percent", "amountMinor"],
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          percent: { type: "number" },
          amountMinor: { type: "integer" },
        },
      },
    },
  },
} as const;

const moneySchema = {
  type: "object",
  required: [
    "currency",
    "subtotalMinor",
    "chargesMinor",
    "discountMinor",
    "totalMinor",
    "netMinor",
  ],
  properties: {
    currency: currencySchema,
    subtotalMinor: { type: "integer" },
    chargesMinor: { type: "integer" },
    discountMinor: { type: "integer" },
    totalMinor: { type: "integer" },
    netMinor: { type: "integer" },
    tax: taxSchema,
    giftPackaging: { type: "boolean" },
  },
} as const;

/** The most of one thing a line may hold (#246): a typo guard, not a stock rule. */
export const CART_LINE_MAX_QUANTITY = 999;

const lineSchema = {
  type: "object",
  required: [
    "productId",
    "lineKey",
    "title",
    "slug",
    "unitPriceMinor",
    "quantity",
    "lineTotalMinor",
    "availability",
    "image",
    "path",
    "maxPerOrder",
  ],
  properties: {
    productId: { type: "string" },
    /** The picture the product's card shows, by the card's own rule; null where it has none. */
    image: productImageSchema,
    /** Where the product lives on the site, as the sitemap states it. */
    path: { type: "string" },
    /**
     * The line's own key (#246): the variant's unit id for a line of a product
     * sold by variant, the product id otherwise. What `PATCH /cart/lines/{lineKey}`
     * takes, and what a duplicate add's 409 hands back.
     */
    lineKey: { type: "string" },
    /** How many (#246). 1 for a single piece; more only for a counted unit. */
    quantity: { type: "integer", minimum: 1 },
    maxPerOrder: {
      type: ["integer", "null"],
      description:
        "The most one order may take of what this line is for, null where the shop set no cap. " +
        "More of it is refused with `cart.max_per_order`.",
    },
    /** `unitPriceMinor × quantity`, the number every basket total sums. */
    lineTotalMinor: { type: "integer" },
    /**
     * Which variant the line is for (M79 T79.5), on a line of a product sold by
     * variant and absent otherwise. `productUnitId` is what removes this line
     * and not another size's; `optionValues` is the variant's combination, by
     * option field key, and `options` the same choices in the reader's words, in
     * the product type's order, labelled as the product's page labels them.
     */
    variant: {
      type: "object",
      required: ["productUnitId", "optionValues", "options"],
      properties: {
        productUnitId: { type: "string" },
        optionValues: openResponse(
          "a variant's option values are keyed by the option fields of its product type, which operators define at runtime",
        ),
        options: {
          type: "array",
          items: {
            type: "object",
            required: ["key", "label", "value", "valueLabel"],
            properties: {
              key: { type: "string" },
              label: { type: "string" },
              value: { type: "string" },
              valueLabel: { type: "string" },
            },
          },
        },
      },
    },
    title: { type: "string" },
    slug: { type: "string" },
    unitPriceMinor: { type: "integer" },
    compareAtMinor: { type: ["integer", "null"] },
    onSale: { type: "boolean" },
    availability: { type: "string" },
  },
} as const;

/**
 * The basket: the `Cart` component (#1133). Every cart operation answers with
 * one, so a generated client names it once rather than per route.
 */
export const cartComponentSchema = {
  $id: "Cart",
  type: "object",
  required: [
    "id",
    "giftPackaging",
    "giftPackagingOptions",
    "giftPackagingOption",
    "giftPackagingDropped",
    "requiresShipping",
    "lines",
    "saved",
    "removed",
    "coupons",
    "money",
  ],
  properties: {
    id: { type: "string" },
    giftPackaging: { type: "boolean" },
    /**
     * The packaging this basket is offered: the shop's active options with a
     * price in the basket's currency, lowest position first. A price is exact,
     * never converted, so an option without one here is not listed.
     */
    giftPackagingOptions: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "name", "image", "priceMinor"],
        properties: {
          key: { type: "string" },
          name: { type: "string" },
          image: {
            type: ["object", "null"],
            required: ["url"],
            properties: { url: { type: "string" }, ...pictureProperties },
          },
          priceMinor: { type: "integer" },
        },
      },
    },
    /**
     * The packaging it gets: the chosen option, or the shop's default when
     * `giftPackaging` is true and nothing was chosen. Its price is inside
     * `money.chargesMinor`. Null for none, and for packaging no option prices.
     */
    giftPackagingOption: {
      type: ["object", "null"],
      required: ["key", "name", "priceMinor"],
      properties: {
        key: { type: "string" },
        name: { type: "string" },
        priceMinor: { type: "integer" },
      },
    },
    /** The chosen packaging stopped being offered and was taken off on this read. */
    giftPackagingDropped: {
      type: ["object", "null"],
      required: ["reason"],
      properties: { reason: { type: "string" } },
    },
    /**
     * Whether anything in this basket has to be SENT somewhere (M29 T29.15 AC1).
     *
     * 🔴 `buildCartView` has computed this on every read since M29 and it was
     * never declared here, so Fastify stripped it from every response (#840).
     * The one thing its own doc comment says it is for — letting checkout stop
     * asking for an address and a courier on an all-digital basket — was the
     * thing it could not do, and the test that "covered" it called
     * `buildCartView` as a SERVICE, below the layer that strips.
     *
     * It is the cart's answer rather than a per-line one on purpose: the
     * decision checkout makes is about the basket, and `kind` is the internal
     * line vocabulary. A client that had to reduce `kind` over the lines would
     * be reimplementing `basketRequiresShipping` from a field this surface
     * deliberately does not publish.
     */
    requiresShipping: { type: "boolean" },
    note: { type: ["string", "null"] },
    lines: { type: "array", items: lineSchema },
    /**
     * The lines saved for later, each as a basket line reads, at today's price,
     * and in no total, hold or checkout. `PATCH /cart/lines/{lineKey}` with
     * `saved` moves a line either way; adding a saved unit brings it back. One
     * whose piece is gone, sold or out of season is left out until it is back.
     */
    saved: { type: "array", items: lineSchema },
    removed: {
      type: "array",
      items: {
        type: "object",
        required: ["productEntryId", "reason"],
        properties: {
          productEntryId: { type: "string" },
          /** The variant the removed line was for, where it was one. */
          productUnitId: { type: "string" },
          reason: { type: "string", enum: CART_REMOVED_REASONS },
        },
      },
    },
    repriced: {
      type: "array",
      items: {
        type: "object",
        required: ["productEntryId", "fromMinor", "toMinor"],
        properties: {
          productEntryId: { type: "string" },
          /** The variant whose line was repriced, where it was one. */
          productUnitId: { type: "string" },
          fromMinor: { type: "integer" },
          toMinor: { type: "integer" },
        },
      },
    },
    coupons: {
      type: "array",
      items: {
        type: "object",
        required: ["code", "discountMinor"],
        properties: {
          code: { type: "string" },
          description: { type: ["string", "null"] },
          discountMinor: { type: "integer" },
          freeShipping: { type: "boolean" },
        },
      },
    },
    couponsDropped: {
      type: "array",
      items: {
        type: "object",
        required: ["reason"],
        properties: { code: { type: ["string", "null"] }, reason: { type: "string" } },
      },
    },
    money: moneySchema,
  },
} as const;

export const cartResponseSchema = {
  type: "object",
  required: ["cart"],
  properties: { cart: { $ref: "Cart#" } },
} as const;

export const addLineBodySchema = {
  type: "object",
  required: ["productId"],
  properties: {
    productId: { type: "string", minLength: 1 },
    /** Which variant; required when the product is sold by variant (M79 T79.5). */
    productUnitId: { type: "string", minLength: 1, maxLength: 64 },
    /** How many (#246); 1 when left out. More than one needs a counted unit. */
    quantity: { type: "integer", minimum: 1, maximum: CART_LINE_MAX_QUANTITY },
  },
  additionalProperties: false,
} as const;

/** Names one line by the `lineKey` the cart answers with (#246). */
export const lineKeyParamsSchema = {
  type: "object",
  required: ["lineKey"],
  properties: { lineKey: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

/** A line's new quantity; `0` removes the line (#246). */
export const setLineQuantityBodySchema = {
  type: "object",
  // A quantity, a unit to swap to, or both; or `saved`, alone.
  anyOf: [{ required: ["quantity"] }, { required: ["productUnitId"] }, { required: ["saved"] }],
  not: {
    anyOf: [{ required: ["saved", "quantity"] }, { required: ["saved", "productUnitId"] }],
  },
  properties: {
    saved: {
      type: "boolean",
      description:
        "`true` sets the line aside for later: out of the basket, its money and its hold, into the cart's `saved`. `false` brings a saved line back, through every check `POST /cart/lines` makes, at today's price. Sent alone.",
    },
    quantity: { type: "integer", minimum: 0, maximum: CART_LINE_MAX_QUANTITY },
    productUnitId: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description:
        "Another unit of the line's product to swap the line to (a size M becomes an L), with the line's quantity unless `quantity` is sent too.",
    },
  },
  additionalProperties: false,
} as const;

/** `GET /cart/suggestions`: how many, and in what currency the cards are priced. */
export const cartSuggestionsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    limit: {
      type: "integer",
      minimum: 1,
      maximum: CART_SUGGESTIONS_MAX,
      description: `How many cards at most. ${CART_SUGGESTIONS_DEFAULT} when omitted.`,
    },
    currency: {
      type: "string",
      minLength: 3,
      maxLength: 3,
      description: "Display the prices in this currency, as on the product list.",
    },
  },
} as const;

export const cartSuggestionsResponseSchema = {
  type: "object",
  required: ["suggestions"],
  additionalProperties: false,
  properties: {
    suggestions: {
      type: "array",
      maxItems: CART_SUGGESTIONS_MAX,
      description:
        "Products to offer beside this basket, as the product list's cards: first those saved " +
        "together with the basket's, then those sharing its collections and brands. Only the " +
        "basket's own shop, never a product in the basket or saved for later, never one sold " +
        "or one this reader may not see. Empty for an empty basket or one with nothing related.",
      items: productCardSchema,
    },
  },
} as const;

/** Narrows a removal to one variant's line. */
export const removeLineQuerySchema = {
  type: "object",
  properties: { productUnitId: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

export const giftBodySchema = {
  type: "object",
  // One of the three; `giftPackaging` is no longer required since a key may name the option.
  anyOf: [
    { required: ["giftPackaging"] },
    { required: ["giftPackagingKey"] },
    { required: ["note"] },
  ],
  properties: {
    giftPackaging: { type: "boolean" },
    giftPackagingKey: { type: ["string", "null"], minLength: 1, maxLength: 64 },
    note: { type: ["string", "null"], maxLength: 500 },
  },
  additionalProperties: false,
} as const;

export const applyCouponBodySchema = {
  type: "object",
  required: ["code"],
  properties: { code: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;

export const productIdParamsSchema = {
  type: "object",
  required: ["productId"],
  properties: { productId: { type: "string" } },
  additionalProperties: false,
} as const;

export const couponCodeParamsSchema = {
  type: "object",
  required: ["code"],
  properties: { code: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
} as const;
