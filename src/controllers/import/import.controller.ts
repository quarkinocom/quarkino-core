import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { prisma } from "../../database/prisma.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import { MediaTooLargeError } from "../../utils/app-error.js";
import { POLICY_KEY } from "../../services/media/policy-defaults.js";
import { loadPolicyByKey } from "../../services/media/policy-resolution.js";
import { streamCeilingFor } from "../../services/media/policy-enforcement.js";
import { getExporter } from "../../services/export/registry.js";
import { resolveExportScope } from "../../services/export/gate.js";
import { cancelImport } from "../../services/import/cancel.js";
import { createImport } from "../../services/import/import.service.js";
import { buildFailureReport } from "../../services/import/failure-report.js";
import {
  parseParamsEnvelope,
  resolveImportColumns,
  resolveImportParams,
} from "../../services/import/dynamic-columns.js";
import type { ResolvedImporter } from "../../services/import/define.js";
import { checkPreview, isPreviewable, recordPreview } from "../../services/import/preview.js";
import { getImporter, importerCatalog, mayImport } from "../../services/import/registry.js";
import {
  applyClaimedJob,
  assertApplyNotBlocking,
  enqueueImportPhase,
  importerForJob as importerForRun,
  previewJob,
  runnableImporter,
  startBackgroundPreview,
} from "../../services/import/run-job.js";
import { buildImportTemplate, templateFileName } from "../../services/import/template.js";
import { assertExportFormat } from "../../services/export/export.service.js";
import { SPREADSHEET_ENCODINGS } from "../../lib/spreadsheet/index.js";
import type { TransferJob } from "../../generated/prisma/client.js";
import { requireOwnTransferJob } from "../../services/export/export.service.js";
import { listTouchedRecords } from "../../services/import/ledger.js";
import type { ExportActor } from "../../services/export/gate.js";
import type { ExportScope } from "../../services/export/types.js";
import type { PageRequest } from "../../utils/pagination.js";
import { UPLOAD_TOO_LARGE, byteLimitRefusal } from "../../utils/byte-size.js";

/**
 * The import endpoints (M42 T42.2e).
 *
 * ## Why the ownership guard is the EXPORT service's
 *
 * `requireOwnTransferJob` is not an export concept that happens to be reused —
 * there is ONE job table (D42.1), and "may this operator see this job" has one
 * answer whichever direction it ran in. A second guard here would be a second
 * chance to get it wrong, and the two would drift the first time one of them
 * learned about a new kind of grant.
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

/**
 * What one import touched (T42.2e AC2).
 *
 * The ownership check runs FIRST and on the job, so a ledger page cannot be
 * read by naming somebody else's job id — the records themselves carry no
 * organisation column, because they reach one through the job, and asking them
 * directly would be asking the wrong row.
 */
export async function listJobTouchedRecords(
  request: FastifyRequest<{ Params: { id: string }; Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  const job = await requireOwnTransferJob(request.params.id, actorFrom(request));
  const page = await listTouchedRecords(job.id, request.query);
  return reply.code(200).send(page);
}

/** The narrowing an import runs under, for the one caller that has an importer and no job. */
function scopeForImporter(request: FastifyRequest, importer: ResolvedImporter): ExportScope {
  const exporter = getExporter(importer.exporterKey);
  if (!exporter) throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  return resolveExportScope(exporter, actorFrom(request));
}

/** The job's importer, if this caller may STILL run it (F-075); see `run-job.ts`. */
const importerForJob = (request: FastifyRequest, job: TransferJob) =>
  importerForRun(actorFrom(request), job);

/** What may I import? The mirror of the export catalogue. */
export async function listImporters(request: FastifyRequest, reply: FastifyReply) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send({ importers: importerCatalog(actorFrom(request), locale) });
}

/**
 * A blank file with the right columns and one example row (T57.2, #373).
 *
 * ## Why an importer this caller may not run is a 404 rather than a 403
 *
 * `GET /admin/imports/` already answers "which imports may I run", and it
 * answers by omission — an importer the caller cannot run is simply absent.
 * This route has to agree with that, or the pair becomes an oracle: a list that
 * hides an importer beside a route that says "403, and yes it exists" tells an
 * operator exactly what has been kept from them, one probe at a time.
 *
 * So the two questions collapse into one: for this caller, an importer they may
 * not run does not exist. A misspelled key and a forbidden one are the same
 * answer, which is also the `transfer.download_refused` reasoning.
 */
