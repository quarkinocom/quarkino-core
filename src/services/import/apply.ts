import { AppError } from "../../utils/app-error.js";
import { ERROR_CODES } from "../../i18n/error-codes.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { ImportCancelled } from "./cancel.js";
import type { ResolvedImporter } from "./define.js";
import { captureImportChange, readHistoryBefore } from "./ledger.js";
import type { ParsedFile, ParsedRow } from "./parse-file.js";
import { ImportRowRefusal } from "./row-refusal.js";
import { classifyRowFailure, rowFailureErrors } from "./row-savepoint.js";
import type { RowFailureKind } from "./row-savepoint.js";
import type {
  ImportCellError,
  ImportRunContext,
  ImportValue,
  RowAction,
  SkipReason,
} from "./types.js";

/**
 * The apply phase and the failure policy (M42 T42.2c).
 *
 * ## Two modes, chosen rather than inherited
 *
 * The precedent has exactly one behaviour — write each valid row, count the
 * rest — and no way to ask for anything else. Here there are two, and **there
 * is no third accidental one**: omitting the mode gives all-or-nothing, because
 * the safer of two options is the one an operator who did not think about it
 * should get (AC7).
 *
 * ## How batching and the transactional boundary interact
 *
 * The breakdown asks for this to be decided here rather than discovered, so:
 *
 * **All-or-nothing is ONE transaction for the whole run.** Batching inside it
 * is about how many rows are held at once, never about commit points — a
 * boundary that opened partway through would make "no row is applied" false in
 * exactly the case it is claimed for. The cost is real and is bounded rather
 * than hidden: a long transaction holds locks, so this mode REFUSES a file past
 * {@link ALL_OR_NOTHING_MAX_ROWS} and says to use best-effort. A refusal an
 * operator can act on beats a transaction that times out at row 40,000.
 *
 * **Best-effort gives each ROW its own transaction.** Not each batch: a batch
 * transaction that rolls back on one bad row and then retries the batch
 * row-by-row can apply a row twice — once in the attempt that failed for an
 * unrelated reason, once in the retry — and AC2 asks that the counts reconcile
 * EXACTLY with what changed. Per-row isolation is slower and it is the only
 * shape where that reconciliation is true by construction.
 *
 * ## What this does NOT stream, said plainly
 *
 * The export engine streams and holds a bounded number of rows. This does not,
 * and cannot: a spreadsheet is a ZIP of XML and a CSV needs its quoting
 * resolved, so the file is parsed whole before the first row is applied. Memory
 * here is bounded by the FILE bound (T42.2f's upload policy and the row limits
 * in the readers), not by streaming. AC6's "without exhausting memory" is true
 * in that sense and not in the export's sense, and the difference is worth
 * knowing rather than glossing.
 */

/** Rows past which all-or-nothing is refused rather than attempted. */
export const ALL_OR_NOTHING_MAX_ROWS = 20_000;

/** Rows between progress writes, so a large import is not a write storm. */
export const PROGRESS_BATCH = 200;

export type ApplyMode = "all_or_nothing" | "best_effort";

/** The safer mode, applied when the caller did not choose (AC7). */
export const DEFAULT_APPLY_MODE: ApplyMode = "all_or_nothing";

export interface RowFailure {
  rowNumber: number;
  errors: ImportCellError[];
}

/** One record an import touched, for T42.2e's ledger. */
export interface TouchedRecord {
  rowNumber: number;
  model: string;
  recordId: string;
  action: "create" | "update";
}

/** One skipped row and why, when its definition said why. */
export interface RowSkip extends SkipReason {
  rowNumber: number;
}

/** One row that was written, but not whole: what it left alone, and why. */
export interface RowKept extends SkipReason {
  rowNumber: number;
  action: "create" | "update";
}

/**
 * How many skipped rows a run lists PER REASON; `skipCounts` is always whole.
 * Per reason, so a re-import of 27,000 unchanged rows cannot crowd out the one
 * row skipped because it was edited in the panel.
 */
export const MAX_SKIPS_PER_REASON = 200;

