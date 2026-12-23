import { PAYMENT_RECHECK_INTERVAL_MS } from "../../config/constants.js";
import adminPaymentMethodRoutes from "../../routes/admin/payment-methods.routes.js";
import adminPaymentTransactionRoutes from "../../routes/admin/payment-transactions.routes.js";
import mePaymentsRoutes from "../../routes/payments/me-payments.routes.js";
import paymentsRoutes from "../../routes/payments/payments.routes.js";
import paymentWebhookRoutes from "../../routes/webhooks/payment.routes.js";
import stripeWebhookRoutes from "../../routes/webhooks/stripe.routes.js";
import { QueueName } from "../../lib/queue/queue-names.js";
import { schedulePaymentRecheck } from "../../lib/queue/queues.js";
import { PAYMENT_REMINDER_JOBS } from "../../lib/queue/workers/payment-reminder.jobs.js";
import { defineModule } from "../define.js";
import { PAYMENTS_UNIT } from "./unit.js";

/**
 * The `payments` module (M81 T81.7): the back office's payment methods and
 * the operator's queue under `/admin/payments`, the gateways' callbacks under
 * `/webhooks`, and (T81.8) a payment for any record under `/payments` and
 * `/me/payments`. The paths it took over are the ones commerce registered, and
 * none of those is behind a feature, as none was.
 *
 * Paying for an order (`/checkout/*`) is the shop's. The queue was registered
 * by the shop for one release of work, while its only guards were `orders.*`;
 * it has `payments:review` now, so an instance without a shop can work it.
 */
export const paymentsModule = defineModule({
  ...PAYMENTS_UNIT,
  routes: [
    { scope: "public", prefix: "/webhooks", plugin: paymentWebhookRoutes },
    { scope: "public", prefix: "/webhooks", plugin: stripeWebhookRoutes },
    { scope: "admin", prefix: "/payments", plugin: adminPaymentMethodRoutes },
    { scope: "admin", prefix: "/payments", plugin: adminPaymentTransactionRoutes },
    // M81 T81.8: a payment for any record, behind the module's own feature.
    { scope: "public", prefix: "/payments", feature: "payments", plugin: paymentsRoutes },
    { scope: "me", prefix: "/me/payments", feature: "payments", plugin: mePaymentsRoutes },
  ],
  workers: [],
  jobs: PAYMENT_REMINDER_JOBS,
  schedules: [
    // #174: on the kernel's reminder queue, as the wallet's sweeps are.
    {
      key: "payment-recheck",
      queue: QueueName.NotificationReminder,
      install: () => schedulePaymentRecheck(PAYMENT_RECHECK_INTERVAL_MS),
      alwaysRuns:
        "a bank may hold a payer's money for a payment nobody has asked it about, whatever the " +
        "switches say, and a re-check that stopped with the feature would leave it held.",
    },
  ],
});
