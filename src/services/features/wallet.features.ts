import { defineFeature } from "./define.js";
import type { FeatureDefinition } from "./types.js";

/**
 * The wallet module's feature (M29 T29.17; its own module since M80 T80.2).
 *
 * The key is the one instances store, so an instance that had the wallet on
 * keeps it on. It no longer depends on `cart`: a wallet is a balance and a
 * ledger, and a project that sells nothing through a basket can hold one. What
 * a shop does with it (paying an order, a refund, cashback) is commerce's, and
 * is there when commerce is.
 */
export const walletFeatures: FeatureDefinition[] = [
  defineFeature({
    key: "wallet",
    label: "Customer wallet",
    labelKey: "wallet_feature.wallet.label",
    description:
      "A balance per customer and currency, with an append-only ledger: credits, charges, holds, transfers between a customer's wallets, and top-ups where a payment path exists.",
    descriptionKey: "wallet_feature.wallet.description",
    group: "wallet",
    // Off by default — an opt-in money module. Turning it off hides its panel,
    // 404s /me/wallets and makes checkout ignore any wallet input.
    defaultEnabled: false,
    capability: "users:manage",
    public: true,
  }),
];
