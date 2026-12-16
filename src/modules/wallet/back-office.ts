import type { Contributions } from "../contributions.js";
import { walletNavItem } from "../../services/admin-nav/wallet.nav.js";
import { walletDepositsNavItem } from "../../services/admin-nav/wallet-deposits.nav.js";
import { walletTopUpProductsNavItem } from "../../services/admin-nav/wallet-top-up.nav.js";
import { walletWidgets } from "../../services/dashboard/widgets/wallet.widgets.js";

/** The wallet module in the back office (M80 T80.2): its list, and what is owed. */
export const WALLET_BACK_OFFICE = {
  navItems: [walletNavItem, walletTopUpProductsNavItem, walletDepositsNavItem],
  dashboardWidgets: [...walletWidgets],
} satisfies Contributions;
