import { createHash } from "node:crypto";
import type { Prisma, TransferJob } from "../../generated/prisma/client.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import { transferRunQueue } from "../../lib/queue/queues.js";
import { SPREADSHEET_ENCODINGS } from "../../lib/spreadsheet/index.js";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
} from "../../utils/app-error.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import {
  createTransferJob,
  findTransferJobById,
  findTransferJobByTokenHash,
  markTransferRunning,
  requestTransferCancel,
  updateTransferJob,
} from "../../repositories/transfer/transfer-job.repository.js";
import { DEFAULT_BATCH_SIZE } from "./build-file.js";
import { buildAndStoreTransferFile, type RunTransferResult } from "./run-file.js";
import {
  assertMayExport,
  availableColumns,
  resolveExportColumns,
  resolveExportReason,
  resolveExportScope,
  type ExportActor,
} from "./gate.js";
import { columnIsPersonal } from "./personal-columns.js";
import { resolveExportFilters } from "./filters.js";
import { resolvePresetColumns } from "./presets.js";
import { getExporter, mayExport, mayExportPersonal } from "./registry.js";
import { EXPORT_FORMATS } from "./types.js";
import type { ExportFormat, ExportRunContext, ExporterDefinition } from "./types.js";

/**
 * The export lifecycle (M42 T42.1c, T42.1e).
 *
 * Request -> queue -> build -> private object -> signed link -> expiry.
 *
 * ## Everything is a job, including the small ones (D42.2)
 *
 * The synchronous path this replaces had no bound, so a form that grew past
 * whatever the request timeout was stopped working with no warning and no way
 * back. "Small enough today" is not a property anybody maintains.
 *
 * ## The link is bound to the requester, and hashed at rest
 *
 * Two separate controls, and both are needed. The HASH means a leaked row — a
 * database backup, an export of this very table — cannot fetch the file. The
 * BINDING means a link that leaks the other way, forwarded in a ticket or
 * pasted into a chat, does not work for whoever receives it. A secret URL has
 * neither property; that is the whole difference between a signed link and a
 * long one.
 */

/**
 * How long a generated file is collectable, and the setting an operator tunes.
 *
 * Seven days from generation, purged whether collected or not (D42.3). A
 * generated export is a COPY of personal data sitting on storage whose whole
 * purpose is to be collected once — keeping it is not caution, it is a second
 * copy of a subject's data that nobody is watching.
 */
export const DEFAULT_FILE_TTL_DAYS = 7;
export const FILE_TTL_SETTING_KEY = "export_file_retention_days";

/**
 * The floor, and why it is not zero.
 *
 * An operator who sets this to nothing has not tightened security, they have
 * made every export fail: the file would be purgeable before the person who
 * asked for it could click the link. One day is the shortest window in which a
 * scheduled export can still be collected by a human being.
 */
export const MIN_FILE_TTL_DAYS = 1;

export interface RequestExportInput {
  definitionKey: string;
  format: ExportFormat;
  /** The operator's chosen columns, or null for "what this exporter offers". */
  columns: readonly string[] | null;
  filters: Record<string, unknown>;
  /** A saved view to take the filters from instead — see T42.1h. */
  savedViewId: string | null;
  /**
   * The roles the requester holds, for ONE question: whether a ROLE-scoped
   * saved view reaches them (T57.8).
   *
   * On the INPUT rather than on `ExportActor`, deliberately. An `ExportActor`
   * is built on six paths — the runner, the report schedule, the import
   * controller — and only one of them can cite a view: a saved view is
   * dereferenced at request time, so by the time a job runs there is nothing
   * left to resolve. Putting it on the actor would have made five call sites
   * carry an empty array that means nothing, which is how a field comes to be
   * filled in wrongly by whoever adds the seventh.
   */
  requesterRoleIds: readonly string[];
  /** A saved COLUMN set to take `columns` from instead (T57.7). Never both. */
  presetId: string | null;
  /** Required when the request carries personal columns (D42.4), refused otherwise. */
  reason: string | null;
  /** The address the request came from, recorded so an odd one is visible later. */
  requestedIp: string | null;
}

/** The exporter this key names, or a 404 that does not leak the registry. */
export function requireExporter(key: string): ExporterDefinition {
  const definition = getExporter(key);
  if (!definition) throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  return definition;
}

/**
 * How a request is built. A caller that builds the file itself, in the same
 * call, says so: the job is then not queued, because a worker that took it
 * would claim it first and the caller's own run would find it already taken
 * (F-248). A scheduled firing is that caller.
 */
export interface RequestExportOptions {
  enqueue?: boolean;
}

