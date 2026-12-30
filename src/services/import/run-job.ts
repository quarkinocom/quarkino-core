import { randomBytes } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { prisma } from "../../database/prisma.js";
import { Prisma, type TransferJob } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { transferRunQueue } from "../../lib/queue/queues.js";
import { AuditAction, recordAudit } from "../audit/audit.service.js";
import { resolveExportScope, type ExportActor } from "../export/gate.js";
import { getExporter } from "../export/registry.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import {
  applyImport,
  DEFAULT_APPLY_MODE,
  IMPORT_WORKER_LIMITS,
  type ApplyMode,
  type ApplyResult,
} from "./apply.js";
import { IMPORT_CANCELLED_KEY, ImportCancelled } from "./cancel.js";
import type { ResolvedImporter } from "./define.js";
import { resolveImportColumns } from "./dynamic-columns.js";
import { storeRowFailures } from "./failure-report.js";
import { readImportInput } from "./import.service.js";
import { beginImportHistoryBatch, recordTouchedRecords, withImportAttribution } from "./ledger.js";
import { parseImportFile } from "./parse-file.js";
import {
  hashPreviewToken,
  PREVIEW_TTL_MS,
  updatePreviewable,
  previewImport,
  type PreviewSummary,
} from "./preview.js";
import { getImporter, mayImport } from "./registry.js";
import type { ImportRunContext } from "./types.js";

/**
 * Running an import's preview and apply, in the request or in the worker.
 *
 * The same steps either way: the request answers when they finish, the worker
 * (`?background=true`) records progress on the job as it goes and leaves the
 * outcome on the job, where `GET /admin/exports/jobs/{id}` reads it. A file of
 * tens of thousands of rows takes minutes, longer than an HTTP client waits.
 */

/** What the worker is handed for an import: which phase, and the apply's mode. */
export interface ImportPhaseJob {
  jobId: string;
  phase: "preview" | "apply";
  mode?: ApplyMode;
}

/**
 * The job's importer, if this operator may STILL run it (F-075). A job outlives
 * a grant: one revoked between upload and apply stops the job, in the worker too.
 */
export function runnableImporter(actor: ExportActor, job: TransferJob) {
  const importer = getImporter(job.definitionKey);
  if (!importer || !mayImport(actor, importer)) {
    throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  }
  return importer;
}

/**
 * Refuse an all-or-nothing apply that would hold other people's writes for
 * minutes, unless the caller said they know (see `blockingApply`).
 *
 * Checked BEFORE the preview's token is claimed, on the row count the preview
 * recorded, so a refused operator keeps their preview and applies it again in
 * best-effort mode or with the acknowledgement.
 */
export function assertApplyNotBlocking(
  importer: ResolvedImporter,
  job: Pick<TransferJob, "rowCount">,
  mode: ApplyMode | undefined,
  acknowledged: boolean,
): void {
  const blocking = importer.blockingApply;
  if (!blocking || acknowledged) return;
  if ((mode ?? DEFAULT_APPLY_MODE) !== "all_or_nothing") return;
  const rows = job.rowCount ?? 0;
  if (rows <= blocking.rows) return;
  throw new ConflictError({
    messageKey: blocking.messageKey,
    params: { rows: String(rows), limit: String(blocking.rows) },
  });
}

function scopeOf(actor: ExportActor, importer: ResolvedImporter) {
  const exporter = getExporter(importer.exporterKey);
  if (!exporter) throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  return resolveExportScope(exporter, actor);
}

/** The importer with the columns the job's recorded parameters imply (T57.4a). */
export async function importerForJob(
  actor: ExportActor,
  job: TransferJob,
): Promise<ResolvedImporter> {
  const importer = runnableImporter(actor, job);
  const params = (job.filters ?? {}) as Record<string, unknown>;
  return resolveImportColumns(importer, params, scopeOf(actor, importer), actor.grants);
}

export function runContextFor(actor: ExportActor, job: TransferJob): Omit<ImportRunContext, "tx"> {
  const importer = getImporter(job.definitionKey);
  if (!importer) throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  return { scope: scopeOf(actor, importer), now: new Date() };
}

/** The reader a job's format takes; `JSON` is an export format only (D57.6). */
function importFormatOf(format: TransferJob["format"]): "csv" | "xlsx" | "jsonl" {
  switch (format) {
    case "XLSX":
      return "xlsx";
    case "JSONL":
      return "jsonl";
    default:
      return "csv";
  }
}

async function parsedFor(job: TransferJob, importer: ResolvedImporter) {
  return parseImportFile(await readImportInput(job), importFormatOf(job.format), importer);
}

/**
 * Write how far the run is, and stop it if somebody asked (#274): the row is
 * being written anyway, so the question costs no query of its own.
 *
 * At least 1 once the worker has the job: 0 is what `claimInWorker` takes.
 */
