import { UnrecoverableError, Worker } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { permissionsInOrganization } from "../../../services/organization/organization-grants.js";
import { holdsReportPermission } from "../../../services/reports/permission.js";
import { getReport } from "../../../services/reports/registry.js";
import { executePrepared, prepareRun } from "../../../services/reports/report.service.js";
import {
  writeRunRecord,
  readRunRecord,
  type ReportRunJob,
} from "../../../services/reports/report-jobs.js";

/**
 * The heavy-report worker (M43 T43.1d).
 *
 * ## The grants are re-resolved here, not carried in the payload
 *
 * The job holds the actor's ID and nothing about what they may do. Their
 * grants are read again when the job runs, so a report queued by somebody
 * whose access was narrowed in the meantime produces the NARROWER answer. That
 * is the same control T43.3c's schedules need, and building it here means the
 * schedule inherits it rather than reinventing it.
 *
 * It also keeps authorisation out of a queue payload, where it would sit in
 * Redis for as long as the job's retention and be trusted by whatever read it.
 */
/**
 * Produce one queued report and record the outcome on its handle.
 *
 * The job body is here rather than inside the worker's closure so it can be
 * driven directly by a test. A BullMQ `Worker` opens a Redis connection and
 * polls; exercising the ACs through one would test BullMQ, and the thing worth
 * asserting is that a run lands in the same cache the inline path reads and
 * that a failure reaches the requester with a reason.
 */
export async function runReportJob(data: ReportRunJob): Promise<void> {
  const existing = await readRunRecord(data.handleId);
  const cacheKey = existing?.cacheKey ?? "";
  const asked = {
    fromDay: data.fromDay,
    toDay: data.toDay,
    granularity: data.granularity,
    calendar: data.calendar,
    filters: data.filters,
  };
  await writeRunRecord({
    id: data.handleId,
    key: data.key,
    status: "running",
    cacheKey,
    request: asked,
  });
  try {
    // Queued by a version that did not name it: refused, and never run with the
    // rights the account holds at the root. Both refusals are final: the queue
    // tries a failed run again, and these would be refused again.
    if (!data.organizationId) {
      throw new UnrecoverableError(
        "This run does not say which organisation it is for. Ask for it again.",
      );
    }
    const grants = await permissionsInOrganization(data.actorId, data.organizationId);
    // Named, because it can be acted on: ask for the right back.
    const permission = getReport(data.key)?.permission;
    if (permission && !holdsReportPermission(grants, permission)) {
      throw new UnrecoverableError(`You no longer hold ${permission} in this organisation.`);
    }
    const prepared = await prepareRun(
      {
        key: data.key,
        from: data.fromDay,
        to: data.toDay,
        granularity: data.granularity,
        calendar: data.calendar,
        filters: data.filters,
      },
      { id: data.actorId, organizationId: data.organizationId, grants },
    );
    await executePrepared(prepared, new Date());
    await writeRunRecord({
      id: data.handleId,
      key: data.key,
      status: "ready",
      // The key the run actually wrote under, which is the one the handle read
      // must look up. Taking it from the prepared run rather than the record
      // means a re-run after an epoch bump still resolves.
      cacheKey: prepared.cacheKey,
      request: asked,
    });
  } catch (err) {
    // The failure is the operator's answer, not only a log line (AC4). It is
    // recorded before the throw so the handle can explain itself even while
    // BullMQ is still retrying.
    await writeRunRecord({
      id: data.handleId,
      key: data.key,
      status: "failed",
      reason: err instanceof Error ? err.message : "unknown error",
      cacheKey,
      request: asked,
    });
    throw err;
  }
}

export function startReportRunWorker(): Worker {
  const worker = new Worker<ReportRunJob>(QueueName.ReportRun, (job) => runReportJob(job.data), {
    connection: createRedisConnection(),
  });

  worker.on("failed", (job, err) => {
    logger.error({ err, jobId: job?.id, report: job?.data.key }, "report run failed");
  });
  return worker;
}
