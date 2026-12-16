import { QueueName } from "../queue-names.js";
import type { JobHandler } from "../job-handlers.js";
import { sweepExpiredHolds } from "../../../services/wallet/hold-sweep.service.js";
import { reconcileWallets } from "../../../services/wallet/reconciliation.service.js";
import { recheckTopUpRefunds } from "../../../services/wallet/top-up-refund-recheck.service.js";

/**
 * The wallet's jobs on the kernel's reminder queue (M80 T80.3). Its schedules
 * enqueue them there; the kernel's reminder worker runs them by name, so it
 * imports none of the wallet. Each logs what it found itself.
 */
export const WALLET_REMINDER_JOBS: readonly JobHandler[] = [
  {
    queue: QueueName.NotificationReminder,
    name: "wallet-hold-sweep",
    run: async () => {
      await sweepExpiredHolds();
    },
  },
  {
    queue: QueueName.NotificationReminder,
    name: "wallet-reconciliation",
    run: async () => {
      await reconcileWallets();
    },
  },
  {
    queue: QueueName.NotificationReminder,
    name: "wallet-top-up-refund-recheck",
    run: async () => {
      await recheckTopUpRefunds();
    },
  },
];
