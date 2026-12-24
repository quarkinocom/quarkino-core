import { ORDER_STORE, ORDER_STORE_KEY } from "../../modules/kernel/public/order-store.js";
import { NotFoundError } from "../../utils/app-error.js";
import { defineStrategy } from "../strategies/define.js";
import { loadMyOrder } from "./order-read.service.js";
import { paidBuyersOfEntry } from "../../repositories/order/order.repository.js";

/**
 * Commerce's orders, answering the kernel's `kernel.references.orders` (#182
 * C6): a buyer's own order and the organisation it was placed with, for a
 * module that keeps no orders (the helpdesk's "contact the seller").
 *
 * Through `loadMyOrder`, the one rule for who may read an order
 * (`_meta/order-ownership-rule.test.ts`): somebody else's order, a missing one
 * and a draft the buyer is not shown are all its 404, and the same null here.
 */
export const commerceOrderStore = defineStrategy(ORDER_STORE, {
  key: ORDER_STORE_KEY,
  label: "Orders",
  implementation: {
    async buyersOrder(orderId, userId) {
      try {
        const order = await loadMyOrder(userId, orderId);
        return {
          id: order.id,
          organizationId: order.organizationId,
          orderNumber: order.orderNumber,
        };
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
    },
    paidBuyersOf(product, userIds) {
      return paidBuyersOfEntry(product, userIds);
    },
  },
});
