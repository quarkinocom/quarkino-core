import {
  findOutgoingReferences,
  findProductEntriesByIds,
  type CartWithLines,
} from "../../repositories/cart/cart.repository.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import { buildPriceContext } from "../catalog/price.service.js";
import { resolveActiveLines } from "../cart/cart-lines.js";
import { buildShippingLine } from "./shipping-line.js";
import { resolveShippingOffers, type ResolveOffersInput } from "./shipping.service.js";
import { resolveCartDiscounts } from "../coupon/coupon-cart.service.js";

/**
 * What the shop would charge to ship THIS basket to a destination (F-494).
 *
 * The public offers answer a destination alone: no lines, no sum, no buyer, so a rule that reads
 * weight, a basket's value or a member's benefit could not be priced before the order existed. This
 * asks the same question checkout asks, with the basket's own lines, its subtotal, its currency and
 * who is buying; the order composition builds the shipping lines the same way, so the quote and the
 * fee charged agree. Read-only: nothing in the cart is changed.
 */
export async function quoteShippingForCart(
  cart: CartWithLines,
  destination: Pick<ResolveOffersInput, "regionCode" | "postcode" | "divisionId"> & {
    countryCode: string;
  },
  locale: string,
) {
  const priceCtx = await buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, userId: cart.userId });
  const { lines } = await resolveActiveLines(cart, priceCtx);
  const shipped = lines.filter((line) => line.lineKind.requiresShipping);
  const entries = new Map(
    (await findProductEntriesByIds(shipped.map((line) => line.productId))).map((row) => [
      row.id,
      row,
    ]),
  );
  const collections = new Map<string, string[]>();
  for (const edge of await findOutgoingReferences([...entries.keys()])) {
    collections.set(edge.fromEntryId, [
      ...(collections.get(edge.fromEntryId) ?? []),
      edge.toEntryId,
    ]);
  }
  const shippingLines = shipped.map((line) =>
    buildShippingLine({
      productId: line.productId,
      quantity: line.quantity ?? 1,
      unitPriceMinor: line.unitPriceMinor,
      kind: line.kind,
      collectionIds: collections.get(line.productId) ?? [],
      data: entries.get(line.productId)?.data ?? null,
    }),
  );
  // The codes, as checkout reads them: what they take off (for a threshold the
  // shop measures after the discount) and whether one pays the delivery. Read
  // only; a code that no longer applies is dropped by the cart's own read.
  const discounts = await resolveCartDiscounts(cart, lines, priceCtx.currency);
  return resolveShippingOffers({
    ...destination,
    discountMinor: discounts.discountMinor,
    freeShippingByCode: discounts.freeShipping,
    currency: priceCtx.currency,
    lines: shippingLines,
    subtotalMinor: shippingLines.reduce((sum, l) => sum + l.unitPriceMinor * l.quantity, 0),
    ...(priceCtx.group ? { customerGroupKey: priceCtx.group.key } : {}),
    ...(cart.userId ? { userId: cart.userId } : {}),
    locale,
  });
}
