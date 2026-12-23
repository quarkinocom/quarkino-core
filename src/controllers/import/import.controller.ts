import type { FastifyReply, FastifyRequest } from "fastify";
import { AuditAction, recordAudit } from "../../services/audit/audit.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { prisma } from "../../database/prisma.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import { MediaTooLargeError } from "../../utils/app-error.js";
import { POLICY_KEY } from "../../services/media/policy-defaults.js";
import { loadPolicyByKey } from "../../services/media/policy-resolution.js";
import { streamCeilingFor } from "../../services/media/policy-enforcement.js";
import { getExporter } from "../../services/export/registry.js";
import { resolveExportScope } from "../../services/export/gate.js";
import { applyImport } from "../../services/import/apply.js";
import { createImport, readImportInput } from "../../services/import/import.service.js";
import { buildFailureReport, storeRowFailures } from "../../services/import/failure-report.js";
import {
  beginImportHistoryBatch,
  recordTouchedRecords,
  withImportAttribution,
} from "../../services/import/ledger.js";
import { parseImportFile } from "../../services/import/parse-file.js";
import {
  parseParamsEnvelope,
  resolveImportColumns,
  resolveImportParams,
} from "../../services/import/dynamic-columns.js";
import type { ResolvedImporter } from "../../services/import/define.js";
import {
  checkPreview,
  PREVIEWABLE,
  previewImport,
  recordPreview,
} from "../../services/import/preview.js";
import { getImporter, importerCatalog, mayImport } from "../../services/import/registry.js";
import { buildImportTemplate, templateFileName } from "../../services/import/template.js";
import { assertExportFormat } from "../../services/export/export.service.js";
import { SPREADSHEET_ENCODINGS } from "../../lib/spreadsheet/index.js";
import type { ImportRunContext } from "../../services/import/types.js";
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

/**
 * The narrowing an import runs under — the paired EXPORTER's scope.
 *
 * The same rule the export uses, resolved from the same function, because "which
 * records may this operator touch" has one answer and an import that resolved it
 * differently would let a file reach rows the grid never showed. The WRITE
 * permission was checked when the job was created; this is the record-level
 * narrowing on top of it.
 */
function scopeFor(request: FastifyRequest, job: TransferJob): Omit<ImportRunContext, "tx"> {
  const importer = getImporter(job.definitionKey);
  if (!importer) throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  return { scope: scopeForImporter(request, importer), now: new Date() };
}

/** The same narrowing, for the one caller that has an importer and no job. */
function scopeForImporter(request: FastifyRequest, importer: ResolvedImporter): ExportScope {
  const exporter = getExporter(importer.exporterKey);
  if (!exporter) throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  return resolveExportScope(exporter, actorFrom(request));
}

/**
 * The importer a job runs as, with the columns its recorded parameters imply.
 *
 * Read from the JOB rather than from the request (T57.4a). The parameters were
 * validated and recorded when the job was created, so preview and apply resolve
 * the same column set from the same values — a request that could re-supply
 * them would let an apply run against a column set the preview never saw, which
 * is precisely what the preview token exists to make impossible.
 */
/**
 * The job's importer, if this caller may STILL run it (F-075).
 *
 * The right was asked when the job was created, and a job outlives a grant:
 * one revoked between the upload and the preview, or the preview and the
 * apply, must stop the job rather than ride on the answer it got earlier. The
 * same 404 `createImport` gives, so a revoked right and an unknown importer
 * look alike.
 */
function runnableImporter(request: FastifyRequest, job: TransferJob) {
  const importer = getImporter(job.definitionKey);
  if (!importer || !mayImport(request.adminUser!.grants, importer)) {
    throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  }
  return importer;
}

async function importerForJob(
  request: FastifyRequest,
  job: TransferJob,
): Promise<ResolvedImporter> {
  const importer = runnableImporter(request, job);
  const params = (job.filters ?? {}) as Record<string, unknown>;
  return resolveImportColumns(
    importer,
    params,
    scopeForImporter(request, importer),
    request.adminUser!.grants,
  );
}

