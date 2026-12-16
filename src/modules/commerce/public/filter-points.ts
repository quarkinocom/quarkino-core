import type { PriceSource } from "../../../services/catalog/price-resolver.js";
import type { ProductKind } from "../../../services/catalog/product-kind.js";
import {
  defineFilterPoint,
  defineRefusalPoint,
  type Refusal,
} from "../../../services/value-filters/define.js";

/**
 * Where a module may adjust what commerce decides (M76 T76.4). Part of
 * commerce's public entry: a module outside the core imports these to type its
 * handlers, and nothing else of commerce's.
 */

/** What a price handler may change: the amount charged, and the "was" amount beside it. */
export interface PriceAmounts {
  readonly amountMinor: number;
  readonly compareAtMinor: number | null;
}

export interface PriceAdjustContext {
  readonly entryId: string | null;
  readonly typeKey: string | null;
  /** The unit being priced, when a product sells in several. */
  readonly productUnitId: string | null;
  /** The currency the amounts are in. */
  readonly currency: string;
  /** The currency the sale transacts in: the base currency, for a converted price. */
  readonly transactionCurrency: string;
  readonly source: PriceSource;
  readonly priceListId: string | null;
  /** The buyer's customer group, when one resolved. */
  readonly groupKey: string | null;
  /** The campaign that already reduced the price, when one did. */
  readonly campaignKey: string | null;
  /** When the price is resolved for, as ISO 8601. */
  readonly at: string;
}

const isMinor = (value: unknown): boolean =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * A price, after the price list, the authored and converted prices, and the
 * campaigns, and before tax and any coupon. Every price read goes through it
 * (the storefront, the cart, checkout, the import preview), so what an order
 * is charged, taxed and invoiced is the adjusted amount wherever it is read.
 */
export const PRICE_ADJUST = defineFilterPoint<PriceAmounts, PriceAdjustContext>({
  id: "commerce.price.adjust",
  since: "1.0.0",
  contractTest: "test/contract/value-filter-slots.test.ts",
  description:
    "Adjust a resolved price (after price lists and campaigns, before tax and coupons). " +
    "The currency is the context's; a handler changes the amounts only.",
  accepts: (value) => {
    if (typeof value !== "object" || value === null) return false;
    const { amountMinor, compareAtMinor } = value as Record<string, unknown>;
    return isMinor(amountMinor) && (compareAtMinor === null || isMinor(compareAtMinor));
  },
});

export interface CartLineContext {
  readonly productEntryId: string;
  readonly kind: ProductKind;
  readonly price: { readonly amountMinor: number; readonly currency: string };
  /** The lines already in the cart, by product. */
  readonly cartProductEntryIds: readonly string[];
  readonly signedIn: boolean;
  /** The shop the request named, when it named one. */
  readonly storefront: string | null;
}

/**
 * A product about to be added to a cart, after commerce's own checks
 * (published, available, on sale, priced, one currency). A refusal answers the
 * request with its message key, localised, and the line is not added.
 */
export const CART_LINE_VALIDATE = defineRefusalPoint<CartLineContext>({
  id: "commerce.cartLine.validate",
  since: "1.0.0",
  contractTest: "test/contract/value-filter-slots.test.ts",
  description:
    "Refuse a product being added to a cart, with a catalogue message key. Runs after commerce's own checks.",
});

export type { Refusal };