/**
 * Accept an export request and queue it.
 *
 * Every gate runs HERE, before the job row exists, so a refused request leaves
 * no trace of a job that never ran — and so the operator is told no in the
 * response rather than by polling a job that turns out to have failed.
 */
export async function requestExport(
  input: RequestExportInput,
  actor: ExportActor,
  options: RequestExportOptions = {},
): Promise<TransferJob> {
  const definition = requireExporter(input.definitionKey);

  assertMayExport(definition, actor);
  const scope = resolveExportScope(definition, actor);
  // Resolved BEFORE the columns, because a dynamic column set is a function of
  // the filters — and recorded on the job as the RESOLVED set, so the file
  // stays explainable after somebody edits the saved view it came from.
  const filters = await resolveExportFilters({
    definition,
    actorId: actor.id,
    actorRoleIds: input.requesterRoleIds,
    actorGrants: actor.grants,
    filters: input.filters,
    savedViewId: input.savedViewId,
  });
  // ⚠️ The preset resolves to a plain list of keys BEFORE the gate below, so a
  // preset is treated exactly as a hand-typed list: the personal-column
  // capability and the `reason` requirement both still apply (D57.7). Resolving
  // it after the gate would make a preset a stored bypass — created once by
  // somebody who held the capability, cited forever by somebody who does not.
  const requestedColumns = await resolvePresetColumns({
    presetId: input.presetId,
    columns: input.columns,
    definition,
    actorId: actor.id,
  });
  const { columns, includesPersonal } = await resolveExportColumns(
    definition,
    actor,
    requestedColumns,
    mayExportPersonal(actor.grants, definition),
    filters,
    scope,
  );
  const reason = resolveExportReason(includesPersonal, input.reason);

  const job = await createTransferJob({
    direction: "EXPORT",
    status: "QUEUED",
    format: input.format.toUpperCase() as "CSV" | "XLSX" | "JSONL" | "JSON",
    definitionKey: definition.key,
    requestedById: actor.id,
    requestedIp: input.requestedIp,
    organizationId: scope.organizationId,
    filters: filters as Prisma.InputJsonValue,
    savedViewId: input.savedViewId,
    columnKeys: columns.map((column) => column.key),
    includesPersonal,
    reason,
  });

  // Ids, counts and flags — never a value from the data being exported. The
  // audit must not become a second copy of the thing it is auditing.
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.TransferRequested,
    targetType: AuditTargetType.Transfer,
    targetId: job.id,
    organizationId: scope.organizationId,
    metadata: {
      definitionKey: definition.key,
      format: input.format,
      columnCount: columns.length,
      includesPersonal,
      orgScope: scope.orgScope,
      recordScope: scope.scope,
    },
  });

  // A SECOND entry for the disclosure, not a flag on the first. An export that
  // carried names and addresses is the act a supervisory authority asks about
  // under Art. 30, and it should be findable by action rather than by
  // filtering every export ever taken on a boolean.
  if (includesPersonal) {
    await recordAudit({
      actorId: actor.id,
      action: AuditAction.TransferPersonalDisclosure,
      targetType: AuditTargetType.Transfer,
      targetId: job.id,
      organizationId: scope.organizationId,
      // The REASON is recorded here and nowhere else: this is the entry that
      // exists to answer "why was this taken" (D42.4).
      metadata: {
        definitionKey: definition.key,
        personalColumns: columns
          .filter((column) => columnIsPersonal(column))
          .map((column) => column.key),
        reason,
      },
    });
  }

  // The payload is the job id and nothing else: no filters, no grants, no rows.
  // A queued job sits in Redis for the length of its retention, and everything
  // it needs is on a row that is already scoped and audited.
  if (options.enqueue !== false) {
    await transferRunQueue.add("run", { jobId: job.id }, { jobId: job.id });
  }
  return job;
}

/** How long a generated file lives, from the setting, never below the floor. */
export async function fileTtlDays(): Promise<number> {
  const setting = await resolveSettingValue(FILE_TTL_SETTING_KEY);
  const raw = Number(setting);
  const days = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_FILE_TTL_DAYS;
  return Math.max(MIN_FILE_TTL_DAYS, Math.floor(days));
}

/** What a run produced. The shape lives with the shared tail that fills it in. */
export type RunExportResult = RunTransferResult;

/**
 * Build one queued export.
 *
 * Exported and driven directly by tests rather than only through a BullMQ
 * `Worker`, on the `runReportJob` precedent: exercising this through a real
 * worker would test BullMQ, and what is worth asserting is that the file lands,
 * the link works only for its requester, and a failure reaches the requester
 * with a reason.
 *
 * The requester's grants are re-resolved by the CALLER and handed in, so an
 * export queued by somebody whose access was narrowed in the meantime produces
 * the narrower answer.
 */
