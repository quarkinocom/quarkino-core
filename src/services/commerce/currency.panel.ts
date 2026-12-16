import { defineSalePanel } from "./sale-rules/define.js";

/**
 * The `ارزهای فروشگاه` panel — which currency a shop type prices in, and which
 * extra currencies its storefront may DISPLAY.
 *
 * `currency_main` defaults to `null`, meaning "the instance default currency":
 * a shop that never touches this panel simply prices in whatever the instance
 * was set up with, and there is no invented static default pretending EUR is
 * special. Display currencies are exactly that — display: the transaction always
 * happens in the main currency unless an authored per-currency price exists
 * (T29.9), and a converted amount is always flagged approximate.
 */
export const currencySalePanel = defineSalePanel({
  key: "currencies",
  titleKey: "sale_rules.currencies.title",
  descriptionKey: "sale_rules.currencies.description",
  group: "money",
  sortOrder: 1,
  requiredCapability: "settings:manage",
  fields: [
    {
      key: "pricing_enabled",
      type: "boolean",
      labelKey: "sale_rules.currencies.pricing_enabled",
      hintKey: "sale_rules.currencies.pricing_enabled_hint",
    },
    {
      key: "currency_main",
      type: "currency_ref",
      labelKey: "sale_rules.currencies.main",
      hintKey: "sale_rules.currencies.main_hint",
      dependsOn: { field: "pricing_enabled", equals: true },
    },
    {
      key: "currency_display",
      type: "currency_ref",
      labelKey: "sale_rules.currencies.display",
      hintKey: "sale_rules.currencies.display_hint",
      multiple: true,
      maxItems: 10,
      dependsOn: { field: "pricing_enabled", equals: true },
    },
    {
      key: "price_display_mode",
      type: "select",
      labelKey: "sale_rules.currencies.display_mode",
      options: [
        { value: "incl", labelKey: "sale_rules.currencies.display_mode_incl" },
        { value: "excl", labelKey: "sale_rules.currencies.display_mode_excl" },
        { value: "both", labelKey: "sale_rules.currencies.display_mode_both" },
      ],
      dependsOn: { field: "pricing_enabled", equals: true },
    },
  ],
  defaults: {
    pricing_enabled: true,
    // null = fall back to the instance default currency.
    currency_main: null,
    currency_display: [],
    price_display_mode: "incl",
  },
  /** A shop with pricing switched off has no currencies to speak of. */
  normalize: (values) =>
    values.pricing_enabled === false
      ? { ...values, currency_display: [], currency_main: null }
      : { ...values },
});
