import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { ApplyMode } from "../../services/import/apply.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { orgScopeFor } from "../../services/authz/scope.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";
import { listTransferJobs } from "../../repositories/transfer/transfer-job.repository.js";
import {
  assertExportFormat,
  cancelExport,
  requestExport,
  requireOwnTransferJob,
  resolveDownload,
  resolveDownloadByJob,
  type ResolvedDownload,
} from "../../services/export/export.service.js";
import { cancelImport } from "../../services/import/cancel.js";
import { exporterCatalog } from "../../services/export/registry.js";
import { EXPORT_REQUEST_LIMIT } from "../../config/rate-limit-tiers.js";
import { savedViewsOf } from "../../services/export/filters.js";
import { exportQuotaStatus } from "../../services/export/quota.js";
import type { ExportActor } from "../../services/export/gate.js";
import type { TransferJob } from "../../generated/prisma/client.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";

/**
 * The export endpoints (M42 T42.1c, T42.1e).
 *
 * Six routes serve every exporter there is or will be: what may I export, run
 * one, what are my jobs, how is this one doing, stop it, and collect the file.
 * There is no per-entity controller and no per-entity response schema — adding
 * an exporter is a definition in `services/export/definitions/` and a line in
 * the registry, which is the milestone's whole promise.
 */

/** The acting admin, in the shape the engine takes. */
function actorFrom(request: FastifyRequest): ExportActor {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    organizationId: admin.organization.id,
    grants: admin.grants,
  };
}

type SavedViewOf = Awaited<ReturnType<typeof savedViewsOf>>;

/**
 * What a job looks like on the wire.
 *
 * Deliberately NOT the row. `tokenHash` and `objectKey` are the two columns
 * that would turn a status read into a way to fetch somebody's file, and
 * `errorDetail` is written for ops rather than for the requester — the
 * requester reads `errorKey`, which the client localizes.
 */
function toJobDto(job: TransferJob, savedViewOf: SavedViewOf) {
  return {
    id: job.id,
    direction: job.direction,
    status: job.status,
    format: job.format,
    definitionKey: job.definitionKey,
    filters: job.filters,
    savedView: savedViewOf(job.savedViewId),
    columnKeys: job.columnKeys,
    includesPersonal: job.includesPersonal,
    progress: job.progress,
    rowCount: job.rowCount,
    failedCount: job.failedCount,
    applyMode: (job.importResult as { mode?: ApplyMode } | null)?.mode ?? null,
    fileName: job.fileName,
    sizeBytes: job.sizeBytes,
    expiresAt: job.expiresAt?.toISOString() ?? null,
    filePurgedAt: job.filePurgedAt?.toISOString() ?? null,
    errorKey: job.errorKey,
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
  };
}

/** One job on its own: for an import, its last preview's summary and the apply's outcome. */
function toJobDetailDto(job: TransferJob, savedViewOf: SavedViewOf) {
  return {
    ...toJobDto(job, savedViewOf),
    importPreview: job.direction === "IMPORT" ? (job.previewSummary ?? null) : null,
    importResult: job.direction === "IMPORT" ? (job.importResult ?? null) : null,
  };
}

export async function listExporters(request: FastifyRequest, reply: FastifyReply) {
  const locale = await resolveRequestLocale(request);
  // Exactly the exporters this actor may run, filtered by the SAME check the
  // run path applies — so a key visible in this list is one they can actually
  // use, rather than a menu of refusals.
  return reply.code(200).send({ exporters: exporterCatalog(actorFrom(request), locale) });
}

export interface CreateExportBody {
  definitionKey: string;
  format?: string;
  columns?: string[];
  filters?: Record<string, unknown>;
  savedViewId?: string;
  presetId?: string;
  reason?: string;
}

/**
 * Request an export.
 *
 * 202, always. Every export is a job (D42.2) — including the small ones,
 * because "small enough today" is not a property anybody maintains, and the
 * synchronous path this replaces silently stopped working once a form grew
 * past the request timeout.
 */
export async function createExport(
  request: FastifyRequest<{ Body: CreateExportBody }>,
  reply: FastifyReply,
) {
  const body = request.body;
  const job = await requestExport(
    {
      definitionKey: body.definitionKey,
      format: assertExportFormat(body.format ?? "csv"),
      // An absent `columns` is not an empty selection: it means "what this
      // exporter offers", which the gate resolves against the caller's
      // capabilities. An EMPTY array is a request for nothing and is refused.
      columns: body.columns ?? null,
      filters: body.filters ?? {},
      savedViewId: body.savedViewId ?? null,
      // From the session, never from the body: it decides whether a ROLE-scoped
      // saved view reaches this caller, and a caller who could name their own
      // roles could name somebody else's (T57.8).
      requesterRoleIds: request.adminUser!.roleIds,
      presetId: body.presetId ?? null,
      reason: body.reason ?? null,
      requestedIp: request.ip,
    },
    actorFrom(request),
  );
  const savedViewOf = await savedViewsOf([job], request.adminUser!);
  return reply.code(202).send({ job: toJobDto(job, savedViewOf) });
}

