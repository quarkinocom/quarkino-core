import { defineSalePanel } from "./sale-rules/define.js";

/**
 * The `کیف پول مشتری` (wallet) sale panel (M29 T29.17) — how store credit
 * behaves for a shop: may a customer pay with it, do refunds go back to it, and
 * does the shop pay cashback.
 *
 * The panel is tied to the `wallet` feature, so it is the cleanest proof that the
 * registry gates a WHOLE module: turn the feature off and this section vanishes
 * from the admin, exactly as the owner remembered it doing in Quark. Cashback's
 * rate and trigger state only matter once cashback is on, expressed as
 * `dependsOn` so the descriptor disables them AND the write path rejects them.
 */
export const walletSalePanel = defineSalePanel({
  key: "wallet",
  titleKey: "sale_rules.wallet.title",
  descriptionKey: "sale_rules.wallet.description",
  group: "money",
  sortOrder: 5,
  featureKey: "wallet",
  requiredCapability: "orders:manage",
  fields: [
    {
      key: "wallet_usable_at_checkout",
      type: "boolean",
      labelKey: "sale_rules.wallet.usable_at_checkout",
      hintKey: "sale_rules.wallet.usable_at_checkout_hint",
    },
    {
      key: "wallet_refundable",
      type: "boolean",
      labelKey: "sale_rules.wallet.refundable",
      hintKey: "sale_rules.wallet.refundable_hint",
    },
    {
      key: "wallet_cashback_enabled",
      type: "boolean",
      labelKey: "sale_rules.wallet.cashback_enabled",
      hintKey: "sale_rules.wallet.cashback_enabled_hint",
    },
    {
      key: "wallet_cashback_percent",
      type: "percent",
      labelKey: "sale_rules.wallet.cashback_percent",
      hintKey: "sale_rules.wallet.cashback_percent_hint",
      // A sane ceiling — a shop paying back more than a fifth is almost certainly
      // a mistyped number, not a promotion.
      max: 20,
      dependsOn: { field: "wallet_cashback_enabled", equals: true },
    },
    {
      key: "wallet_cashback_state",
      type: "text",
      labelKey: "sale_rules.wallet.cashback_state",
      hintKey: "sale_rules.wallet.cashback_state_hint",
      maxLength: 40,
      // A workflow state key, lower_snake_case (e.g. "delivered").
      pattern: /^[a-z][a-z0-9_]*$/,
      dependsOn: { field: "wallet_cashback_enabled", equals: true },
    },
    {
      key: "wallet_conversion_fee_percent",
      type: "percent",
      labelKey: "sale_rules.wallet.conversion_fee_percent",
      hintKey: "sale_rules.wallet.conversion_fee_percent_hint",
      // The fee charged when a customer converts between two of their wallets of
      // different currencies (M29 T29.17e). 0 = free conversions.
      max: 20,
    },
  ],
  defaults: {
    wallet_usable_at_checkout: true,
    wallet_refundable: true,
    wallet_cashback_enabled: false,
    wallet_cashback_percent: 0,
    // Credited only once the order is safely delivered, so a later cancel does
    // not claw back cash already spent.
    wallet_cashback_state: "delivered",
    wallet_conversion_fee_percent: 0,
  },
});