export async function runExport(
  jobId: string,
  actor: ExportActor,
  /** A test's fake; otherwise the location the job recorded when it was created (#158). */
  storage?: MediaStorage,
  now: Date = new Date(),
): Promise<RunExportResult> {
  const job = await findTransferJobById(jobId);
  if (!job) throw new NotFoundError({ messageKey: "transfer.not_found" });

  // A claim, not an update: BullMQ can redeliver, and two runners building one
  // export would both write an object and one would orphan the other's.
  if (!(await markTransferRunning(job.id, now))) {
    return { status: job.status === "READY" ? "READY" : "FAILED", rowCount: job.rowCount ?? 0 };
  }

  try {
    return await runClaimedExport(job, actor, storage ?? storageForTarget(job.storageTarget), now);
  } catch (error) {
    // The claim is taken, so a retry would walk past a job left RUNNING: what
    // stops the run before its file is begun (a filter it cannot read, an
    // access that was narrowed) ends it here, where the requester can see it.
    await updateTransferJob(job.id, {
      status: "FAILED",
      finishedAt: now,
      // A right that has gone is something its requester can ask for back.
      errorKey:
        error instanceof ForbiddenError ? "transfer.export_forbidden" : "transfer.failed_unknown",
      errorDetail: error instanceof Error ? error.name : "unknown",
    });
    throw error;
  }
}

async function runClaimedExport(
  job: TransferJob,
  actor: ExportActor,
  storage: MediaStorage,
  now: Date,
): Promise<RunExportResult> {
  const definition = requireExporter(job.definitionKey);
  const format = job.format.toLowerCase() as ExportFormat;
  // Asked again now, of the rights they have now. A 403 and not the catalogue's
  // 404: the job is their own, so the reason tells them nothing new (#998).
  if (
    !mayExport(actor, definition) ||
    (job.includesPersonal && !mayExportPersonal(actor.grants, definition))
  ) {
    throw new ForbiddenError({ messageKey: "transfer.export_forbidden" });
  }
  const scope = resolveExportScope(definition, actor);
  const columnKeys = job.columnKeys as string[];
  const jobFilters = job.filters as Record<string, unknown>;
  // Resolved again from the job's RECORDED filters rather than carried in the
  // payload: a dynamic column set depends on data (a form's fields, an
  // instance's profile fields), and the run must use what is true when it runs.
  const byKey = new Map(
    (await availableColumns(definition, jobFilters, scope)).map((column) => [column.key, column]),
  );
  const columns = columnKeys.map((key) => byKey.get(key)).filter((column) => column !== undefined);

  const context: ExportRunContext = {
    filters: jobFilters,
    scope,
    columns,
    batchSize: DEFAULT_BATCH_SIZE,
    now,
  };

  const totalRows = await definition.count(context);

  // Everything from here is shared with the report path (T43.3d) — the scratch
  // file, the object write, the hashed token, the expiry and the audit. See
  // `run-file.ts` for why that is a function rather than ninety copied lines.
  return buildAndStoreTransferFile({
    job,
    source: definition,
    fileStem: definition.fileStem,
    format,
    context,
    totalRows,
    storage,
    now,
    ttlDays: await fileTtlDays(),
  });
}

/** Ask a running export to stop. Idempotent; false when it had already finished. */
export function cancelExport(jobId: string, at: Date = new Date()): Promise<boolean> {
  return requestTransferCancel(jobId, at);
}

/** What a download resolved to, ready to stream. */
export interface ResolvedDownload {
  job: TransferJob;
  objectKey: string;
  fileName: string;
  contentType: string;
}

/**
 * Redeem a download token (T42.1c).
 *
 * ## Every refusal below is the SAME refusal, except one
 *
 * A token that never existed, one belonging to another operator, and one for a
 * job that failed all answer `transfer.download_refused`. Telling them apart is
 * how a token space gets probed, and there is nothing an honest caller learns
 * from the difference.
 *
 * The single exception is EXPIRY, and it is deliberate: a file that was purged
 * on its seven-day clock is a different fact from a link that was never valid,
 * and the operator who clicked a week-old link needs to be told to run the
 * export again rather than to go looking for a bug (T42.3a AC6). Expiry is not
 * a secret — it is a property of a link the caller already held.
 */
