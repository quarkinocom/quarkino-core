import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import {
  runDataExport,
  sweepAbandonedExports,
  sweepExpiredExports,
  type DataExportJobData,
} from "../../../services/privacy/data-export.service.js";

/**
 * Builds one person's data export off the request path (#547 T547.3a).
 *
 * The job carries an id and nothing else. Everything it needs is on the row,
 * and everything it produces goes to object storage — so no part of somebody's
 * account is ever written into a queue payload, a job result or a log line.
 *
 * Concurrency 1 on purpose: an export reads a dozen tables for one account, and
 * two of them racing buys nothing while doubling the load a compromised session
 * could provoke.
 *
 * Exported for direct unit testing (a Job-shaped object is enough).
 */
export async function processDataExport(job: Job<DataExportJobData>): Promise<void> {
  // One queue, two jobs, told apart by name: building an export and removing an
  // expired one are the two halves of the same lifetime, and splitting them
  // across queues would let a deployment run one without the other.
  if (job.name === "sweep") {
    const { swept } = await sweepExpiredExports(undefined, logger);
    if (swept > 0) logger.info({ swept }, "expired data-export sweep");
    // And what will never finish, or a failure left in storage (F-071, F-258).
    const abandoned = await sweepAbandonedExports(undefined, logger);
    if (abandoned.failed + abandoned.removed > 0) {
      logger.info(abandoned, "abandoned data-export sweep");
    }
    return;
  }
  // The link opens on the storefront, which the service resolves (F-259).
  await runDataExport(job.data.requestId, undefined, logger);
}

export function startDataExportWorker(): Worker {
  const worker = new Worker(QueueName.DataExport, processDataExport, {
    connection: createRedisConnection(),
    concurrency: 1,
  });

  worker.on("failed", (job, err) => {
    // The request row already carries a short, self-written reason; this is the
    // operator's side of the same event. `err.message` is the driver's, which
    // is why it goes here and never onto the row.
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "data-export job failed",
    );
  });

  return worker;
}
