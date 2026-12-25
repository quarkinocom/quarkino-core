/**
 * A resolved price, as every public surface returns it (M29 T29.9, #1133).
 *
 * Named components. The same price was inlined into every public entry and
 * every product card, so a generated storefront client had no `Price` type to
 * pass to a price component.
 *
 * One definition for both surfaces, which were not quite the same. A product
 * card's copy lacked `onSale`, which the card also carries at its top level.
 * Nothing chose that: the service builds one `PricePayload` for both, with
 * `onSale` inside, and the card's schema silently stripped it. The component
 * follows the payload, so the card now carries it in both places.
 */

/**
 * The currency an amount is in: what a client needs to format it. Shared by
 * a price and a cart's money.
 *
 * The cart's copy said more than the price's: all four fields required, and
 * `symbolPosition` one of two values. The cart's is the true one. Both are
 * built by the same currency mapper, which always sets all four and types the
 * position as `BEFORE | AFTER`. So the component promises what the mapper
 * already does, and the price's copy was only saying less.
 */
export const moneyCurrencyComponentSchema = {
  $id: "MoneyCurrency",
  type: "object",
  required: ["code", "minorUnit", "symbol", "symbolPosition"],
  properties: {
    code: { type: "string" },
    minorUnit: { type: "integer" },
    symbol: { type: "string" },
    symbolPosition: { type: "string", enum: ["BEFORE", "AFTER"] },
  },
} as const;

/** The campaign a sale price comes from, and the badge to show for it. */
export const priceCampaignComponentSchema = {
  $id: "PriceCampaign",
  type: "object",
  required: ["key", "badgeLabel", "originalMinor", "endsAt"],
  properties: {
    key: { type: "string" },
    badgeLabel: {
      type: ["string", "null"],
      description: "In the reader's language where a translation exists (#1118).",
    },
    originalMinor: { type: "integer" },
    endsAt: { type: ["string", "null"] },
  },
} as const;

/** The resolved price; null for anything that does not sell. */
export const priceComponentSchema = {
  $id: "Price",
  type: ["object", "null"],
  // What `toPublicPrice` and `toCardPrice` always write. The rest is present
  // only when it applies: `approximate` and `rateUsedAt` on a converted price,
  // `priceListId` and `campaign` when one priced it, `onSale` on the page's.
  required: [
    "amountMinor",
    "compareAtMinor",
    "currency",
    "source",
    "transactionCurrency",
    "displayMode",
  ],
  properties: {
    amountMinor: { type: "integer" },
    compareAtMinor: { type: ["integer", "null"] },
    currency: { $ref: "MoneyCurrency#" },
    source: { type: "string", enum: ["price_list", "authored", "converted", "base"] },
    approximate: { type: "boolean" },
    transactionCurrency: { type: "string" },
    /**
     * When the rate behind a converted price was observed (#980) — present
     * only when `source` is `converted`. The shop applies no maximum age to a
     * rate, because refusing to show a price is worse than showing an old
     * conversion of it; this is how a reader tells the two apart.
     */
    rateUsedAt: { type: "string", format: "date-time" },
    onSale: { type: "boolean" },
    displayMode: { type: "string", enum: ["INCLUSIVE", "EXCLUSIVE"] },
    priceListId: { type: "string" },
    campaign: { $ref: "PriceCampaign#" },
  },
} as const;

/** A price, by reference to the `Price` component. */
export const priceSchema = { $ref: "Price#" } as const;