export async function resolveDownload(
  token: string,
  actor: { id: string },
  now: Date = new Date(),
): Promise<ResolvedDownload> {
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const job = await findTransferJobByTokenHash(tokenHash);
  if (!job) throw new ForbiddenError({ messageKey: "transfer.download_refused" });

  // The binding, and the reason a forwarded link is useless to whoever
  // receives it. A signed URL that only checked the signature would work for
  // anybody who ever saw it.
  if (job.requestedById !== actor.id) {
    throw new ForbiddenError({ messageKey: "transfer.download_refused" });
  }
  return collectFile(job, actor, now);
}

/**
 * Collect a finished export by its JOB, for the operator who requested it
 * (F-249).
 *
 * The token reaches only the runner that built the file, and a panel export is
 * built by the worker, which has nobody to hand it to: the row keeps a hash and
 * the job answer, rightly, carries nothing. So the panel's own file was
 * uncollectable. The requester's session is the binding here, as the token's
 * `requestedById` check is there; somebody else's job, or an import, is the
 * 404 an unknown id gets, on `requireOwnTransferJob`'s reasoning.
 */
export async function resolveDownloadByJob(
  jobId: string,
  actor: { id: string },
  now: Date = new Date(),
): Promise<ResolvedDownload> {
  const job = await requireOwnTransferJob(jobId, actor);
  if (job.direction !== "EXPORT") {
    throw new NotFoundError({ messageKey: "transfer.not_found" });
  }
  return collectFile(job, actor, now);
}

/**
 * Record that this file is leaving, before any of it does.
 *
 * Per COLLECTION, distinct from the request and from the completion: an export
 * downloaded three times is three disclosures of the same file, and an entry on
 * the request alone could not say that. Called wherever a built file goes out:
 * the two downloads, the two addresses that answer with the file itself, and a
 * schedule's delivery. People's own data does not leave off the record; a price
 * list may.
 */
export async function recordCollection(
  job: Pick<
    TransferJob,
    "id" | "organizationId" | "definitionKey" | "rowCount" | "includesPersonal"
  >,
  actorId: string,
): Promise<void> {
  await recordAudit(
    {
      actorId,
      action: AuditAction.TransferDownloaded,
      targetType: AuditTargetType.Transfer,
      targetId: job.id,
      organizationId: job.organizationId,
      metadata: {
        definitionKey: job.definitionKey,
        rowCount: job.rowCount,
        includesPersonal: job.includesPersonal,
      },
    },
    undefined,
    job.includesPersonal
      ? () => new ServiceUnavailableError({ messageKey: "transfer.download_not_recorded" })
      : undefined,
  );
}

/** What both ways of collecting check and record, once the job is the caller's. */
async function collectFile(
  job: TransferJob,
  actor: { id: string },
  now: Date,
): Promise<ResolvedDownload> {
  // Unfinished first: a job still queued or running has no expiry yet, and is
  // not "expired" (only a job reached by id can be one; a token is minted with
  // the file). A failed or cancelled export leaves nothing downloadable (AC6):
  // no object is written until the file is complete.
  if (job.status !== "READY") {
    throw new ForbiddenError({ messageKey: "transfer.download_refused" });
  }
  if (job.filePurgedAt !== null || job.expiresAt === null || job.expiresAt <= now) {
    throw new NotFoundError({ messageKey: "transfer.download_expired" });
  }
  if (job.objectKey === null) {
    throw new ForbiddenError({ messageKey: "transfer.download_refused" });
  }

  await recordCollection(job, actor.id);

  return {
    job,
    objectKey: job.objectKey,
    fileName: job.fileName ?? "export",
    contentType:
      SPREADSHEET_ENCODINGS[job.format.toLowerCase() as ExportFormat]?.contentType ??
      "application/octet-stream",
  };
}

/** The job, if this actor may see it. A job is the requester's own. */
export async function requireOwnTransferJob(
  jobId: string,
  actor: { id: string },
): Promise<TransferJob> {
  const job = await findTransferJobById(jobId);
  // Not-found rather than forbidden for somebody else's job: an operator must
  // not learn that a job id exists by being refused it.
  if (!job || job.requestedById !== actor.id) {
    throw new NotFoundError({ messageKey: "transfer.not_found" });
  }
  return job;
}

/** Refuse a format this build does not write. */
export function assertExportFormat(format: string): ExportFormat {
  // Against `EXPORT_FORMATS` rather than a list written here, so a format added
  // to that array reaches this guard on the same day (T57.6).
  if (!(EXPORT_FORMATS as readonly string[]).includes(format)) {
    throw new BadRequestError({ messageKey: "transfer.unknown_format", params: { format } });
  }
  return format as ExportFormat;
}
