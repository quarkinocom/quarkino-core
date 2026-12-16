import {
  WALLET_HOLD_SWEEP_INTERVAL_MS,
  WALLET_RECONCILIATION_INTERVAL_MS,
  WALLET_TOP_UP_REFUND_RECHECK_INTERVAL_MS,
} from "../../config/constants.js";
import { QueueName } from "../../lib/queue/queue-names.js";
import {
  scheduleWalletHoldSweep,
  scheduleWalletReconciliation,
  scheduleWalletTopUpRefundRecheck,
} from "../../lib/queue/queues.js";
import { WALLET_REMINDER_JOBS } from "../../lib/queue/workers/wallet-reminder.jobs.js";
import adminWalletRoutes from "../../routes/admin/wallet.routes.js";
import adminWalletDepositRoutes from "../../routes/admin/wallet-deposits.routes.js";
import adminWalletTopUpProductRoutes from "../../routes/admin/wallet-top-up-products.routes.js";
import walletTopUpProductRoutes from "../../routes/wallet/wallet-top-up-products.routes.js";
import walletRoutes from "../../routes/wallet/wallet.routes.js";
import { defineModule } from "../define.js";
import { WALLET_UNIT } from "./unit.js";

/**
 * The `wallet` module (M80 T80.2): a customer's wallets under `/me/wallets`,
 * and the back office's under `/admin/wallets`, both gated on the `wallet`
 * feature so the whole surface answers 404 while it is off.
 */
export const walletModule = defineModule({
  ...WALLET_UNIT,
  routes: [
    { scope: "me", prefix: "/me/wallets", feature: "wallet", plugin: walletRoutes },
    { scope: "admin", prefix: "/wallets", feature: "wallet", plugin: adminWalletRoutes },
    // M80 T80.5: what a top-up is sold as, for the panel and for a client.
    {
      scope: "admin",
      prefix: "/wallet/top-up-products",
      feature: "wallet",
      plugin: adminWalletTopUpProductRoutes,
    },
    // M81 T81.10: every wallet's deposits, for a desk that finds one without
    // knowing whose it is.
    {
      scope: "admin",
      prefix: "/wallet/deposits",
      feature: "wallet",
      plugin: adminWalletDepositRoutes,
    },
    { scope: "public", prefix: "/wallet", feature: "wallet", plugin: walletTopUpProductRoutes },
  ],
  workers: [],
  jobs: WALLET_REMINDER_JOBS,
  schedules: [
    // M80 T80.3: both ride the kernel's reminder queue. Neither stops with the
    // `wallet` feature, for the reason each gives.
    {
      key: "wallet-hold-sweep",
      queue: QueueName.NotificationReminder,
      install: () => scheduleWalletHoldSweep(WALLET_HOLD_SWEEP_INTERVAL_MS),
      alwaysRuns:
        "a hold sets a person's money aside, and is given back on its own clock whatever the " +
        "switches say, or turning the wallet off would keep that money held for good.",
    },
    {
      key: "wallet-reconciliation",
      queue: QueueName.NotificationReminder,
      install: () => scheduleWalletReconciliation(WALLET_RECONCILIATION_INTERVAL_MS),
      alwaysRuns:
        "the balances are still owed to their owners while the feature is off, and a ledger " +
        "that stopped being audited when it stopped being used would be found wrong on the day " +
        "it was switched back on.",
    },
    // M80 T80.13: a store that takes a purchase back says so only when asked.
    {
      key: "wallet-top-up-refund-recheck",
      queue: QueueName.NotificationReminder,
      install: () => scheduleWalletTopUpRefundRecheck(WALLET_TOP_UP_REFUND_RECHECK_INTERVAL_MS),
      alwaysRuns:
        "a purchase refunded at the store is credit the wallet still holds, whether or not the " +
        "feature is on today, and a credit nobody takes back while it is off is spent on the day " +
        "it is switched on.",
    },
  ],
});
