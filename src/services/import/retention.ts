import { storageForTarget } from "../../lib/storage/s3-storage.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import { logger } from "../../lib/logger.js";
import {
  findExpiredImportInputs,
  markImportInputPurged,
} from "../../repositories/transfer/transfer-job.repository.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { fileTtlDays } from "../export/export.service.js";

/**
 * The other half of an import's life (F-078, D42.7).
 *
 * An uploaded import file is a list of customers, prices or entries sitting in
 * storage. `inputPurgedAt` was declared for it and nothing ever wrote it, so
 * every upload was kept for ever. This deletes them on the same window as a
 * generated export file, on the same schedule, in the same order: the object
 * first and the row second, so a crash between the two leaves a row that still
 * names the object and the next run retries it.
 */

/** How many uploads one sweep removes; oldest first, so a backlog drains. */
const SWEEP_BATCH = 200;

export interface PurgeImportInputsResult {
  purged: number;
  failed: number;
}

export async function purgeExpiredImportInputs(
  /** A test's fake; otherwise each job's own location (#158). */
  storage?: MediaStorage,
  now: Date = new Date(),
): Promise<PurgeImportInputsResult> {
  const cutoff = new Date(now.getTime() - (await fileTtlDays()) * 24 * 60 * 60 * 1000);
  const due = await findExpiredImportInputs(cutoff, SWEEP_BATCH);
  let purged = 0;
  let failed = 0;

  for (const job of due) {
    if (job.inputObjectKey === null) continue;
    try {
      await (storage ?? storageForTarget(job.storageTarget)).delete(job.inputObjectKey);
    } catch (error) {
      // Left for the next run: marking a row whose object survived would strand
      // the object, since nothing would look for it again.
      failed += 1;
      logger.warn({ err: error, transferJobId: job.id }, "import upload purge failed");
      continue;
    }
    await markImportInputPurged(job.id, now);
    purged += 1;

    // Ids and counts, never values.
    await recordAudit({
      action: AuditAction.TransferFilePurged,
      targetType: AuditTargetType.Transfer,
      targetId: job.id,
      organizationId: job.organizationId,
      metadata: {
        definitionKey: job.definitionKey,
        file: "import_upload",
        rowCount: job.rowCount,
      },
    });
  }

  if (purged > 0 || failed > 0) logger.info({ purged, failed }, "import upload sweep");
  return { purged, failed };
}
