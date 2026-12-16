import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The `کدهای تخفیف` panel (M29 T29.12) — how many codes a cart may carry, and
 * how they combine when it carries more than one.
 *
 * The panel exists because "one coupon per cart" was a **column**, and a shop
 * rule encoded in a table shape can only be changed by a migration. It is now a
 * number an owner sets: `0` turns codes off entirely (the storefront should
 * hide the field), `1` is the pre-M29 behaviour and stays the default, and
 * anything higher stacks — sequentially, on the amount each earlier code has
 * already taken off, so two 50% codes leave 25% of the price rather than
 * nothing.
 */
export const couponSalePanel = defineSalePanel({
  key: "coupons",
  titleKey: "sale_rules.coupons.title",
  descriptionKey: "sale_rules.coupons.description",
  group: "money",
  sortOrder: 4,
  // With the cart module off there is no cart to attach a code to.
  featureKey: "cart",
  requiredCapability: "coupons:manage",
  fields: [
    {
      key: "coupons_max_per_cart",
      type: "number",
      integer: true,
      labelKey: "sale_rules.coupons.max_per_cart",
      hintKey: "sale_rules.coupons.max_per_cart_hint",
      min: 0,
      // A cart carrying more than a handful of codes is a configuration
      // mistake, and every extra code is another full engine evaluation.
      max: 10,
    },
  ],
  defaults: { coupons_max_per_cart: 1 },
});
