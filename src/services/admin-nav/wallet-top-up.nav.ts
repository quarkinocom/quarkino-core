import { defineNavItem } from "./define.js";

/**
 * What a wallet top-up is sold as (M80 T80.5), beside the wallets it fills.
 * Gated on the grant that carries the products' permissions, which is not the
 * one that reads a wallet: who may see a balance is not who may price one.
 */
export const walletTopUpProductsNavItem = defineNavItem({
  group: "commerce",
  fallback: "people",
  item: {
    key: "commerce.wallet_top_up_products",
    feature: "wallet",
    label: "Top-up products",
    labelKey: "wallet_nav.item.commerce_wallet_top_up_products",
    icon: "wallet",
    path: "/commerce/wallet-top-up-products",
    changes: "POST /admin/wallet/top-up-products",
    capability: null,
    permission: "wallet_top_up_products.list",
    order: 41,
  },
});
