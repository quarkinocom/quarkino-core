import {
  ORDER_STORE,
  ORDER_STORE_KEY,
  type BuyersOrder,
  type OrderStore,
  type PurchasedProduct,
} from "../../modules/kernel/public/order-store.js";
import { defineStrategy } from "../strategies/define.js";
import { strategyFor } from "../strategies/registry.js";

/**
 * A buyer's own order, for a module that keeps none (#182 C6): the kernel asks
 * the one enabled module that keeps orders, through `kernel.references.orders`,
 * as it asks for forms (`instance-references.ts`). Commerce keeps them.
 */

/** The kernel's answer where no enabled module keeps orders: none resolves. */
export const noOrderStore = defineStrategy(ORDER_STORE, {
  key: ORDER_STORE.defaultKey,
  label: "No orders",
  implementation: {
    buyersOrder() {
      return Promise.resolve(null);
    },
    paidBuyersOf() {
      return Promise.resolve(new Set<string>());
    },
  },
});

const orderStore = (): OrderStore =>
  strategyFor(ORDER_STORE, ORDER_STORE_KEY) ?? noOrderStore.implementation;

/**
 * The order `userId` placed, with its organisation, or null: another person's
 * order, a missing one and one hidden from its buyer are the same null, and so
 * is every order where no enabled module keeps them.
 */
export function findBuyersOrder(orderId: string, userId: string): Promise<BuyersOrder | null> {
  return orderStore().buyersOrder(orderId, userId);
}

/**
 * Which of `userIds` have a paid order holding `product`, in any of its
 * languages, with its own seller. Empty for no one asked about, and wherever
 * no enabled module keeps orders.
 */
export function findPaidBuyers(
  product: PurchasedProduct,
  userIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (userIds.length === 0) return Promise.resolve(new Set<string>());
  return orderStore().paidBuyersOf(product, userIds);
}