const progressOf = (jobId: string) => async (percent: number) => {
  const { cancelRequestedAt } = await prisma.transferJob.update({
    where: { id: jobId },
    data: { progress: Math.max(1, percent) },
    select: { cancelRequestedAt: true },
  });
  if (cancelRequestedAt) throw new ImportCancelled({ messageKey: "transfer.import.cancelled" });
};

/**
 * The worker takes the job once. BullMQ puts a stalled job back (a worker that
 * died mid-run), and an apply run twice re-applies a file to data the preview
 * no longer describes; so a second delivery finds progress above 0 and stops.
 */
async function claimInWorker(jobId: string): Promise<boolean> {
  const claimed = await prisma.transferJob.updateMany({
    where: { id: jobId, status: "RUNNING", progress: 0 },
    data: { progress: 1 },
  });
  return claimed.count === 1;
}

/** Why a background run ended, as its requester reads it: a lost right can be asked for back. */
function backgroundFailureKey(job: TransferJob, actor: ExportActor, error: unknown): string {
  if (error instanceof ImportCancelled) return IMPORT_CANCELLED_KEY;
  const importer = getImporter(job.definitionKey);
  const lost = importer !== undefined && !mayImport(actor, importer);
  return lost || error instanceof ForbiddenError
    ? "transfer.import_forbidden"
    : "transfer.failed_unknown";
}

/** Decide what the file would do, writing nothing. */
export async function previewJob(
  job: TransferJob,
  actor: ExportActor,
  background = false,
): Promise<PreviewSummary> {
  // Asked to stop while it waited in the queue: nothing is read.
  if (background) await progressOf(job.id)(1);
  const importer = await importerForJob(actor, job);
  const parsed = await parsedFor(job, importer);
  return previewImport(
    importer,
    parsed,
    runContextFor(actor, job),
    background
      ? { transaction: IMPORT_WORKER_LIMITS.transaction, onProgress: progressOf(job.id) }
      : {},
  );
}

/**
 * Start a preview in the worker: the token is minted NOW and returned once, and
 * the job is RUNNING until the worker records the summary. An apply refuses the
 * token until then (`checkPreview` asks for PREVIEWED).
 */
export async function startBackgroundPreview(job: TransferJob): Promise<{ previewToken: string }> {
  const previewToken = randomBytes(32).toString("base64url");
  const started = await updatePreviewable(job.id, {
    status: "RUNNING",
    previewTokenHash: hashPreviewToken(previewToken),
    previewExpiresAt: null,
    previewSummary: Prisma.DbNull,
    progress: 0,
    startedAt: new Date(),
    finishedAt: null,
  });
  if (!started) {
    throw new ConflictError({ messageKey: "transfer.import.preview.not_previewable" });
  }
  await enqueueImportPhase({ jobId: job.id, phase: "preview" });
  return { previewToken };
}

/** The worker's preview: the summary on the job, and the token's clock started. */
async function runBackgroundPreview(job: TransferJob, actor: ExportActor): Promise<void> {
  const summary = await previewJob(job, actor, true);
  const now = new Date();
  await prisma.transferJob.updateMany({
    // The token minted at the start, still this job's: a job previewed again
    // in the meantime has another, and this run's answer is not its.
    where: { id: job.id, status: "RUNNING", previewTokenHash: job.previewTokenHash },
    data: {
      status: "PREVIEWED",
      previewSummary: summary as unknown as Prisma.InputJsonValue,
      previewExpiresAt: new Date(now.getTime() + PREVIEW_TTL_MS),
      rowCount: summary.totalRows,
      failedCount: summary.counts.error,
      progress: 100,
      finishedAt: now,
    },
  });
}

/** What an apply answers, and what the job keeps of it. */
export interface ImportOutcome {
  mode: ApplyMode;
  counts: ApplyResult["counts"];
  failedRows: number;
  abortedWithoutWriting: boolean;
  skips: ApplyResult["skips"];
  skipCounts: ApplyResult["skipCounts"];
  kept: ApplyResult["kept"];
  keptCounts: ApplyResult["keptCounts"];
  /** Only on a best-effort run that was stopped: the rows after the last one counted were not tried. */
  cancelled?: true;
}

/**
 * Apply a job whose preview token was already CLAIMED (the job is RUNNING).
 *
 * A failure marks the job FAILED and is never retried: `applyImport` may have
 * written part of the file, and re-running it against data the preview no
 * longer describes is what the nonce exists to prevent.
 */
