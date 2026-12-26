import type { FastifyBaseLogger } from "fastify";
import { requestImportCancel } from "../../repositories/transfer/transfer-job.repository.js";
import type { TransferJob } from "../../generated/prisma/client.js";
import { ConflictError } from "../../utils/app-error.js";
import { AuditAction, recordAudit } from "../audit/audit.service.js";

/**
 * Stopping an import that is running (#274).
 *
 * The export's shape: a time on the job's row, read by the run at its own safe
 * points. BullMQ's `cancelJob` reaches only the worker instance that holds the
 * job, never one asked from the API process
 * (https://docs.bullmq.io/guide/workers/cancelling-jobs), and Sidekiq answers
 * the same question with a flag the job looks at
 * (https://github.com/sidekiq/sidekiq/wiki/FAQ). The cost is that a stop waits
 * for the next look, up to PROGRESS_BATCH rows away.
 */

/** Thrown by a run that finds it was asked to stop. In a request it is the answer. */
export class ImportCancelled extends ConflictError {
  constructor() {
    super({ messageKey: IMPORT_CANCELLED_KEY });
    this.name = "ImportCancelled";
  }
}

/** What the job says of a run that was stopped with nothing written. */
export const IMPORT_CANCELLED_KEY = "transfer.import.cancelled";

/**
 * Ask a running import to stop. True when it was asked, now or before; false
 * when nothing of it is running. "Asked", not "stopped": a run past its last
 * look finishes, and the job says which it was.
 */
export async function cancelImport(
  job: Pick<TransferJob, "id" | "definitionKey">,
  actorId: string,
  logger?: FastifyBaseLogger,
): Promise<boolean> {
  const answer = await requestImportCancel(job.id, new Date());
  if (answer === "asked") {
    await recordAudit(
      {
        actorId,
        action: AuditAction.ImportCancel,
        targetType: "transfer_job",
        targetId: job.id,
        metadata: { definitionKey: job.definitionKey },
      },
      logger,
    );
  }
  return answer !== "not_running";
}
