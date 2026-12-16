import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The `فروش دیجیتال` panel (M29 T29.15) — the terms a purchased file is
 * delivered on.
 *
 * These are the four questions a shop actually has to answer before it can sell
 * a download, and every one of them is a commercial decision rather than an
 * engineering one: how many times may it be fetched, for how long, under what
 * licence text, and may a guest buy it at all.
 *
 * The panel ships with the file-sales model even though no storefront reads it
 * yet, because the alternative — inventing the settings later, once orders
 * already exist — means a migration over live sales.
 */
export const digitalSalePanel = defineSalePanel({
  key: "digital",
  titleKey: "sale_rules.digital.title",
  descriptionKey: "sale_rules.digital.description",
  group: "fulfillment",
  sortOrder: 6,
  // No cart, no digital sale — the panel has nothing to govern.
  featureKey: "cart",
  requiredCapability: "orders:manage",
  fields: [
    {
      key: "download_limit",
      type: "number",
      integer: true,
      labelKey: "sale_rules.digital.download_limit",
      hintKey: "sale_rules.digital.download_limit_hint",
      // 0 would issue a grant that can never be used, which is worse than not
      // issuing one; a buyer who changes device a few times is normal.
      min: 1,
      max: 100,
    },
    {
      key: "download_window_hours",
      type: "duration_hours",
      labelKey: "sale_rules.digital.download_window_hours",
      hintKey: "sale_rules.digital.download_window_hours_hint",
      // An hour is the shortest window a real buyer can act inside; two years
      // is long enough that anything beyond it should be "no expiry" instead.
      min: 1,
      max: 17520,
    },
    {
      key: "license_note",
      type: "text",
      labelKey: "sale_rules.digital.license_note",
      hintKey: "sale_rules.digital.license_note_hint",
      maxLength: 500,
    },
    {
      key: "require_account",
      type: "boolean",
      labelKey: "sale_rules.digital.require_account",
      hintKey: "sale_rules.digital.require_account_hint",
    },
  ],
  defaults: {
    download_limit: 5,
    download_window_hours: 720,
    license_note: "",
    // On by default: a download that outlives its buyer's session has nowhere
    // to live, and a guest cannot come back for a file they lost.
    require_account: true,
  },
});
