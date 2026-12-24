import { defineNavItem } from "./define.js";

/**
 * The wallet module's screen in the back office (M80 T80.2): the list of
 * wallets, placed in commerce's section where there is one, and beside the
 * users it belongs to where there is not.
 *
 * The key and the path are the ones the entry had while it was commerce's own,
 * so a shop's sidebar does not change by an item. In an instance without a shop
 * a wallet is a fact about a person, and `people` is the kernel's section, which
 * is always there.
 */
export const walletNavItem = defineNavItem({
  group: "commerce",
  fallback: "people",
  item: {
    key: "commerce.wallets",
    feature: "wallet",
    label: "Wallets",
    labelKey: "wallet_nav.item.commerce_wallets",
    icon: "wallet",
    path: "/commerce/wallets",
    capability: null,
    permission: "users.list",
    instanceOnly: "users.list",
    order: 40,
  },
});
