import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The `پرداخت سفارش` (payment) sale panel (M29 T29.16) — the payment options a
 * shop shows a customer, and how long an unpaid order may be re-paid before it
 * is abandoned.
 *
 * A deliberate absence: **Stripe is never a listed method** (a client rule). The
 * card processor is an implementation detail behind the customer-facing "card"
 * option, not a choice the customer makes; naming it here would leak the
 * plumbing and let an operator toggle away the only real gateway. The static
 * option list is asserted to contain no `stripe` value by a test.
 */
export const PAYMENT_METHOD_OPTIONS = ["card", "bank_transfer", "cash_on_delivery"] as const;

export const paymentSalePanel = defineSalePanel({
  key: "payment",
  titleKey: "sale_rules.payment.title",
  descriptionKey: "sale_rules.payment.description",
  group: "checkout",
  sortOrder: 1,
  featureKey: "cart",
  requiredCapability: "orders:manage",
  fields: [
    {
      key: "payment_methods",
      type: "multiselect",
      labelKey: "sale_rules.payment.methods",
      hintKey: "sale_rules.payment.methods_hint",
      options: [
        { value: "card", labelKey: "sale_rules.payment.method_card" },
        { value: "bank_transfer", labelKey: "sale_rules.payment.method_bank_transfer" },
        { value: "cash_on_delivery", labelKey: "sale_rules.payment.method_cash_on_delivery" },
      ],
    },
    {
      key: "payment_repay_limit_minutes",
      type: "number",
      integer: true,
      labelKey: "sale_rules.payment.repay_limit_minutes",
      hintKey: "sale_rules.payment.repay_limit_minutes_hint",
      // A minute is the floor; a week is long enough to keep a bank transfer open.
      min: 1,
      max: 10080,
    },
  ],
  defaults: {
    // Card only, out of the box — the one gateway the platform actually wires.
    payment_methods: ["card"],
    payment_repay_limit_minutes: 60,
  },
});
