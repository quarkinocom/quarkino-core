import {
  composeOrder,
  type AddressSnapshot,
  type CustomerLocation,
  type OrderComposition,
  type OrderCompositionLine,
} from "./order-composition.js";
import type { PriceContext } from "../catalog/price-resolver.js";
import type { MoneyCurrency } from "../../lib/money/money.js";

/**
 * Prices ONE line the way an order is priced, with nothing taken off and nothing
 * shipped (F-158): the money and the tax of a charge that is not a basket.
 *
 * A renewal of a membership is such a charge. It must not learn what a coupon, a
 * courier or a customer-details rule is, so it asks here and gets
 * `composeOrder`'s answer: the same tax code checkout and the order desk run.
 */
export function composeSingleLine(input: {
  userId: string | null;
  currency: MoneyCurrency;
  priceContext: PriceContext;
  line: OrderCompositionLine;
  /** The address of the order that sold it, where there is one. */
  address?: AddressSnapshot | null;
  customerLocation?: CustomerLocation;
}): Promise<OrderComposition> {
  return composeOrder({
    userId: input.userId,
    currency: input.currency,
    priceContext: input.priceContext,
    lines: [input.line],
    discountMinor: 0,
    couponCodes: [],
    // Nothing is being shipped, and nobody is at a checkout to fill in details.
    requireShippingSelection: false,
    ...(input.address ? { shipping: { address: input.address } } : {}),
    ...(input.customerLocation ? { customerLocation: input.customerLocation } : {}),
  });
}
