import { defineSalePanel } from "./sale-rules/define.js";

/**
 * The `فروش ویژه` panel (M29 T29.11) — whether this shop runs campaigns at
 * all, and the ceiling on what one may take off.
 *
 * The campaigns themselves are records, not rules: a sale has a name, a window
 * and targets, so it belongs in a table an admin can schedule. What lives here
 * is the *policy* — the switch, the default stacking answer, and the maximum
 * discount a single campaign may declare, which is the guard that stops a
 * mistyped 95% from reaching the storefront.
 */
export const campaignSalePanel = defineSalePanel({
  key: "campaigns",
  titleKey: "sale_rules.campaigns.title",
  descriptionKey: "sale_rules.campaigns.description",
  group: "money",
  sortOrder: 3,
  requiredCapability: "coupons:manage",
  fields: [
    {
      key: "campaigns_enabled",
      type: "boolean",
      labelKey: "sale_rules.campaigns.enabled",
      hintKey: "sale_rules.campaigns.enabled_hint",
    },
    {
      key: "campaigns_stackable_default",
      type: "boolean",
      labelKey: "sale_rules.campaigns.stackable_default",
      hintKey: "sale_rules.campaigns.stackable_default_hint",
      dependsOn: { field: "campaigns_enabled", equals: true },
    },
    {
      key: "campaigns_max_discount_percent",
      type: "percent",
      labelKey: "sale_rules.campaigns.max_discount",
      hintKey: "sale_rules.campaigns.max_discount_hint",
      dependsOn: { field: "campaigns_enabled", equals: true },
    },
  ],
  defaults: {
    // On by default and harmless: with no campaign records nothing changes.
    campaigns_enabled: true,
    campaigns_stackable_default: false,
    campaigns_max_discount_percent: 90,
  },
});