export interface ListJobsQuery extends PageRequest {
  status?: string;
}

export async function listExportJobs(
  request: FastifyRequest<{ Querystring: ListJobsQuery }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  const paging = resolvePage(request.query);
  // A job is the requester's own. An operator reading somebody else's export
  // history would be reading what that person has taken out of the system,
  // which is its own disclosure.
  const [jobs, total] = await listTransferJobs(
    {
      requestedById: actor.id,
      // The reach this caller's grants give, resolved by the shared helper.
      // The repository applies it; handing it a ready-made fragment would make
      // the narrowing a parameter rather than a control.
      //
      // 🔴 `users.list` until #990, which names the CUSTOMER list and has
      // nothing to do with what is being listed here. It was inert twice over —
      // `listTransferJobs` applies `requestedById` unconditionally, and no
      // grant can carry a cross-organisation suffix today (#989) — and both of
      // those are accidents of other code. The day an operator-visible job
      // list arrives the first guard goes; the day #989 is fixed, a holder of
      // `users.list:all_orgs` silently gains cross-tenant reach over export
      // HISTORY, which is a record of what has been taken out of the system.
      //
      // `supervision.list` is the permission the quota read next door already
      // uses for the same question — one operator reading another's export
      // activity — so this is the existing vocabulary rather than a new
      // resource.
      orgScope: orgScopeFor(actor.grants, "supervision.list"),
      organizationId: actor.organizationId,
      ...(request.query.status ? { status: request.query.status as TransferJob["status"] } : {}),
    },
    paging.take,
    paging.skip,
  );
  const savedViewOf = await savedViewsOf(jobs, request.adminUser!);
  return reply.code(200).send({
    jobs: jobs.map((job) => toJobDto(job, savedViewOf)),
    ...pageMeta(total, paging),
  });
}

export async function getExportJob(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const job = await requireOwnTransferJob(request.params.id, actorFrom(request));
  const savedViewOf = await savedViewsOf([job], request.adminUser!);
  return reply.code(200).send({ job: toJobDetailDto(job, savedViewOf) });
}

export async function cancelExportJob(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  const job = await requireOwnTransferJob(request.params.id, actor);
  // One job list shows both directions, so an import named here is stopped as an
  // import is, rather than marked and left running (#274).
  const cancelled =
    job.direction === "IMPORT"
      ? await cancelImport(job, actor.id, request.log)
      : await cancelExport(job.id);
  // 200 either way, with the flag. Cancelling a job that has already finished
  // is not an error — the operator asked for a state the system is already in,
  // and a 409 would make an idempotent retry look like a failure.
  return reply.code(200).send({ cancelled });
}

/**
 * Collect a finished export.
 *
 * The token is in the PATH rather than a query parameter deliberately: query
 * strings reach access logs, referrer headers and analytics far more readily
 * than path segments do, and this one opens a file.
 */
export async function downloadExport(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  return sendDownload(reply, await resolveDownload(request.params.token, actorFrom(request)));
}

/**
 * Collect a finished export by its job id, for its requester (F-249): the way
 * the panel collects the file the worker built, which no token reached.
 */
export async function downloadExportJob(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return sendDownload(reply, await resolveDownloadByJob(request.params.id, actorFrom(request)));
}

async function sendDownload(reply: FastifyReply, resolved: ResolvedDownload) {
  const object = await storageForTarget(resolved.job.storageTarget).getObject(resolved.objectKey);

  // Always an attachment, never inline. A CSV rendered in the browser is a
  // stored-XSS surface on our own origin, and there is no case for previewing
  // an export in a tab.
  reply.header("Content-Type", resolved.contentType);
  reply.header("Content-Disposition", `attachment; filename="${resolved.fileName}"`);
  reply.header("Cache-Control", "private, no-store");
  if (object.contentLength !== undefined) {
    reply.header("Content-Length", String(object.contentLength));
  }
  return reply.code(200).send(object.body);
}

export interface ExportQuotaQuery {
  ownerId?: string;
}

/**
 * How much this operator has exported in the rolling period (M56 T56.5, #379).
 *
 * Readable on demand rather than only when the alert fires — an operator who
 * has to wait for somebody else's email to learn where they stand cannot manage
 * their own work, and a manager investigating an alert should not have to
 * reconstruct the figure from the job list.
 *
 * 🔒 The route's supervision hook has already refused a caller naming somebody
 * else without `supervision.list`. What remains here is the ORGANISATION reach,
 * which the hook deliberately does not decide: a supervisor with an own-org
 * grant asking about an operator in another company gets zero, which is the
 * same answer as an id that does not exist — a filter narrows, never widens.
 */
export async function getExportQuota(
  request: FastifyRequest<{ Querystring: ExportQuotaQuery }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  const status = await exportQuotaStatus({
    operatorId: request.query.ownerId || actor.id,
    organizationId: actor.organizationId,
    orgScope: orgScopeFor(actor.grants, "supervision.list"),
  });
  return reply.code(200).send({ ...status, requestLimit: EXPORT_REQUEST_LIMIT });
}
