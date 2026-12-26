import { isRecordNotFound } from "../../database/record-not-found.js";
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import { ConflictError } from "../../utils/app-error.js";
import {
  IMPORT_TRANSACTION_OPTIONS,
  PROGRESS_BATCH,
  type ImportTransactionOptions,
} from "./apply.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { ResolvedImporter } from "./define.js";
import type { ParsedFile } from "./parse-file.js";
import { rowFailureErrors, runRowInSavepoint } from "./row-savepoint.js";
import type {
  ImportCellError,
  ImportRunContext,
  ImportValue,
  PreviewEffect,
  PreviewEffectSubject,
  RowAction,
  SkipReason,
} from "./types.js";

/**
 * The preview phase (M42 T42.2b).
 *
 * The phase that makes the most dangerous endpoint in the back office
 * survivable, and the one the precedent does not have at all: there, `array()`
 * writes each row as it reads it, so an operator discovers what a file does by
 * running it against production data.
 *
 * ## "Writes nothing" is a property of the CODE, not of a test
 *
 * The whole phase runs inside a transaction that is **always rolled back**.
 * That is deliberate and it is stronger than being careful:
 *
 * - The match rule and the row validators are the definition's own code, and
 *   they read. Some of them read through helpers that upsert a missing related
 *   record on the way — which is precisely how "preview writes nothing" gets
 *   violated by accident, and the risk the breakdown names.
 * - Careful code stays careful until somebody adds a helper. A rollback stays
 *   correct without anybody remembering it exists.
 *
 * So a preview that DID write is undone by the database rather than caught by
 * review. `preview.test.ts` still asserts the property against a whole-database
 * snapshot, because the guarantee is worth having twice and because the
 * assertion is what tells the next person the property was intended.
 *
 * The one thing written on purpose lands AFTER the rollback, on the job row
 * itself: the counts, the samples, and the nonce that binds the apply.
 */

/** How long an operator has to confirm what they were shown (AC4). */
export const PREVIEW_TTL_MS = 30 * 60 * 1000;

/** How many rows of each category the operator is shown. */
export const PREVIEW_SAMPLE_SIZE = 10;

/** What one previewed row will do, and why. */
export interface PreviewRow {
  rowNumber: number;
  action: RowAction | "error";
  /** The matched record, when there is one. */
  recordId?: string;
  errors?: ImportCellError[];
  /** Why a skipped row is skipped, when its definition says. */
  reason?: SkipReason;
}

export interface PreviewSummary {
  counts: { create: number; update: number; skip: number; error: number };
  /** A bounded sample of each category, in the file's own order. */
  samples: { create: PreviewRow[]; update: PreviewRow[]; skip: PreviewRow[]; error: PreviewRow[] };
  /** Headers the file carried that the importer does not know (AC of T42.2a). */
  extraColumns: string[];
  /** Read-only columns the file omitted. */
  missingOptional: string[];
  /** Total rows considered, which is every non-blank row. */
  totalRows: number;
  /**
   * What the file does to what a buyer is CHARGED (M57 T57.9, #673).
   *
   * Absent — the key itself missing, not present and undefined — for every
   * importer that does not implement the hook, so an existing client's bytes
   * are unchanged and an existing assertion still holds.
   */
  effect?: PreviewEffect;
}

/** A preview, plus the one-time secret the operator confirms with. */
export interface PreviewResult {
  summary: PreviewSummary;
  /** Returned ONCE, never stored. Only its hash is kept. */
  previewToken: string;
  expiresAt: Date;
}

/** The nonce is stored hashed, on the same reasoning as the download token. */
export function hashPreviewToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

/**
 * A deliberate, private error used to roll the preview transaction back.
 *
 * Prisma's interactive transactions commit unless the callback throws, so this
 * is the mechanism rather than an error condition. It never escapes this
 * module.
 */
class PreviewRollback extends Error {
  constructor(readonly outcome: PreviewOutcome) {
    super("preview complete — rolling back");
  }
}

interface PreviewOutcome {
  rows: PreviewRow[];
  counts: PreviewSummary["counts"];
  effect?: PreviewEffect;
}

/**
 * Decide what every row would do, writing nothing.
 *
 * Takes the parsed file rather than the bytes: parsing already happened and
 * already refused what it had to (T42.2a). What is left is the part that needs
 * the database — does this row match a record, and does the definition consider
 * it valid in context.
 */
