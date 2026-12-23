import { QueueName } from "../queue-names.js";
import type { JobHandler } from "../job-handlers.js";
import { recheckPendingPayments } from "../../../services/payments/payment-recheck.service.js";

/**
 * The payments module's job on the kernel's reminder queue (#174): the
 * re-check of gateway payments still waiting for an answer. Its schedule
 * enqueues it there and the kernel's reminder worker runs it by name. It logs
 * what it found itself.
 */
export const PAYMENT_REMINDER_JOBS: readonly JobHandler[] = [
  {
    queue: QueueName.NotificationReminder,
    name: "payment-recheck",
    run: async () => {
      await recheckPendingPayments();
    },
  },
];
