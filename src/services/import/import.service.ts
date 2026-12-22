import { privateLocation, storageForTarget } from "../../lib/storage/s3-storage.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import type { UploadCandidate } from "../media/policy-enforcement.js";
import type { ExportActor } from "../export/gate.js";
import { resolveExportScope } from "../export/gate.js";
import { getExporter } from "../export/registry.js";
import { resolveImportColumns, resolveImportParams } from "./dynamic-columns.js";
import { getImporter, mayImport } from "./registry.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { acceptImportUpload } from "./upload-gate.js";
import { prisma } from "../../database/prisma.js";

/**
 * Accepting an import file, and the order the guards run in (M42 T42.2f).
 *
 * ## Nothing is stored until everything has agreed
 *
 * The sequence is permission → policy → object → job row, and it is a sequence
 * rather than a set. AC7 asks that a rejection retain no file, and the cheapest
 * way to guarantee that is never to write one: the upload is held in memory —
 * bounded by the policy the gate just applied — and only reaches storage once
 * the operator, the importer and the file have all been accepted.
 *
 * The alternative shape, storing first and validating after, needs a cleanup
 * path that runs on every failure including the ones nobody predicted. Cleanup
 * that has to be correct on the unhappy path is exactly the code that is not.
 */

/** The object an uploaded import file is stored under (D42.7). */
export function importObjectKey(jobId: string, extension: string): string {
  return `imports/${jobId}.${extension}`;
}

export interface CreateImportInput {
  definitionKey: string;
  file: UploadCandidate;
  /**
   * The column parameters, as supplied (T57.4a). Validated against the
   * importer's own narrowed schema here, and RECORDED on the job — a run whose
   * column set depended on "the article type" must still say so after somebody
   * renames it, on the same reasoning `filters` carries for an export.
   */
  params?: Record<string, unknown>;
}

/**
 * Create an import job from an uploaded file.
 *
 * Refuses an importer the caller may not run with a 403 and an unknown one with
 * a 404 — the same split the export catalogue makes, for the same reason: which
 * importers EXIST is not a secret, and which ones this operator may run is
 * already visible to them in the catalogue.
 */
export async function createImport(
  input: CreateImportInput,
  actor: ExportActor,
): Promise<{ id: string }> {
  const importer = getImporter(input.definitionKey);
  if (!importer) {
    throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  }
  // A shared matcher, not a comparison written here. A second implementation of
  // "does this grant cover that permission" is how a wildcard comes to mean one
  // thing on the export surface and another on the import one.
  //
  // 🔴 The SAME refusal an unknown key gets, and deliberately (#1004).
  // `GET /admin/imports/` answers "which imports may I run" by OMISSION, and
  // `GET /admin/imports/{key}/template` already agrees with it — its own comment
  // says why: "a list that hides an importer beside a route that says '403, and
  // yes it exists' tells an operator exactly what has been kept from them, one
  // probe at a time". This route was the other half of that pair.
  //
  // For this caller, an importer they may not run does not exist. The precise
  // reason is in the log, which is where precision belongs.
  // \u{1F534} `mayImport`, not a matcher of its own (#989). The CATALOGUE asks
  // `mayImport`; this is the run path, and the two answering through different
  // functions is how a list comes to offer an importer that 404s on use. They
  // agreed while no grant carried a suffix and no importer sat on a
  // developer-tier resource — neither is a property worth depending on.
  if (!mayImport(actor.grants, importer)) {
    throw new NotFoundError({ messageKey: "transfer.unknown_definition" });
  }

  const exporter = getExporter(importer.exporterKey);
  if (!exporter) throw new NotFoundError({ messageKey: "transfer.unknown_definition" });

  // Resolved BEFORE the upload gate, and deliberately: an undeclared parameter
  // or a missing required one is a mistake in the request, and answering it
  // costs nothing. Reading a twenty-megabyte body first to say "you did not
  // name a content type" is a slower way to give the same answer.
  const params = resolveImportParams(importer, input.params ?? {});

  // Resolved here too, so a parameter that names nothing is a 400 with NO JOB
  // ROW rather than a job that fails at preview. The same shape the entry
  // exporter settled on: the operator gets an answer they can act on, and the
  // job list is not filling with jobs that were never going to run.
  await resolveImportColumns(importer, params, resolveExportScope(exporter, actor), actor.grants);

  // The gate BEFORE the object and before the row. A refusal here has written
  // nothing anywhere (AC1, AC7).
  const accepted = await acceptImportUpload(input.file);

  const job = await prisma.transferJob.create({
    data: {
      direction: "IMPORT",
      status: "QUEUED",
      format: accepted.format === "xlsx" ? "XLSX" : accepted.format === "jsonl" ? "JSONL" : "CSV",
      definitionKey: importer.key,
      requestedById: actor.id,
      organizationId: actor.organizationId,
      inputFileName: input.file.originalName,
      inputSizeBytes: accepted.sizeBytes,
      // An operator's upload, private by nature: where private files go, and
      // recorded so the preview, the apply and the purge look there (#158).
      storageTarget: privateLocation(),
      filters: params as Prisma.InputJsonValue,
    },
  });

  const key = importObjectKey(job.id, accepted.format);
  try {
    const storage = storageForTarget(job.storageTarget);
    await storage.put({
      body: input.file.bytes,
      contentType: accepted.mimeType,
      key,
      // Never cached. An import file is one operator's upload, read once by the
      // worker, and a cache entry for it is a copy nobody is tracking.
      cacheControl: "no-store",
    });
  } catch (error) {
    // The row exists and the object does not, which is the one inconsistency
    // this order can produce. Removing the row is right: a job pointing at an
    // object that was never written can never run, and leaving it would put a
    // permanently QUEUED job in the operator's list with no way to explain it.
    await prisma.transferJob.delete({ where: { id: job.id } }).catch(() => undefined);
    throw error;
  }

  await prisma.transferJob.update({ where: { id: job.id }, data: { inputObjectKey: key } });
  return { id: job.id };
}

/**
 * The uploaded bytes of a job.
 *
 * Takes the job ROW rather than an id, on the same reasoning as
 * `loadFailureReport`: reading the job here would be a read of an
 * organisation-scoped model narrowed by nothing, and the only thing between
 * that and fetching somebody else's upload would be every future caller
 * remembering to authorise first. Requiring the row means the caller already
 * has it, and the only way to get one is `requireOwnTransferJob`.
 */
export async function readImportInput(job: {
  inputObjectKey: string | null;
  inputPurgedAt: Date | null;
  storageTarget: string | null;
}): Promise<Buffer> {
  if (!job.inputObjectKey || job.inputPurgedAt) {
    throw new BadRequestError({ messageKey: "transfer.import.file.purged" });
  }
  const object = await storageForTarget(job.storageTarget).getObject(job.inputObjectKey);
  const chunks: Buffer[] = [];
  for await (const chunk of object.body) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}