export interface PreviewOptions {
  /** The transaction's bounds. Default {@link IMPORT_TRANSACTION_OPTIONS}. */
  transaction?: ImportTransactionOptions;
  /** Called with a whole-number percentage, at most once per PROGRESS_BATCH rows. */
  onProgress?: (percent: number) => Promise<void>;
}

export async function previewImport(
  importer: ResolvedImporter,
  parsed: ParsedFile,
  context: Omit<ImportRunContext, "tx">,
  options: PreviewOptions = {},
): Promise<PreviewSummary> {
  let outcome: PreviewOutcome = {
    rows: [],
    counts: { create: 0, update: 0, skip: 0, error: 0 },
  };

  try {
    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const runContext: ImportRunContext = { ...context, tx, previewing: true };
      const rows: PreviewRow[] = [];
      const counts = { create: 0, update: 0, skip: 0, error: 0 };
      // Only the rows that CHANGE something. A skip has no effect to show, and
      // an error has no values to resolve — including either would spend the
      // sample on rows whose answer is already known.
      const changing: PreviewEffectSubject[] = [];

      for (const [index, row] of parsed.rows.entries()) {
        const done = index + 1;
        if (options.onProgress && (done % PROGRESS_BATCH === 0 || done === parsed.rows.length)) {
          // Before the row, so the figure is what has been decided; 99 at most until recorded.
          await options.onProgress(Math.min(99, Math.floor((index / parsed.rows.length) * 100)));
        }
        if (!row.outcome.ok) {
          rows.push({ rowNumber: row.rowNumber, action: "error", errors: row.outcome.errors });
          counts.error += 1;
          continue;
        }
        const values = row.outcome.values;

        // Every database-touching part of the row, inside a savepoint (#1090).
        // One unwritable row used to take the whole preview down and show the
        // operator an error instead of the 499 rows that would have imported;
        // a plain `try` would have shown them one real failure followed by a
        // spurious one per remaining row, because a PostgreSQL error aborts the
        // transaction. See `row-savepoint.ts` for what was measured.
        const attempt = await runRowInSavepoint(tx, () =>
          describeRow(importer, values, runContext),
        );
        if (!attempt.ok) {
          rows.push({
            rowNumber: row.rowNumber,
            action: "error",
            errors: attempt.refusal
              ? [...attempt.refusal]
              : rowFailureErrors(row.rowNumber, attempt.kind),
          });
          counts.error += 1;
          continue;
        }

        const described = attempt.value;
        if (described.kind === "error") {
          rows.push({ rowNumber: row.rowNumber, action: "error", errors: described.errors });
          counts.error += 1;
          continue;
        }

        const matched = described.recordId === undefined ? {} : { recordId: described.recordId };
        rows.push({
          rowNumber: row.rowNumber,
          action: described.action,
          ...matched,
          ...(described.reason ? { reason: described.reason } : {}),
        });
        counts[described.action] += 1;
        if (described.action !== "skip") {
          changing.push({ rowNumber: row.rowNumber, values, action: described.action, ...matched });
        }
      }

      // AFTER every apply, and inside the same transaction — which is what
      // makes the answer describe the state the operator is approving rather
      // than the one they are leaving. See `ImporterDefinition.previewEffect`.
      const effect = importer.previewEffect
        ? await effectFor(importer.previewEffect, changing, runContext)
        : undefined;

      // Always. The transaction exists to be undone.
      throw new PreviewRollback({ rows, counts, ...(effect ? { effect } : {}) });
    }, options.transaction ?? IMPORT_TRANSACTION_OPTIONS);
  } catch (error) {
    if (!(error instanceof PreviewRollback)) throw error;
    outcome = error.outcome;
  }

  return {
    counts: outcome.counts,
    samples: {
      create: sample(outcome.rows, "create"),
      update: sample(outcome.rows, "update"),
      skip: sample(outcome.rows, "skip"),
      error: sample(outcome.rows, "error"),
    },
    extraColumns: parsed.extraColumns,
    missingOptional: parsed.missingOptional,
    totalRows: parsed.rows.length,
    // Conditional, never `effect: outcome.effect`. An always-present key whose
    // value is undefined survives a shape comparison and changes the stored
    // JSON's shape for every importer that has no hook, which is the one thing
    // this addition promised not to do.
    ...(outcome.effect ? { effect: outcome.effect } : {}),
  };
}

