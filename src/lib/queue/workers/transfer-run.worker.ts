import { Worker } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { permissionsInOrganization } from "../../../services/organization/organization-grants.js";
import { findTransferJobById } from "../../../repositories/transfer/transfer-job.repository.js";
import { runExport } from "../../../services/export/export.service.js";
import {
  reportKeyOfTransfer,
  runReportExport,
} from "../../../services/reports/report-export.service.js";
import { purgeExpiredImportInputs } from "../../../services/import/retention.js";
import { purgeExpiredExportFiles } from "../../../services/export/retention.js";
import { failStuckTransfers } from "../../../services/export/stuck-transfers.js";
import { runImportPhase, type ImportPhaseJob } from "../../../services/import/run-job.js";

/**
 * The transfer worker (M42 T42.1e) — one queue, both jobs it carries.
 *
 * `run` builds one export. `sweep` deletes the expired ones. They share a queue
 * for the reason `data-export` does: a generated export is a copy of somebody's
 * data sitting in storage, so the thing that removes it is the other half of
 * the TTL rather than separate housekeeping, and separating them would make it
 * possible to deploy the builder without the remover.
 *
 * ## The grants are re-resolved here, never carried in the payload
 *
 * The job holds a job id and nothing else. The requester's grants, in the
 * organisation the job was made in, are read again when the job runs, so an export queued by somebody whose access was
 * narrowed in the meantime produces the NARROWER answer — the `report-run`
 * precedent, and the property a scheduled export would inherit for free.
 *
 * It also keeps authorisation out of a queue payload, where it would sit in
 * Redis for the length of the job's retention and be trusted by whatever read
 * it.
 */

export interface TransferRunJob {
  jobId: string;
  /** An import's: which half to run, and the apply's mode (`run-job.ts`). */
  phase?: ImportPhaseJob["phase"];
  mode?: ImportPhaseJob["mode"];
}

/**
 * Run one queued transfer.
 *
 * The body is here rather than inside the worker's closure so a test can drive
 * it directly: exercising this through a real `Worker` would test BullMQ, and
 * what is worth asserting is that the file lands and that a failure reaches the
 * requester with a reason.
 */
export async function runTransferJob(data: TransferRunJob): Promise<void> {
  const job = await findTransferJobById(data.jobId);
  if (!job) {
    // Not an error. A job whose row is gone was deleted deliberately, and
    // throwing would make BullMQ retry a job that can never succeed.
    logger.warn({ jobId: data.jobId }, "transfer job row is gone; nothing to run");
    return;
  }

  const grants = await permissionsInOrganization(job.requestedById, job.organizationId);
  const actor = {
    id: job.requestedById,
    organizationId: job.organizationId,
    grants,
  };

  if (job.direction === "EXPORT") {
    // A REPORT export is the same job, the same file builder, the same object
    // write and the same signed link — only the rows come from an aggregate
    // rather than from a keyset walk over a model (M43 T43.3d). The branch is
    // here and nowhere else, which is what keeps it one export mechanism.
    if (reportKeyOfTransfer(job.definitionKey) !== null) {
      await runReportExport(job.id, actor);
      return;
    }
    await runExport(job.id, actor);
    return;
  }
  // An import runs here only when its operator asked for it (`?background=true`),
  // and then always with the phase it was queued for.
  if (!data.phase) throw new Error(`Import job ${job.id} was queued without a phase.`);
  await runImportPhase(job, actor, {
    jobId: job.id,
    phase: data.phase,
    ...(data.mode ? { mode: data.mode } : {}),
  });
}

export function startTransferRunWorker(): Worker {
  const worker = new Worker<TransferRunJob>(
    QueueName.TransferRun,
    async (job) => {
      if (job.name === "sweep") {
        await purgeExpiredExportFiles();
        // The uploads of imports, on the same window (F-078).
        await purgeExpiredImportInputs();
        // A job a worker died in the middle of (F-567).
        await failStuckTransfers();
        return;
      }
      await runTransferJob(job.data);
    },
    { connection: createRedisConnection() },
  );

  worker.on("failed", (job, err) => {
    logger.error({ err, jobId: job?.id, transferJobId: job?.data?.jobId }, "transfer job failed");
  });
  return worker;
}
