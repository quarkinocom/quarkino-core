import type { CartWithLines } from "../../repositories/cart/cart.repository.js";
import { AppError } from "../../utils/app-error.js";
import { addLineToCart } from "../cart/cart.service.js";
import { GIFT_PACKAGING_ORIGIN } from "../cart/gift-packaging.service.js";
import { loadMyOrder } from "./order-read.service.js";

export interface ReorderedLine {
  productId: string;
  productUnitId: string | null;
  quantity: number;
}

export interface SkippedLine {
  productId: string | null;
  productUnitId: string | null;
  /** Why it was not added: the key `POST /cart/lines` would have refused it with. */
  reasonKey: string;
}

/**
 * "Buy again": the lines of one of the reader's orders, put in their basket.
 *
 * Each line goes through `addLineToCart`, the same door `POST /cart/lines` is,
 * one at a time, so a line is added exactly when an add of it would be: on
 * sale in this storefront, the same unit, in stock, the quantity it can give,
 * within its cap, priced, in the basket's currency, not refused by a module.
 * A line refused is skipped with that refusal's key, and the others still go
 * in: a reorder of five lines with one sold out is four lines and one reason,
 * not nothing. A line the basket already holds is skipped with
 * `cart.piece_already_in_cart`, and its quantity is left as the shopper set it.
 * A line typed in at the desk, or whose product was deleted, has nothing to
 * add and is skipped as `cart.product_not_found`.
 *
 * Prices are today's, as for any add; the order's own are not carried over.
 * Only an order the reader may read (the order read's loader), else 404.
 */
export async function reorderIntoCart(
  userId: string,
  orderId: string,
  cart: CartWithLines,
  storefront: string | null,
): Promise<{ cart: CartWithLines; added: ReorderedLine[]; skipped: SkippedLine[] }> {
  const order = await loadMyOrder(userId, orderId);
  let current = cart;
  const added: ReorderedLine[] = [];
  const skipped: SkippedLine[] = [];
  for (const line of order.lines) {
    const productUnitId = line.productUnitId ?? null;
    // The packaging is the basket's, not a piece: it is chosen again on the
    // basket, and is neither added nor reported as a line that could not be.
    if (line.origin === GIFT_PACKAGING_ORIGIN) continue;
    if (!line.productEntryId || line.origin !== "catalogue") {
      skipped.push({
        productId: line.productEntryId,
        productUnitId,
        reasonKey: "cart.product_not_found",
      });
      continue;
    }
    try {
      current = await addLineToCart(
        current,
        line.productEntryId,
        storefront,
        productUnitId,
        line.quantity,
      );
      added.push({ productId: line.productEntryId, productUnitId, quantity: line.quantity });
    } catch (error) {
      // A refusal is the line's answer; anything else is the request's.
      if (!(error instanceof AppError) || error.statusCode >= 500 || !error.messageKey) throw error;
      skipped.push({ productId: line.productEntryId, productUnitId, reasonKey: error.messageKey });
    }
  }
  return { cart: current, added, skipped };
}
