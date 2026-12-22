import { storageForTarget } from "../../lib/storage/s3-storage.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import { logger } from "../../lib/logger.js";
import {
  findExpiredTransferFiles,
  markTransferFilePurged,
} from "../../repositories/transfer/transfer-job.repository.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";

/**
 * The seven-day sweep over generated export files (M42 T42.1f, D42.3).
 *
 * ## Why this is not a `purgeJobs()` entry, and the gap that leaves
 *
 * M37's retention registry models one shape: *delete rows of model X older than
 * N days*, through `deleteMany`. This sweep is the other shape — it deletes
 * OBJECTS and deliberately KEEPS the rows, because that an export happened is
 * an audit fact that outlives the data it produced. Registering it there would
 * make `runPurgeJob` delete the evidence of every bulk disclosure the instance
 * ever made, which is the exact opposite of what D42.3 asks for.
 *
 * So `TransferJob` is classified `retained` in `retention/policy.ts` with the
 * reason spelled out, and the file's own clock lives here.
 *
 * **The honest cost:** `retentionReport()` lists purgeable tables and whether a
 * job claims each one, and it cannot count this sweep. It SAYS so — the
 * `retention.gap.export_files` entry in its `notCovered`, as in the dry-run's
 * (#1045) — but it does not measure it. Widening M37's registry to model an
 * artifact purge is the right change when there are TWO of these, and premature
 * while there is one. The audit entries below are what makes the sweep
 * answerable in the meantime.
 *
 * ## Why the file goes even when it was never collected
 *
 * A generated export is a copy of personal data whose whole purpose is to be
 * collected once. An uncollected one is not a pending errand, it is the copy
 * nobody is watching — exactly the asset an attacker prefers over the database,
 * because it is complete, filtered and already formatted.
 */

/**
 * How many files one sweep removes.
 *
 * Bounded so a backlog cannot turn one scheduled run into a long storage
 * conversation that blocks the queue. The read is ordered oldest-first, so a
 * bounded run always takes the most overdue and a backlog drains rather than
 * leaving one file behind forever.
 */
const SWEEP_BATCH = 200;

export interface PurgeExportFilesResult {
  /** Files whose object was deleted and whose row now records the purge. */
  purged: number;
  /** Files whose object could not be removed; the row is left for the next run. */
  failed: number;
}

/**
 * Delete every export file past its expiry, and record that it went.
 *
 * ORDER MATTERS. The object is deleted first and the row is marked second, so
 * a crash between the two leaves a row that still claims a file — and the next
 * run retries it, because storage deletes are idempotent. The other order would
 * leave an object nothing points at and nothing will ever collect, which is a
 * copy of somebody's data with no owner.
 */
export async function purgeExpiredExportFiles(
  /** A test's fake; otherwise each job's own location (#158). */
  storage?: MediaStorage,
  now: Date = new Date(),
): Promise<PurgeExportFilesResult> {
  const due = await findExpiredTransferFiles(now, SWEEP_BATCH);
  let purged = 0;
  let failed = 0;

  for (const job of due) {
    if (job.objectKey === null) continue;
    try {
      await (storage ?? storageForTarget(job.storageTarget)).delete(job.objectKey);
    } catch (error) {
      // Left for the next run rather than marked purged. Marking a row whose
      // object survived would strand the object permanently: nothing would ever
      // look for it again.
      failed += 1;
      logger.warn({ err: error, transferJobId: job.id }, "export file purge failed");
      continue;
    }
    await markTransferFilePurged(job.id, now);
    purged += 1;

    // Ids and counts, never values — the audit must not become a second copy
    // of the data it is auditing.
    await recordAudit({
      action: AuditAction.TransferFilePurged,
      targetType: AuditTargetType.Transfer,
      targetId: job.id,
      organizationId: job.organizationId,
      metadata: {
        definitionKey: job.definitionKey,
        rowCount: job.rowCount,
        includesPersonal: job.includesPersonal,
        expiredAt: job.expiresAt?.toISOString() ?? null,
      },
    });
  }

  if (purged > 0 || failed > 0) {
    logger.info({ purged, failed }, "export file sweep");
  }
  return { purged, failed };
}