/** What one row would do, or why it cannot — the part that reads and writes. */
type RowDescription =
  | { kind: "error"; errors: ImportCellError[] }
  | { kind: "described"; action: RowAction; recordId?: string; reason?: SkipReason };

/**
 * Decide one row, running the definition's own validator, matcher and `apply`.
 *
 * Lifted out of the loop so that {@link runRowInSavepoint} wraps exactly the
 * row's own work: the rollback that ends the preview is thrown by the caller,
 * outside the savepoint, where it cannot be swallowed and turned into a commit.
 */
async function describeRow(
  importer: ResolvedImporter,
  values: Record<string, ImportValue>,
  runContext: ImportRunContext,
): Promise<RowDescription> {
  // The definition's own validator, which may read. Any write it does is
  // undone below with everything else.
  const errors = importer.validateRow ? await importer.validateRow(values, runContext) : [];
  if (errors.length > 0) return { kind: "error", errors };

  const match = await importer.match.find(values, runContext);

  // Reported in the PREVIEW, not saved for the apply. A row the operator may
  // not write is something they should see before agreeing to anything —
  // discovering it afterwards, in a failure report, is the ergonomics this
  // phase exists to fix.
  if (match.kind === "out_of_scope") {
    return {
      kind: "error",
      errors: [
        {
          column: importer.match.columns[0] ?? "",
          key: "transfer.import.row.out_of_scope",
          value: String(values[importer.match.columns[0] ?? ""] ?? ""),
        },
      ],
    };
  }

  // The definition's OWN apply decides the action, run inside the transaction
  // that is about to be rolled back.
  //
  // The obvious implementation infers it — matched means update, no match means
  // create — and it is wrong in the case T42.3d AC1 names: a row whose values
  // already match its record is a SKIP, and a preview that calls it an update
  // tells an operator that re-importing an unmodified export will change two
  // thousand rows. It will change none. That was found by the price round-trip
  // and not by review.
  //
  // Running the real `apply` is what makes the preview PREDICTIVE rather than
  // plausible: the same code decides both times, so the two cannot disagree. It
  // is safe because the rollback is unconditional — the only thing a definition
  // must not do in `apply` is write outside its own transaction, which is
  // already the contract.
  const written = await importer.apply(values, existingFor(match), runContext);
  return {
    kind: "described",
    action: written.action,
    ...(match.kind === "matched" && match.id ? { recordId: match.id } : {}),
    ...(written.action === "skip" && written.reason ? { reason: written.reason } : {}),
  };
}

/**
 * Run a definition's effect hook over a bounded sample, and say what was left.
 *
 * The bound is `PREVIEW_SAMPLE_SIZE` — the same number of rows the operator is
 * already shown per category, so the effect covers what they can actually see.
 * `omittedRows` is filled HERE because only the engine knows the total: the
 * hook is handed the sample and cannot count what it was not given.
 */
async function effectFor(
  hook: NonNullable<ResolvedImporter["previewEffect"]>,
  changing: readonly PreviewEffectSubject[],
  context: ImportRunContext,
): Promise<PreviewEffect> {
  const sampled = changing.slice(0, PREVIEW_SAMPLE_SIZE);
  const effect = await hook(sampled, context);
  return { ...effect, omittedRows: changing.length - sampled.length };
}

/** The matched record in the shape `apply` takes, or null for a create. */
function existingFor(match: { kind: string; id?: string }): { id: string } | null {
  return match.kind === "matched" && match.id ? { id: match.id } : null;
}

function sample(rows: readonly PreviewRow[], action: PreviewRow["action"]): PreviewRow[] {
  return rows.filter((row) => row.action === action).slice(0, PREVIEW_SAMPLE_SIZE);
}

/**
 * Record a completed preview on the job and mint the confirmation nonce.
 *
 * The nonce is what makes AC3 true: an apply presents it, and it resolves to
 * exactly one job — so "the file applied is the file previewed" holds because
 * the token names the job the preview ran on, and the job names its own upload.
 * There is no way to present this token beside a different file.
 */
/**
 * The jobs an import may be previewed on: uploaded, previewed and not yet
 * applied, or ended with nothing written (#349).
 *
 * The last is what `historyBatchId` says: a run takes its batch before it writes
 * the first row, and gives it back when everything it wrote was undone
 * (`applyClaimedJob`). One bad row under all-or-nothing leaves the file as good as
 * it was, so the operator previews it again and chooses best effort, rather than
 * uploading it once more. A job that failed with its batch kept may have written
 * part of the file, or may still be writing it (F-079, #882): not that one.
 */
