import { worksTheQueue } from "../payments/payment-settlement.service.js";
import { defineNavItem } from "./define.js";

/**
 * The payments module's screens (M81 T81.8): the queue of payments somebody
 * confirms, and the methods. In commerce's section where there is one, and in
 * the system's where there is not.
 */
export const paymentTransactionsNavItem = defineNavItem({
  group: "commerce",
  fallback: "system",
  item: {
    key: "commerce.payment_transactions",
    label: "Payments to review",
    labelKey: "payments_nav.item.commerce_payment_transactions",
    icon: "credit-card",
    path: "/commerce/payment-transactions",
    changes: "POST /admin/payments/transactions/{id}/confirm",
    capability: null,
    visibleTo: ({ capabilities, grants }) => worksTheQueue({ capabilities, grants }, "read"),
    order: 12,
  },
});

export const paymentMethodsNavItem = defineNavItem({
  group: "commerce",
  fallback: "system",
  item: {
    key: "commerce.payment_methods",
    label: "Payment methods",
    labelKey: "payments_nav.item.commerce_payment_methods",
    icon: "wallet-cards",
    path: "/commerce/payment-methods",
    capability: null,
    permission: "payment_methods.list",
    instanceOnly: "payment_methods.list",
    order: 65,
  },
});