export interface ApplyResult {
  mode: ApplyMode;
  counts: { created: number; updated: number; skipped: number; failed: number };
  failures: RowFailure[];
  /** Skipped rows that carry a reason, the first {@link MAX_SKIPS_PER_REASON} of each. */
  skips: RowSkip[];
  /** How many rows were skipped for each reason, whole. */
  skipCounts: Record<string, number>;
  /** Rows that were written and left something of the record alone, as `skips`. */
  kept: RowKept[];
  keptCounts: Record<string, number>;
  touched: TouchedRecord[];
  /** The last row number durably applied, so an interrupted run can resume. */
  appliedThroughRow: number;
  /** True when all-or-nothing aborted and nothing was written. */
  abortedWithoutWriting: boolean;
  /** Set when a best-effort run was asked to stop with rows left (#274). */
  cancelled?: true;
}

/**
 * The bound on an import's transaction, the preview's and the apply's alike.
 *
 * Generous because the run is bounded by row count instead: a file inside
 * ALL_OR_NOTHING_MAX_ROWS finishes well inside it, and a file outside it was
 * refused before the transaction opened. The preview walks the same rows in
 * the same way and had only Prisma's default five seconds (F-251), so a file
 * the apply would take was too large to preview.
 */
export const IMPORT_TRANSACTION_OPTIONS = { timeout: 120_000, maxWait: 10_000 } as const;

/** A transaction's bounds, as Prisma takes them. */
export interface ImportTransactionOptions {
  timeout: number;
  maxWait: number;
}

/**
 * The bounds of a run in the WORKER (`?background=true`), where no HTTP client
 * is waiting on it. A file of 50,000 rows at the division import's ~17 ms a row
 * is about 15 minutes; half an hour leaves room, and the stuck-transfer sweep
 * (two hours) is still well beyond it.
 */
export const IMPORT_WORKER_LIMITS = {
  transaction: { timeout: 30 * 60_000, maxWait: 10_000 },
  maxAllOrNothingRows: 50_000,
} as const;

/** A run this import refuses to start, answered as a 400 with its own message key (F-250). */
export class ApplyRefused extends AppError {
  constructor(
    readonly key: string,
    readonly detail?: string,
  ) {
    super(
      400,
      ERROR_CODES.BAD_REQUEST,
      detail ? `${key}: ${detail}` : key,
      undefined,
      key,
      detail === undefined ? undefined : { detail },
    );
    this.name = "ApplyRefused";
  }
}

/** Rolls an all-or-nothing run back, carrying what it had decided. */
class AbortRun extends Error {
  constructor(readonly result: ApplyResult) {
    super("all-or-nothing: aborting");
  }
}

/**
 * Carries a failed row's classification out of its own transaction.
 *
 * Private, like {@link AbortRun}: it is a transport rather than an error
 * condition, and it never escapes this module.
 */
class RowFailed extends Error {
  constructor(
    readonly kind: RowFailureKind,
    override readonly cause: unknown,
  ) {
    super("import row failed");
  }
}

export interface ApplyOptions {
  mode?: ApplyMode;
  /** Resume point: rows at or below this were applied by an earlier run. */
  resumeAfterRow?: number;
  /**
   * Called with a whole-number percentage, at most once per PROGRESS_BATCH. An
   * {@link ImportCancelled} it throws stops the run: all-or-nothing rolls back
   * and throws it on, best-effort answers with the rows it had applied.
   */
  onProgress?: (percent: number) => Promise<void>;
  /** The all-or-nothing transaction's bounds. Default {@link IMPORT_TRANSACTION_OPTIONS}. */
  transaction?: ImportTransactionOptions;
  /** The most rows all-or-nothing takes. Default {@link ALL_OR_NOTHING_MAX_ROWS}. */
  maxAllOrNothingRows?: number;
  /** How many skipped rows are listed for each reason. Default {@link MAX_SKIPS_PER_REASON}. */
  maxSkipsPerReason?: number;
}

/**
 * Apply a parsed file.
 *
 * The rows arrive already typed and already validated per cell (T42.2a); what
 * happens here is the part that needs the database — matching, scope, and the
 * write itself.
 */
export async function applyImport(
  importer: ResolvedImporter,
  parsed: ParsedFile,
  context: Omit<ImportRunContext, "tx">,
  options: ApplyOptions = {},
): Promise<ApplyResult> {
  const mode = options.mode ?? DEFAULT_APPLY_MODE;
  const resumeAfter = options.resumeAfterRow ?? 0;
  const rows = parsed.rows.filter((row) => row.rowNumber > resumeAfter);

  const maxRows = options.maxAllOrNothingRows ?? ALL_OR_NOTHING_MAX_ROWS;
  if (mode === "all_or_nothing" && rows.length > maxRows) {
    throw new ApplyRefused("transfer.import.apply.too_large_for_all_or_nothing", String(maxRows));
  }

  return mode === "all_or_nothing"
    ? applyAllOrNothing(importer, rows, context, options)
    : applyBestEffort(importer, rows, context, options);
}