export async function downloadImportTemplate(
  request: FastifyRequest<{
    Params: { key: string };
    Querystring: { format?: string; params?: string };
  }>,
  reply: FastifyReply,
) {
  const format = assertExportFormat(request.query.format ?? "csv");
  const importer = getImporter(request.params.key);
  const { grants } = request.adminUser!;
  if (!importer || !mayImport(actorFrom(request), importer)) {
    throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  }

  // The template is the file the operator will fill in, so it must carry the
  // SAME columns the upload will accept — a template resolved without the
  // parameters would be a header the importer then rejects, which is the one
  // way this endpoint could make things worse than having no template.
  const resolved = await resolveImportColumns(
    importer,
    resolveImportParams(importer, parseParamsEnvelope(request.query.params)),
    scopeForImporter(request, importer),
    grants,
  );

  const bytes = await buildImportTemplate(resolved, format);
  const fileName = templateFileName(resolved, format);

  // An attachment, never inline, on `downloadExport`'s reasoning: a CSV
  // rendered in the browser is a stored-XSS surface on our own origin, and
  // there is even less reason to preview a template than an export.
  reply.header("Content-Type", SPREADSHEET_ENCODINGS[format].contentType);
  reply.header("Content-Disposition", `attachment; filename="${fileName}"`);
  reply.header("Cache-Control", "private, no-store");
  reply.header("Content-Length", String(bytes.length));
  return reply.code(200).send(bytes);
}

/**
 * The `params` field of a multipart upload, as an object (T57.4a).
 *
 * `@fastify/multipart` exposes the non-file parts on the file part's own
 * `fields`, because they arrived before it. A field that is itself a file is
 * ignored rather than coerced: `params` is a small JSON envelope, and treating
 * an uploaded file as one would be reading arbitrary bytes as configuration.
 */
function paramsFieldOf(data: { fields?: unknown }): Record<string, unknown> {
  const fields = data.fields as Record<string, unknown> | undefined;
  const field = fields?.params;
  const value = field && typeof field === "object" && "value" in field ? field.value : undefined;
  return parseParamsEnvelope(typeof value === "string" ? value : undefined);
}

/**
 * Accept a spreadsheet and open a job for it.
 *
 * The stream aborts at the POLICY's ceiling rather than at some constant here,
 * so an oversized upload is never fully held in memory — a size check that runs
 * after the whole body is buffered is a memory-exhaustion vector, not a
 * validation. This is the M36 rule applied to the most dangerous upload in the
 * back office.
 */
export async function createImportJob(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  const policy = await loadPolicyByKey(POLICY_KEY.ImportFile);
  const data = await request.file({ limits: { fileSize: streamCeilingFor(policy) } });
  if (!data) {
    throw new BadRequestError({ messageKey: "transfer.import.expected_multipart" });
  }

  const bytes = await data.toBuffer();
  if (data.file.truncated) {
    throw new MediaTooLargeError(byteLimitRefusal(UPLOAD_TOO_LARGE, streamCeilingFor(policy)));
  }

  const job = await createImport(
    {
      definitionKey: request.params.key,
      file: { bytes, declaredMime: data.mimetype, originalName: data.filename },
      params: paramsFieldOf(data),
    },
    actorFrom(request),
  );
  return reply.code(201).send({ job });
}

/** Decide what the file would do, writing nothing; in the worker with `?background=true`. */
export async function previewImportJob(
  request: FastifyRequest<{ Params: { id: string }; Querystring: { background?: boolean } }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  const job = await requireOwnTransferJob(request.params.id, actor);
  // Refused before the file is read (F-079); `recordPreview` asks again in its
  // write, which is what holds against a race.
  if (!isPreviewable(job)) {
    throw new ConflictError({ messageKey: "transfer.import.preview.not_previewable" });
  }
  runnableImporter(actor, job);
  if (request.query.background) {
    // The token now, once; the summary on the job when the worker has it.
    const { previewToken } = await startBackgroundPreview(job);
    return reply.code(202).send({ status: "RUNNING", previewToken });
  }
  const summary = await previewJob(job, actor);
  const result = await recordPreview(job.id, summary, new Date());
  return reply.code(200).send({
    summary: result.summary,
    previewToken: result.previewToken,
    expiresAt: result.expiresAt.toISOString(),
  });
}