export async function applyClaimedJob(
  job: TransferJob,
  actor: ExportActor,
  options: { mode?: ApplyMode; background?: boolean; log?: FastifyBaseLogger },
): Promise<ImportOutcome> {
  // Everything up to the final status is inside the `try`: a throw after the
  // rows were written (the ledger, the failures) must not leave the job RUNNING.
  try {
    // Asked to stop before the first row, in either mode: nothing is written.
    await progressOf(job.id)(1);
    const importer = await importerForJob(actor, job);
    const parsed = await parsedFor(job, importer);
    const batchId = await beginImportHistoryBatch(job.id);
    const result = await withImportAttribution(job.requestedById, batchId, () =>
      applyImport(importer, parsed, runContextFor(actor, job), {
        ...(options.mode ? { mode: options.mode } : {}),
        ...(options.background ? IMPORT_WORKER_LIMITS : {}),
        // In a request too, so that one can be stopped from another tab.
        onProgress: progressOf(job.id),
      }),
    ).catch(async (error: unknown) => {
      // All or nothing, and it threw: its one transaction was rolled back, so
      // nothing was written and the file may be previewed again (`isPreviewable`).
      if ((options.mode ?? DEFAULT_APPLY_MODE) === "all_or_nothing") {
        await prisma.transferJob.update({ where: { id: job.id }, data: { historyBatchId: null } });
      }
      throw error;
    });
    await recordTouchedRecords(job.id, result.touched);
    await storeRowFailures(job.id, parsed, result.failures);
    const outcome: ImportOutcome = {
      mode: result.mode,
      counts: result.counts,
      failedRows: result.failures.length,
      abortedWithoutWriting: result.abortedWithoutWriting,
      skips: result.skips,
      skipCounts: result.skipCounts,
      kept: result.kept,
      keptCounts: result.keptCounts,
      ...(result.cancelled ? { cancelled: true as const } : {}),
    };
    await prisma.transferJob.update({
      where: { id: job.id },
      data: {
        status: result.counts.failed > 0 && result.abortedWithoutWriting ? "FAILED" : "READY",
        // Everything it wrote was undone: the batch marks nothing, and the file
        // may be previewed again (`isPreviewable`).
        ...(result.abortedWithoutWriting ? { historyBatchId: null } : {}),
        importResult: outcome as unknown as Prisma.InputJsonValue,
        progress: 100,
        finishedAt: new Date(),
      },
    });
    await recordAudit(
      {
        actorId: job.requestedById,
        action: AuditAction.ImportApply,
        targetType: "transfer_job",
        targetId: job.id,
        metadata: {
          definitionKey: job.definitionKey,
          mode: result.mode,
          ...result.counts,
          ...(result.cancelled ? { cancelled: true } : {}),
        },
      },
      options.log ?? logger,
    );
    return outcome;
  } catch (error) {
    await prisma.transferJob.updateMany({
      where: { id: job.id, status: "RUNNING" },
      data: {
        status: "FAILED",
        finishedAt: new Date(),
        ...(options.background || error instanceof ImportCancelled
          ? { errorKey: backgroundFailureKey(job, actor, error) }
          : {}),
      },
    });
    throw error;
  }
}

/**
 * Queue a phase. One attempt: a preview is cheap to ask for again, and an
 * apply must never run twice.
 */
export async function enqueueImportPhase(data: ImportPhaseJob): Promise<void> {
  await transferRunQueue.add("run", data, {
    jobId: `${data.jobId}-${data.phase}`,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: true,
  });
}

/** A run its operator stopped did not fail: it is logged, and the queue hears nothing. */
function stoppedOnRequest(job: TransferJob, data: ImportPhaseJob, error: unknown): void {
  if (!(error instanceof ImportCancelled)) throw error;
  logger.info({ jobId: job.id, phase: data.phase }, "import stopped at its operator's request");
}

/** The worker's side of an import job. */
export async function runImportPhase(
  job: TransferJob,
  actor: ExportActor,
  data: ImportPhaseJob,
): Promise<void> {
  if (!(await claimInWorker(job.id))) {
    logger.warn({ jobId: job.id, phase: data.phase }, "import job already taken; not run again");
    return;
  }
  if (data.phase === "preview") {
    try {
      await runBackgroundPreview(job, actor);
    } catch (error) {
      // Nothing was written; the job can be previewed again.
      await prisma.transferJob.updateMany({
        where: { id: job.id, status: "RUNNING", previewTokenHash: job.previewTokenHash },
        data: {
          status: "QUEUED",
          previewTokenHash: null,
          errorKey: backgroundFailureKey(job, actor, error),
          progress: 0,
        },
      });
      stoppedOnRequest(job, data, error);
    }
    return;
  }
  try {
    await applyClaimedJob(job, actor, {
      ...(data.mode ? { mode: data.mode } : {}),
      background: true,
    });
  } catch (error) {
    stoppedOnRequest(job, data, error);
  }
}
