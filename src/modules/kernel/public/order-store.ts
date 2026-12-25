import { defineStrategySlot } from "../../../services/strategies/define.js";

/**
 * Orders, as a module that does not keep them asks about one (#182 C6). Part
 * of the kernel's public entry: commerce, which keeps orders, implements
 * `OrderStore` from these types alone, and a module that needs an order's
 * organisation (the helpdesk's "contact the seller") asks through the slot
 * without importing commerce.
 *
 * The question is always a buyer's: "is this my order, and whose is it?". An
 * order that is not the asker's and one that does not exist are the same
 * null, so the port cannot be used as an oracle over other people's orders.
 */

/** An order as a buyer's question resolves it: the least another module needs. */
export interface BuyersOrder {
  readonly id: string;
  /** The order's organisation: the seller the buyer bought from. */
  readonly organizationId: string;
  /** The number the buyer was given for it. */
  readonly orderNumber: string;
}

export interface OrderStore {
  /**
   * The order with this id, when `userId` placed it and may see it, or null:
   * for an order of somebody else's, for one that does not exist, and for one
   * not shown to its buyer (a draft), alike.
   */
  buyersOrder(orderId: string, userId: string): Promise<BuyersOrder | null>;
  /**
   * Which of `userIds` have a paid order holding `product`, in any of its
   * languages, placed with the product's own organisation: the "bought this
   * item" a review may say. It answers only for the people asked about, and
   * only yes or no: never an order, an amount, a date or a count.
   */
  paidBuyersOf(product: PurchasedProduct, userIds: readonly string[]): Promise<ReadonlySet<string>>;
}

/** A product as the asker already holds it: the store reads no entry of its own. */
export interface PurchasedProduct {
  /** Every language of the product shares it: an order line names the one bought. */
  readonly translationGroupId: string;
  /** The seller: an order counts when it was placed with them. */
  readonly organizationId: string;
}

/**
 * The key the unit keeping orders contributes its store under: one key, so
 * one store, and a second unit contributing under it is refused where the two
 * compose.
 */
export const ORDER_STORE_KEY = "store";

/**
 * Who keeps orders: the kernel's `none` where no enabled module does, which
 * finds no order. A request naming one is then answered as a missing order.
 */
export const ORDER_STORE = defineStrategySlot<OrderStore>({
  id: "kernel.references.orders",
  since: "1.0.0",
  contractTest: "test/contract/kernel-points.test.ts",
  description:
    "A buyer's own order and the organisation it was placed with, for a module that keeps no orders. Without a store, none resolves.",
  defaultKey: "none",
  implements: (candidate) =>
    typeof (candidate as Partial<OrderStore> | null)?.buyersOrder === "function" &&
    typeof (candidate as Partial<OrderStore> | null)?.paidBuyersOf === "function",
});