/**
 * Apply what was previewed; in the worker with `?background=true`.
 *
 * The token names the job, and the job names its own upload, so "the file
 * applied is the file previewed" holds by construction rather than by
 * comparison — there is no way to present this token beside a different file.
 */
export async function applyImportJob(
  request: FastifyRequest<{
    Params: { id: string };
    Querystring: { background?: boolean; acknowledgeBlocking?: boolean };
    Body: { previewToken: string; mode?: "all_or_nothing" | "best_effort" };
  }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  const job = await requireOwnTransferJob(request.params.id, actor);
  // Before the token is spent: a caller who may no longer run this import must
  // not use up the preview of somebody who still may (F-075).
  const importer = runnableImporter(actor, job);
  const check = checkPreview(job, request.body.previewToken, new Date());
  if (!check.ok) throw new BadRequestError({ messageKey: check.key });
  // Also before the claim, so a refused operator keeps the preview.
  assertApplyNotBlocking(
    importer,
    job,
    request.body.mode,
    request.query.acknowledgeBlocking === true,
  );

  // 🔴 The nonce is CLAIMED here, before anything is read or written (#1003).
  //
  // `checkPreview` is a pure function over a job that was already fetched, so
  // two applies carrying one token both passed it. The token hash is in the
  // WHERE, so the claim is the token's, not the id's: a request carrying a
  // stale token cannot take a nonce that has since been reissued.
  const claimed = await prisma.transferJob.updateMany({
    where: { id: job.id, status: "PREVIEWED", previewTokenHash: job.previewTokenHash },
    data: {
      status: "RUNNING",
      previewTokenHash: null,
      previewExpiresAt: null,
      progress: 0,
      startedAt: new Date(),
      // A stop asked of the preview is not asked of this run.
      cancelRequestedAt: null,
      errorKey: null,
    },
  });
  if (claimed.count === 0) {
    // The same answer a job that was never previewed gets. Deliberately not a
    // 409: telling a caller "your token was valid and somebody was faster" is a
    // fact about a secret.
    throw new BadRequestError({ messageKey: "transfer.import.preview.not_previewed" });
  }

  // ⚠️ The claim is NOT given back if what follows fails, here or in the
  // worker: `applyImport` may have written part of the file, and re-running it
  // against data it no longer describes is the damage the nonce prevents
  // (#882). A failure leaves the job FAILED: to be previewed again where nothing
  // was written, and otherwise to be uploaded again (`isPreviewable`).
  const mode = request.body.mode;
  if (request.query.background) {
    await enqueueImportPhase({ jobId: job.id, phase: "apply", ...(mode ? { mode } : {}) });
    return reply.code(202).send({ status: "RUNNING" });
  }
  const outcome = await applyClaimedJob(job, actor, {
    ...(mode ? { mode } : {}),
    log: request.log,
  });
  return reply.code(200).send(outcome);
}

/**
 * Stop a running import (#274).
 *
 * Their own job, and nothing more is asked: an operator who has lost the right
 * to import may still stop what they started. 200 with the flag either way, as
 * the export's cancel answers.
 */
export async function cancelImportJob(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  const job = await requireOwnTransferJob(request.params.id, actor);
  return reply.code(200).send({ cancelled: await cancelImport(job, actor.id, request.log) });
}

/**
 * The rows an import refused, as the operator's own file with one column added (F-252).
 *
 * Their job only, and only while they may still run its importer (F-075). A
 * job with no stored failures is a 404 rather than an empty file: there is
 * nothing to correct.
 */
export async function downloadImportFailures(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const job = await requireOwnTransferJob(request.params.id, actorFrom(request));
  const importer = await importerForJob(request, job);
  const report = await buildFailureReport(job, importer, await resolveRequestLocale(request));
  if (!report) throw new NotFoundError({ messageKey: "transfer.import.report.none" });

  // An attachment, never inline, on `downloadExport`'s reasoning.
  reply.header("Content-Type", SPREADSHEET_ENCODINGS[report.format].contentType);
  reply.header(
    "Content-Disposition",
    `attachment; filename="${job.definitionKey}-failures.${report.format}"`,
  );
  reply.header("Cache-Control", "private, no-store");
  reply.header("Content-Length", String(report.bytes.length));
  return reply.code(200).send(report.bytes);
}
