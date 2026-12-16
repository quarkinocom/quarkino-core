import { Worker } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { refreshExchangeRates } from "../../../services/currency/rates/refresh.service.js";

/**
 * The repeatable exchange-rate refresh (M29 T29.5). A no-op while the instance
 * is on the default `manual` provider, so this costs nothing until an owner
 * opts into an automatic source. Appends observations only — never rewrites an
 * existing rate — so re-running it is always safe.
 *
 * The kernel's since M76 T76.2 (IDEA-76.4), with the currencies. Its schedule
 * always runs (`alwaysRuns` in the kernel's manifest): commerce's catalogue
 * switch gated it (M72 T72.9), and the kernel reads no switch of a module's.
 */
export async function processExchangeRateRefresh(): Promise<void> {
  const result = await refreshExchangeRates();
  if (result.written > 0) {
    logger.info({ provider: result.provider, written: result.written }, "exchange rates refreshed");
  }
}

export function startExchangeRateWorker(): Worker {
  const worker = new Worker(QueueName.ExchangeRate, processExchangeRateRefresh, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "exchange-rate job failed",
    );
  });

  return worker;
}