/** The empty result, so both modes start from the same shape. */
function blank(mode: ApplyMode, resumeAfter: number): ApplyResult {
  return {
    mode,
    counts: { created: 0, updated: 0, skipped: 0, failed: 0 },
    failures: [],
    skips: [],
    skipCounts: {},
    kept: [],
    keptCounts: {},
    touched: [],
    appliedThroughRow: resumeAfter,
    abortedWithoutWriting: false,
  };
}

/**
 * One transaction for the whole run; one bad row undoes all of it (AC1).
 *
 * The abort is thrown rather than returned, because that is what makes the
 * database roll back. Returning early would COMMIT everything decided so far,
 * which is the bug this mode exists to prevent.
 */
async function applyAllOrNothing(
  importer: ResolvedImporter,
  rows: readonly ParsedRow[],
  context: Omit<ImportRunContext, "tx">,
  options: ApplyOptions,
): Promise<ApplyResult> {
  const result = blank("all_or_nothing", options.resumeAfterRow ?? 0);

  try {
    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      for (const [index, row] of rows.entries()) {
        const outcome = await applyOneRow(importer, row, { ...context, tx }).catch(
          // A refusal the definition made on purpose is this row's failure,
          // and the run aborts on it like any other. Anything else is not a
          // statement about the row and still takes the run down (#758).
          (error: unknown): RowOutcomeResult => {
            if (error instanceof ImportRowRefusal) {
              return { kind: "failed", errors: [...error.errors] };
            }
            throw error;
          },
        );
        record(result, row, outcome, options.maxSkipsPerReason);
        if (outcome.kind === "failed") {
          result.abortedWithoutWriting = true;
          throw new AbortRun(result);
        }
        await reportProgress(options, index + 1, rows.length);
      }
    }, options.transaction ?? IMPORT_TRANSACTION_OPTIONS);
  } catch (error) {
    if (!(error instanceof AbortRun)) throw error;
    // Nothing was written. The counts describe what WOULD have happened up to
    // the failure, and `abortedWithoutWriting` is what stops a caller reading
    // them as a report of changes.
    return {
      ...error.result,
      counts: { created: 0, updated: 0, skipped: 0, failed: 1 },
      // No row was written, so none was written in part.
      kept: [],
      keptCounts: {},
    };
  }

  result.appliedThroughRow = rows.at(-1)?.rowNumber ?? result.appliedThroughRow;
  return result;
}

/**
 * Each row in its own transaction; a failure isolates to that row (AC2).
 *
 * `appliedThroughRow` advances only on rows that COMMITTED, which is what makes
 * AC4's resume correct: a run interrupted between rows resumes at the first row
 * whose transaction did not complete, and never reapplies one that did.
 */
async function applyBestEffort(
  importer: ResolvedImporter,
  rows: readonly ParsedRow[],
  context: Omit<ImportRunContext, "tx">,
  options: ApplyOptions,
): Promise<ApplyResult> {
  const result = blank("best_effort", options.resumeAfterRow ?? 0);

  for (const [index, row] of rows.entries()) {
    const outcome = await prisma
      .$transaction(async (tx: Prisma.TransactionClient) => {
        try {
          return await applyOneRow(importer, row, { ...context, tx });
        } catch (error) {
          // Classified HERE, while `tx` is still live, and then rethrown: the
          // answer is a question only an open transaction can be asked, and the
          // `catch` below has nothing left to ask. Rethrowing is what rolls the
          // row back — returning the failure would COMMIT whatever this row
          // wrote before it threw, which is the half-applied row this mode
          // exists to prevent. Costs one round trip per FAILED row and none per
          // successful one.
          throw new RowFailed(await classifyRowFailure(tx), error);
        }
      })
      .catch((error: unknown): RowOutcomeResult => ({
        kind: "failed",
        // The definition's own reasons when it refused the row on purpose
        // (#758). Otherwise: a transaction that died outright — a lost
        // connection, a timeout — never reached the classifier, and it died on
        // the database's side.
        errors:
          error instanceof RowFailed && error.cause instanceof ImportRowRefusal
            ? [...error.cause.errors]
            : rowFailureErrors(row.rowNumber, error instanceof RowFailed ? error.kind : "schema"),
      }));

    record(result, row, outcome, options.maxSkipsPerReason);
    if (outcome.kind !== "failed") result.appliedThroughRow = row.rowNumber;
    try {
      await reportProgress(options, index + 1, rows.length);
    } catch (error) {
      if (!(error instanceof ImportCancelled)) throw error;
      // Asked on the last row, there is nothing left to stop.
      if (index + 1 < rows.length) result.cancelled = true;
      break;
    }
  }

  return result;
}

