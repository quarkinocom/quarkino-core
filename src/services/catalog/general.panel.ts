import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The `تنظیمات عمومی` (general) sale panel (M29 T29.16) — the shop-wide answers
 * that are not about money, fulfillment or a customer, but about the catalog
 * itself: which taxonomy term is the root of this shop's category tree, and
 * whether an availability change is worth alerting an operator about.
 *
 * It is co-located with the catalog module (the product type it governs lives
 * here) and gated on `settings:manage` — a shop-shape decision, not a
 * fulfillment one.
 */
export const generalSalePanel = defineSalePanel({
  key: "general",
  titleKey: "sale_rules.general.title",
  descriptionKey: "sale_rules.general.description",
  group: "general",
  sortOrder: 1,
  requiredCapability: "settings:manage",
  fields: [
    {
      key: "shop_root_category",
      type: "term_ref",
      labelKey: "sale_rules.general.root_category",
      hintKey: "sale_rules.general.root_category_hint",
    },
    {
      key: "availability_alert",
      type: "boolean",
      labelKey: "sale_rules.general.availability_alert",
      hintKey: "sale_rules.general.availability_alert_hint",
    },
  ],
  defaults: {
    // No forced root: an unset term means "the whole tree", which is what a
    // single-catalogue shop wants and what every instance did before this panel.
    shop_root_category: null,
    availability_alert: false,
  },
});
