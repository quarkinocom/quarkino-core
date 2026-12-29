import {
  countOrdersByCustomer,
  settledOrdersOfCustomer,
} from "../../repositories/order/order.repository.js";
import { definePersonSummary } from "../user/person-summary.js";

/**
 * A person's orders, beside their account (#222), in the acting organisation.
 * `count` is the total of `GET /admin/orders?ownerId=`, so the figure and the
 * page it opens agree. What they spent is one figure per currency, over orders
 * that were paid and not cancelled, as the customer value report counts them.
 */
export const ordersOfPerson = definePersonSummary({
  key: "commerce.orders",
  permission: "orders.list",
  async forList(userIds, { organizationId }) {
    const counts = await countOrdersByCustomer(userIds, organizationId);
    return new Map(userIds.map((id) => [id, { count: counts.get(id) ?? 0 }]));
  },
  listColumns: [
    {
      fact: "count",
      label: "Orders",
      labelKey: "commerce_transfer.field.orders",
      type: "integer",
    },
  ],
  async forPerson(userId, { organizationId }) {
    const [counts, settled] = await Promise.all([
      countOrdersByCustomer([userId], organizationId),
      settledOrdersOfCustomer(userId, organizationId),
    ]);
    return {
      count: counts.get(userId) ?? 0,
      lastPaidAt:
        settled
          .map((row) => row.lastPaidAt)
          .sort()
          .at(-1) ?? null,
      spend: settled.map(({ currency, orders, totalMinor, refundedMinor }) => ({
        currency,
        orders,
        totalMinor,
        refundedMinor,
      })),
    };
  },
});