type RowOutcomeResult =
  | { kind: "failed"; errors: ImportCellError[] }
  | { kind: "applied"; action: RowAction; model: string; recordId: string; reason?: SkipReason };

/** Match, scope-check and write one row. */
async function applyOneRow(
  importer: ResolvedImporter,
  row: ParsedRow,
  context: ImportRunContext,
): Promise<RowOutcomeResult> {
  if (!row.outcome.ok) return { kind: "failed", errors: row.outcome.errors };
  const values: Record<string, ImportValue> = row.outcome.values;

  const errors = importer.validateRow ? await importer.validateRow(values, context) : [];
  if (errors.length > 0) return { kind: "failed", errors };

  const match = await importer.match.find(values, context);

  // AC5, and it is the precedent's documented bug. A record the operator may
  // not write is REFUSED and reported. Not skipped — a skip reports a
  // successful import that did less than it said. Not created — a create forks
  // somebody else's record and looks like success from every angle.
  if (match.kind === "out_of_scope") {
    return {
      kind: "failed",
      errors: [
        {
          column: importer.match.columns[0] ?? "",
          key: "transfer.import.row.out_of_scope",
          value: String(values[importer.match.columns[0] ?? ""] ?? ""),
        },
      ],
    };
  }

  const existing = match.kind === "matched" ? { id: match.id } : null;

  // Read BEFORE the write, and only for a model that carries a history — an
  // untracked import returns from this without a query. Captured by the ENGINE
  // rather than by the definition (T42.2e AC1): leaving it to each importer
  // works until the one that forgets, and an import with no history looks
  // exactly like an import that changed nothing.
  const before = await readHistoryBefore(context.tx, importer.model, existing?.id ?? null);

  const written = await importer.apply(values, existing, context);

  // Inside the row's own transaction, so a row that rolls back takes its
  // history entry with it. A history of writes that did not happen is worse
  // than no history: it is evidence of a change nobody can find.
  if (written.action !== "skip") {
    await captureImportChange(context.tx, written.model, written.recordId, before);
  }

  return {
    kind: "applied",
    action: written.action,
    model: written.model,
    recordId: written.recordId,
    ...(written.reason ? { reason: written.reason } : {}),
  };
}

/** Fold one row's outcome into the running result. */
function record(
  result: ApplyResult,
  row: ParsedRow,
  outcome: RowOutcomeResult,
  maxSkipsPerReason: number = MAX_SKIPS_PER_REASON,
): void {
  if (outcome.kind === "failed") {
    result.counts.failed += 1;
    result.failures.push({ rowNumber: row.rowNumber, errors: outcome.errors });
    return;
  }
  const { action, reason } = outcome;
  if (reason) {
    const counts = action === "skip" ? result.skipCounts : result.keptCounts;
    const seen = (counts[reason.key] ?? 0) + 1;
    counts[reason.key] = seen;
    if (seen <= maxSkipsPerReason) {
      if (action === "skip") result.skips.push({ rowNumber: row.rowNumber, ...reason });
      else result.kept.push({ rowNumber: row.rowNumber, action, ...reason });
    }
  }
  if (action === "skip") {
    result.counts.skipped += 1;
    return;
  }
  result.counts[outcome.action === "create" ? "created" : "updated"] += 1;
  // Only rows that actually changed something reach the ledger (T42.2e AC4):
  // a skip is a row that matched a record already holding these values, and
  // recording it would be recording an intent rather than a change.
  result.touched.push({
    rowNumber: row.rowNumber,
    model: outcome.model,
    recordId: outcome.recordId,
    action: outcome.action,
  });
}

/** Bounded progress: at most one write per {@link PROGRESS_BATCH} rows. */
async function reportProgress(options: ApplyOptions, done: number, total: number): Promise<void> {
  if (!options.onProgress) return;
  if (done % PROGRESS_BATCH !== 0 && done !== total) return;
  await options.onProgress(total === 0 ? 100 : Math.floor((done / total) * 100));
}