const PREVIEWABLE_STATUSES = ["QUEUED", "PREVIEWED"] as const;

const PREVIEWABLE = {
  OR: [{ status: { in: [...PREVIEWABLE_STATUSES] } }, { status: "FAILED", historyBatchId: null }],
} satisfies Prisma.TransferJobWhereInput;

/** {@link PREVIEWABLE}, of a row already read. */
export function isPreviewable(job: { status: string; historyBatchId: string | null }): boolean {
  return (
    (PREVIEWABLE_STATUSES as readonly string[]).includes(job.status) ||
    (job.status === "FAILED" && job.historyBatchId === null)
  );
}

/** What a run that wrote nothing left on its job, forgotten by the preview after it. */
const WITHOUT_LAST_RUN = {
  importResult: Prisma.DbNull,
  errorKey: null,
  errorDetail: null,
  // A stop asked of that run is not asked of the next one (#274).
  cancelRequestedAt: null,
  rowErrorsTruncated: false,
  rowErrors: { deleteMany: {} },
} satisfies Prisma.TransferJobUpdateInput;

/** Write to a job if it may be previewed now, and forget the run before: false when it may not. */
export async function updatePreviewable(
  jobId: string,
  data: Prisma.TransferJobUpdateInput,
): Promise<boolean> {
  try {
    await prisma.transferJob.update({
      where: { id: jobId, ...PREVIEWABLE },
      data: { ...WITHOUT_LAST_RUN, ...data },
      select: { id: true },
    });
    return true;
  } catch (error) {
    if (isRecordNotFound(error)) return false;
    throw error;
  }
}

export async function recordPreview(
  jobId: string,
  summary: PreviewSummary,
  now: Date,
): Promise<PreviewResult> {
  const previewToken = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + PREVIEW_TTL_MS);

  // Only a job that has written nothing may be previewed (F-079). The state is in
  // the WHERE, so a preview racing an apply loses to it rather than minting a
  // fresh token for a second apply to run beside the first.
  const recorded = await updatePreviewable(jobId, {
    status: "PREVIEWED",
    previewTokenHash: hashPreviewToken(previewToken),
    previewExpiresAt: expiresAt,
    // The summary's optional fields make it structurally incompatible with
    // Prisma's JSON input type, which forbids `undefined`. It is plain data
    // and serialises exactly, so the cast is the honest expression of that
    // rather than a reshaping nobody would maintain.
    previewSummary: summary as unknown as Prisma.InputJsonValue,
    rowCount: summary.totalRows,
    failedCount: summary.counts.error,
    progress: 100,
    finishedAt: now,
  });
  if (!recorded) {
    throw new ConflictError({ messageKey: "transfer.import.preview.not_previewable" });
  }

  return { summary, previewToken, expiresAt };
}

/** Why an apply was refused, or null when the preview may be applied. */
export type PreviewCheck =
  | { ok: true }
  | { ok: false; key: "transfer.import.preview.not_previewed" }
  | { ok: false; key: "transfer.import.preview.expired" }
  | { ok: false; key: "transfer.import.preview.token_mismatch" };

/**
 * Is this token a valid confirmation of this job's preview?
 *
 * Compares the HASH, so a leaked job row cannot be used to confirm somebody
 * else's import — the same reasoning as the download token, and the reason
 * these are two columns rather than one.
 */
export function checkPreview(
  job: {
    status: string;
    previewTokenHash: string | null;
    previewExpiresAt: Date | null;
  },
  token: string,
  now: Date,
): PreviewCheck {
  if (job.status !== "PREVIEWED" || !job.previewTokenHash) {
    return { ok: false, key: "transfer.import.preview.not_previewed" };
  }
  if (job.previewTokenHash !== hashPreviewToken(token)) {
    return { ok: false, key: "transfer.import.preview.token_mismatch" };
  }
  // Expiry is checked LAST, so a wrong token on an expired preview reports the
  // wrong token: telling somebody their token was right but late is a fact
  // about a secret they may not hold.
  if (!job.previewExpiresAt || job.previewExpiresAt.getTime() <= now.getTime()) {
    return { ok: false, key: "transfer.import.preview.expired" };
  }
  return { ok: true };
}
