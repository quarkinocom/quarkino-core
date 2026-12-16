import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The `روش‌های حمل` (shipping) sale panel (M29 T29.16) — whether this shop ships
 * at all, which methods it allows, and the free-shipping policy expressed as a
 * choice rather than the hardcoded `ShippingZone.isEuFree` it replaces.
 *
 * `shipping_active` and `shipping_allowed_methods` are enforced server-side in
 * both directions: the public offers endpoint drops what they exclude, and
 * checkout refuses it (`shipping.inactive` / `shipping.method_not_allowed`) — a
 * hidden option is never merely hidden. `shipping_free_zone` names the policy;
 * the seed keeps `eu`, so nothing about today's "EU ships free" behaviour
 * changes until an owner picks another rule.
 */
export const SHIPPING_FREE_ZONE_OPTIONS = ["none", "eu", "domestic"] as const;

export const shippingSalePanel = defineSalePanel({
  key: "shipping",
  titleKey: "sale_rules.shipping.title",
  descriptionKey: "sale_rules.shipping.description",
  group: "fulfillment",
  sortOrder: 3,
  featureKey: "cart",
  requiredCapability: "shipping:manage",
  fields: [
    {
      key: "shipping_active",
      type: "boolean",
      labelKey: "sale_rules.shipping.active",
      hintKey: "sale_rules.shipping.active_hint",
    },
    {
      key: "shipping_allowed_methods",
      type: "shipping_method_ref",
      multiple: true,
      labelKey: "sale_rules.shipping.allowed_methods",
      hintKey: "sale_rules.shipping.allowed_methods_hint",
    },
    {
      key: "shipping_free_zone",
      type: "select",
      labelKey: "sale_rules.shipping.free_zone",
      hintKey: "sale_rules.shipping.free_zone_hint",
      options: [
        { value: "none", labelKey: "sale_rules.shipping.free_zone_none" },
        { value: "eu", labelKey: "sale_rules.shipping.free_zone_eu" },
        { value: "domestic", labelKey: "sale_rules.shipping.free_zone_domestic" },
      ],
    },
  ],
  defaults: {
    shipping_active: true,
    // Empty ⇒ every enabled method is allowed (today's behaviour).
    shipping_allowed_methods: [],
    // Matches the seeded union-zone free rate — "EU ships free" as data (AC12).
    shipping_free_zone: "eu",
  },
});
