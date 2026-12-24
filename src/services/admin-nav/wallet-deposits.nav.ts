import { defineNavItem } from "./define.js";

/** The wallet module's deposits (M80), beside its other screens. */
export const walletDepositsNavItem = defineNavItem({
  group: "commerce",
  fallback: "people",
  item: {
    key: "commerce.wallet_deposits",
    feature: "wallet",
    label: "Deposits",
    labelKey: "wallet_nav.item.commerce_wallet_deposits",
    icon: "download",
    path: "/commerce/wallet-deposits",
    capability: null,
    permission: "wallet_deposits.list",
    instanceOnly: "wallet_deposits.list",
    order: 42,
  },
});
