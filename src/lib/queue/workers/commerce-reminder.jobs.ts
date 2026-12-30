import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import type { JobHandler } from "../job-handlers.js";
import { samplePricesForDay } from "../../../services/catalog/price-history.service.js";
import { runProductRankings } from "../../../services/catalog/product-ranking.service.js";
import { tellCampaignEdges } from "../../../repositories/catalog/campaign.repository.js";
import { stateUnitOfferChanges } from "../../../services/inventory/unit-offer-changes.service.js";
import { sweepWatchlistAlerts } from "../../../services/catalog/price-alert.service.js";
import { sweepClaimSla } from "../../../services/order/claim/claim-sla.service.js";
import { sweepOverdueInvoices } from "../../../services/invoice/outstanding.service.js";
import { WATCHLIST_ALERT_INTERVAL_MS } from "../../../config/constants.js";

/**
 * Commerce's jobs on the kernel's reminder queue (M76 T76.2). Its schedules
 * enqueue them there rather than on a queue of their own, the reasoning each
 * one's `queues.ts` installer gives; the kernel's reminder worker runs them by
 * name (`jobHandlerFor`), so it imports none of commerce. The worker has
 * returned before `run` while the feature a job's schedule serves is off.
 */
export const COMMERCE_REMINDER_JOBS: readonly JobHandler[] = [
  // M55 T55.1b (#556), its own repeatable schedule rather than a `try` inside
  // the kernel's `scan`: a repeatable job carries its own cadence per NAME, so
  // one queue holds a minutely scan and a six-hourly sample without either
  // pretending to be the other.
  //
  // The sample exists only to catch what no write causes — a campaign starting
  // or ending on its own clock — and to give a quiet catalogue a bar at all.
  // Every price WRITE folds itself, in its own transaction, which is what makes
  // the intraday extremes exact rather than sampled.
  {
    queue: QueueName.NotificationReminder,
    name: "price-sample",
    run: async () => {
      const report = await samplePricesForDay();
      if (report.observed > 0) logger.info({ ...report }, "price sample folded");
    },
  },
  // #65: what the catalogue's `best_selling` and `popular` sorts read.
  {
    queue: QueueName.NotificationReminder,
    name: "product-rankings",
    run: async () => {
      const moved = await runProductRankings();
      if (moved > 0) logger.info({ moved }, "product rankings refreshed");
    },
  },
  // #295: a window opening or closing writes nothing, so its events come from here.
  {
    queue: QueueName.NotificationReminder,
    name: "campaign-edges",
    run: async () => {
      const told = await tellCampaignEdges();
      if (told > 0) logger.info({ told }, "campaigns started or ended");
    },
  },
  // #295: what the trigger on the stock noted, as one event for a product.
  {
    queue: QueueName.NotificationReminder,
    name: "unit-offers",
    run: async () => {
      const told = await stateUnitOfferChanges();
      if (told > 0) logger.info({ told }, "products told of what their units offer");
    },
  },
  // M55 T55.5 (#556). Detection is a sweep and never the price write: a price
  // edit that fanned out to every favouriter would put an unbounded send on an
  // operator's request.
  {
    queue: QueueName.NotificationReminder,
    name: "watchlist-alerts",
    run: async () => {
      // The window is the cadence: a restock is a TRANSITION, so the sweep asks
      // what moved since the last one rather than what is in stock now.
      const since = new Date(Date.now() - WATCHLIST_ALERT_INTERVAL_MS);
      const report = await sweepWatchlistAlerts(since);
      if (report.notified > 0 || report.restocked > 0) {
        logger.info({ ...report }, "watchlist alerts sent");
      }
    },
  },
  // M51 T51.8a. Its own job, because the sweep reads the whole non-terminal
  // queue and a slow one must not delay the reminder scan that shares the
  // queue; the per-alert unique key makes two overlapping runs harmless. Its
  // own schedule since M76 T76.2 (#1314), so it runs only where commerce does.
  {
    queue: QueueName.NotificationReminder,
    name: "claim-sla",
    run: async () => {
      const report = await sweepClaimSla();
      if (report.alerted > 0) logger.info({ ...report }, "claim SLA sweep fired");
    },
  },
  // The buyer of an invoice on terms, once it is past its due date and unpaid.
  {
    queue: QueueName.NotificationReminder,
    name: "invoice-overdue",
    run: async () => {
      const report = await sweepOverdueInvoices();
      if (report.notified > 0) logger.info({ ...report }, "overdue invoices told");
    },
  },
];
