import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TransferJob } from "../../generated/prisma/client.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import { SPREADSHEET_ENCODINGS } from "../../lib/spreadsheet/index.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import {
  isTransferCancelRequested,
  updateTransferJob,
  updateTransferProgress,
} from "../../repositories/transfer/transfer-job.repository.js";
import { buildExportFile } from "./build-file.js";
import { recordExportAgainstQuotaSafely } from "./quota.js";
import type { ExportFormat, ExportPage, ExportRunContext } from "./types.js";

/**
 * Everything that happens to a transfer AFTER its rows are known
 * (M42 T42.1c/T42.1e, extracted by M43 T43.3d).
 *
 * ## Why this is its own file
 *
 * Two things produce rows now: a registered exporter reading a model in keyset
 * pages, and a report handing over an aggregate it has already computed. What
 * happens to those rows is identical and is the part that carries the
 * guarantees — the file is assembled on scratch disk, no object is written
 * until it is complete, the collection token is stored only as a hash, the
 * link expires on its own clock, and the row count reaches the audit.
 *
 * Copying ninety lines of that into a second caller is how the second one comes
 * to differ. The specific way it would differ is predictable and is why this
 * extraction happened before the report path was written rather than after:
 * somebody would leave out the `finally` that removes the scratch directory, or
 * store the token unhashed because that is one line shorter, and neither shows
 * up in a test of the happy path.
 *
 * So the SOURCE of rows is the parameter and everything else is shared. A
 * report is not an exporter — it cannot honestly name a model in
 * `scoped-tables.ts` or a keyset cursor field, and `defineExporter` rightly
 * refuses one that pretends to — but it produces the same thing: labelled
 * columns and rows, in file order.
 */

/**
 * What a run needs from whatever is producing its rows.
 *
 * Deliberately the two members `buildExportFile` actually calls. An
 * `ExporterDefinition` satisfies it structurally, so the exporter path passes
 * itself and nothing about M42's contract had to move.
 */
export interface TransferRowSource {
  /** The sheet name a spreadsheet carries. */
  label: string;
  page(context: ExportRunContext, after: string | null): Promise<ExportPage>;
}

export interface BuildAndStoreInput {
  job: TransferJob;
  source: TransferRowSource;
  /** The stem of the generated file's name — never the dotted definition key. */
  fileStem: string;
  format: ExportFormat;
  context: ExportRunContext;
  /** How many rows the run expects, for the progress figure. */
  totalRows: number;
  storage: MediaStorage;
  now: Date;
  /** How long the generated file stays collectable. */
  ttlDays: number;
}

export interface RunTransferResult {
  status: "READY" | "CANCELLED" | "FAILED";
  rowCount: number;
  /** The raw collection token, returned ONCE — only its hash is stored. */
  token?: string;
}

/** The object key a run writes under. Never content-addressed — see D42.5. */
export function exportObjectKey(jobId: string, extension: string): string {
  return `exports/${jobId}.${extension}`;
}

/** The name the download is served under. */
export function exportFileName(fileStem: string, extension: string, now: Date): string {
  return `${fileStem}-${now.toISOString().slice(0, 10)}.${extension}`;
}

/** Where a run assembles its file before the object store takes it. */
const SCRATCH_PREFIX = "m42-transfer-";

/**
 * Build one transfer's file, store it, and record what happened.
 *
 * The caller has already claimed the job (`markTransferRunning`) and resolved
 * whatever produces the rows. Everything from here is the same whichever it
 * was.
 */
export async function buildAndStoreTransferFile(
  input: BuildAndStoreInput,
): Promise<RunTransferResult> {
  const { job, context, now, storage } = input;
  const encoding = SPREADSHEET_ENCODINGS[input.format];
  const directory = await mkdtemp(join(tmpdir(), SCRATCH_PREFIX));
  const destinationPath = join(directory, `export.${encoding.extension}`);

  try {
    const built = await buildExportFile({
      definition: input.source,
      format: input.format,
      context,
      destinationPath,
      totalRows: input.totalRows,
      onProgress: async (percent) => {
        await updateTransferProgress(job.id, percent);
      },
      shouldCancel: () => isTransferCancelRequested(job.id),
    });

    if (built.cancelled || built.path === null) {
      // No object was ever written, so there is nothing to remove from storage
      // — the partial file lived on scratch disk and `buildExportFile` deleted
      // it. That ordering is the point: an object store is where a partial file
      // would become addressable.
      await updateTransferJob(job.id, {
        status: "CANCELLED",
        finishedAt: now,
        rowCount: built.rowCount,
      });
      return { status: "CANCELLED", rowCount: built.rowCount };
    }

    const objectKey = exportObjectKey(job.id, encoding.extension);
    const { size } = await stat(built.path);
    await storage.putStream({
      body: createReadStream(built.path),
      contentType: encoding.contentType,
      key: objectKey,
      contentLength: size,
      // Never a public cache. The default on this interface is an immutable
      // one-year cache, which is right for content-addressed media and exactly
      // wrong for a private file with a seven-day life.
      cacheControl: "private, no-store",
    });

    const token = randomBytes(32).toString("base64url");
    await updateTransferJob(job.id, {
      status: "READY",
      progress: 100,
      rowCount: built.rowCount,
      failedCount: 0,
      objectKey,
      sizeBytes: size,
      fileName: exportFileName(input.fileStem, encoding.extension, now),
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(now.getTime() + input.ttlDays * 24 * 60 * 60 * 1000),
      finishedAt: now,
    });

    // The ROW COUNT is the fact worth recording: "who exported the customers"
    // is half an answer, and "who exported eleven thousand customers" is the
    // other half.
    await recordAudit({
      actorId: job.requestedById,
      action: AuditAction.TransferCompleted,
      targetType: AuditTargetType.Transfer,
      targetId: job.id,
      organizationId: job.organizationId,
      metadata: {
        definitionKey: job.definitionKey,
        rowCount: built.rowCount,
        sizeBytes: size,
        includesPersonal: job.includesPersonal,
      },
    });
    // The quota check is the LAST thing, it cannot throw, and both of those
    // are the owner's ruling in code (M56 T56.5, #379): the ceiling is soft, so
    // an operator past their threshold still gets their file, their token and
    // their download. Everything above has already committed — a check that
    // could fail here would turn a notification outage into a failed export.
    await recordExportAgainstQuotaSafely(job, now);
    return { status: "READY", rowCount: built.rowCount, token };
  } catch (error) {
    // The reason the requester reads is a KEY; the detail for ops is a message.
    // Neither is ever the exported contents and neither is a database error
    // verbatim — an export's own data must not leak through the account of what
    // went wrong while building it (the `DataExportRequest` rule).
    await updateTransferJob(job.id, {
      status: "FAILED",
      finishedAt: now,
      errorKey: "transfer.failed_unknown",
      errorDetail: error instanceof Error ? error.name : "unknown",
    });
    return { status: "FAILED", rowCount: 0 };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