/** What may I import? The mirror of the export catalogue. */
export async function listImporters(request: FastifyRequest, reply: FastifyReply) {
  const grants = request.adminUser!.grants;
  return reply.code(200).send({ importers: importerCatalog(grants) });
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
  const grants = request.adminUser!.grants;
  if (!importer || !mayImport(grants, importer)) {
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

/**
 * The job's stored format as the parser names it (T57.6).
 *
 * A mapping rather than a `toLowerCase()`, so a format added to the Prisma enum
 * without a reader here is a type error rather than a runtime surprise.
 */
function importFormatOf(format: TransferJob["format"]): "csv" | "xlsx" | "jsonl" {
  switch (format) {
    case "XLSX":
      return "xlsx";
    case "JSONL":
      return "jsonl";
    default:
      // `JSON` is an EXPORT format only (D57.6): a JSON array has to be held
      // whole to be parsed, which would put back the memory ceiling this
      // engine exists to remove. `upload-gate.ts` refuses the extension, so a
      // job can never carry it.
      return "csv";
  }
}

/** Decide what the file would do, writing nothing. */
export async function previewImportJob(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const job = await requireOwnTransferJob(request.params.id, actorFrom(request));
  // Refused before the file is read (F-079); `recordPreview` asks again in its
  // write, which is what holds against a race.
  if (!(PREVIEWABLE as readonly string[]).includes(job.status)) {
    throw new ConflictError({ messageKey: "transfer.import.preview.not_previewable" });
  }
  const importer = await importerForJob(request, job);

  const parsed = await parseImportFile(
    await readImportInput(job),
    importFormatOf(job.format),
    importer,
  );
  const summary = await previewImport(importer, parsed, scopeFor(request, job));
  const result = await recordPreview(job.id, summary, new Date());
  return reply.code(200).send({
    summary: result.summary,
    previewToken: result.previewToken,
    expiresAt: result.expiresAt.toISOString(),
  });
}

/**
 * Apply what was previewed.
 *
 * The token names the job, and the job names its own upload, so "the file
 * applied is the file previewed" holds by construction rather than by
 * comparison — there is no way to present this token beside a different file.
 */
export async function applyImportJob(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { previewToken: string; mode?: "all_or_nothing" | "best_effort" };
  }>,
  reply: FastifyReply,
) {
  const job = await requireOwnTransferJob(request.params.id, actorFrom(request));
  // Before the token is spent: a caller who may no longer run this import must
  // not use up the preview of somebody who still may (F-075).
  runnableImporter(request, job);
  const check = checkPreview(job, request.body.previewToken, new Date());
  if (!check.ok) throw new BadRequestError({ messageKey: check.key });

  // 🔴 The nonce is CLAIMED here, before anything is read or written (#1003).
  //
  // `checkPreview` is a pure function over a job that was already fetched, so
  // there was nothing between the check and the spend that another request
  // could not interleave with: two applies carrying one token both passed, and
  // the second re-executed the whole file against data the preview no longer
  // described — which is the sentence the old comment gave as its reason for
  // spending the nonce at all.
  //
  // The token hash is in the WHERE, so the claim is the token's, not the id's:
  // a request carrying a stale token cannot take a nonce that has since been
  // reissued.
  const claimed = await prisma.transferJob.updateMany({
    where: { id: job.id, status: "PREVIEWED", previewTokenHash: job.previewTokenHash },
    data: { status: "RUNNING", previewTokenHash: null, previewExpiresAt: null },
  });
  if (claimed.count === 0) {
    // The same answer a job that was never previewed gets. Deliberately not a
    // 409: telling a caller "your token was valid and somebody was faster" is a
    // fact about a secret, and this endpoint already refuses to distinguish an
    // expired preview from a wrong token for that reason.
    throw new BadRequestError({ messageKey: "transfer.import.preview.not_previewed" });
  }

  // ⚠️ The claim is NOT given back if what follows throws — and that is the
  // opposite of the answer the Stripe webhook gives to the same question
  // (#882, W3.4). A webhook must be retried, because its event is the only
  // notice we will get. An import must NOT be: `applyImport` may have written
  // some of the file, and re-running a partially applied import against data
  // it no longer describes is the damage this nonce exists to prevent. So a
  // failure marks the job FAILED and leaves it there, where an operator
  // previews it again and decides.
  let result: Awaited<ReturnType<typeof applyImport>>;
  let parsed: Awaited<ReturnType<typeof parseImportFile>>;
  try {
    const importer = await importerForJob(request, job);
    parsed = await parseImportFile(
      await readImportInput(job),
      importFormatOf(job.format),
      importer,
    );
    const batchId = await beginImportHistoryBatch(job.id);
    result = await withImportAttribution(job.requestedById, batchId, () =>
      applyImport(importer, parsed, scopeFor(request, job), {
        ...(request.body.mode ? { mode: request.body.mode } : {}),
      }),
    );
  } catch (error) {
    await prisma.transferJob.updateMany({
      where: { id: job.id, status: "RUNNING" },
      data: { status: "FAILED", finishedAt: new Date() },
    });
    throw error;
  }

  await recordTouchedRecords(job.id, result.touched);
  await storeRowFailures(job.id, parsed, result.failures);
  // The outcome. The nonce was already spent by the claim above; this only
  // settles the status.
  await prisma.transferJob.update({
    where: { id: job.id },
    data: {
      status: result.counts.failed > 0 && result.abortedWithoutWriting ? "FAILED" : "READY",
      finishedAt: new Date(),
    },
  });
  await recordAudit(
    {
      actorId: job.requestedById,
      action: AuditAction.ImportApply,
      targetType: "transfer_job",
      targetId: job.id,
      metadata: { definitionKey: job.definitionKey, mode: result.mode, ...result.counts },
    },
    request.log,
  );

  return reply.code(200).send({
    mode: result.mode,
    counts: result.counts,
    failedRows: result.failures.length,
    abortedWithoutWriting: result.abortedWithoutWriting,
    skips: result.skips,
  });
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
