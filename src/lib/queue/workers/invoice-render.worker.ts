import { Worker } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import {
  runDocumentRender,
  sweepExpiredRenders,
  type InvoiceRenderJob,
} from "../../../services/invoice/render.service.js";

/**
 * The invoice-render worker (M62a T62.5) — one queue, both jobs it carries,
 * the transfer worker's shape: `render` produces one artefact, `sweep` deletes
 * the expired ones. They share a queue so the builder cannot be deployed
 * without the remover.
 *
 * The job holds a render-row id and nothing else. Everything the render needs
 * — the document, the branding, the instance's calendar and zone — is read
 * when the job RUNS, from rows and settings, so nothing sits in Redis to go
 * stale or to be trusted.
 */
export function startInvoiceRenderWorker(): Worker {
  const worker = new Worker<InvoiceRenderJob>(
    QueueName.InvoiceRender,
    async (job) => {
      if (job.name === "sweep") {
        await sweepExpiredRenders();
        return;
      }
      await runDocumentRender(job.data);
    },
    { connection: createRedisConnection() },
  );

  worker.on("failed", (job, err) => {
    // `attemptsMade` counts the attempt that just failed, so reaching the
    // configured attempts means the queue is done with this job. Terminal
    // failure is DELIBERATELY a log marker and not a notification event
    // (render.service.ts says why); this flag is what makes the terminal case
    // greppable without knowing the retry budget.
    const attempts = job?.opts.attempts ?? 1;
    const terminal = (job?.attemptsMade ?? attempts) >= attempts;
    logger.error(
      {
        err,
        jobId: job?.id,
        renderId: job?.data?.renderId,
        attemptsMade: job?.attemptsMade,
        terminal,
      },
      terminal
        ? "invoice render failed terminally; the row holds the reason"
        : "invoice render failed; the queue will retry",
    );
  });
  return worker;
}
