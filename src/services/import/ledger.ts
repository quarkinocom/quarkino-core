import { randomUUID } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { withRequestContext } from "../../lib/request-context.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";
import { captureChange } from "../history/capture.js";
import { trackedModels, type TrackedType } from "../history/registry.js";
import type { TouchedRecord } from "./apply.js";

/**
 * The touched-record ledger, and the batch that ties an import to the change
 * history it caused (M42 T42.2e).
 *
 * ## Two records of the same run, answering different questions
 *
 * **The change history** says what changed on a record — field by field, with
 * an actor. It is opt-in per model (D37.1) and eight models carry it.
 *
 * **This ledger** says which records a job touched, for every model, whether or
 * not it has a history.
 *
 * ⚠️ **AC1 cannot hold literally, and this is the reason.** It asks that "every
 * affected record has a change-history entry"; most importable models are not
 * history-tracked, and making them tracked to satisfy the wording would reverse
 * D37.1 by the back door — the largest table in the system would grow by
 * whatever anybody chose to import, which is precisely the outcome opt-in
 * tracking exists to prevent. So the guarantee delivered is: for a TRACKED
 * model, every affected record has an entry, attributed to the operator and
 * correlated to the job through {@link TransferJob.historyBatchId}; for an
 * untracked one, this ledger IS the record. AC1's purpose — an import's effects
 * are attributable and findable — is met for every model. Its wording is met
 * for eight.
 *
 * ## One batch for a run, not one per row
 *
 * Best-effort gives each row its own transaction, so a thousand rows are a
 * thousand writes. Left alone, `captureChanges` would mint a batch id per row
 * and the history would read as a thousand unrelated events. Pinning one batch
 * into the request context for the whole run is what makes "the history this
 * import caused" a single indexed lookup on `change_records.batch_id`, rather
 * than a scan of a timestamp window with a guess at its edges.
 */

/** How many ledger rows are written per statement. */
const LEDGER_BATCH = 500;

/**
 * Run `fn` with the actor and batch every change it captures will carry.
 *
 * The actor is the OPERATOR who asked for the import, never the worker: a
 * change record naming the system sentinel because an import ran in a queue is
 * evidence that quietly names the wrong party, which is worse than no record.
 */
export async function withImportAttribution<T>(
  operatorId: string,
  batchId: string,
  fn: () => Promise<T>,
): Promise<T> {
  return withRequestContext({ actor: { id: operatorId, kind: "ADMIN" }, batchId }, fn);
}

/** Mint the run's batch and pin it to the job before a single row is written. */
export async function beginImportHistoryBatch(jobId: string): Promise<string> {
  const batchId = randomUUID();
  await prisma.transferJob.update({ where: { id: jobId }, data: { historyBatchId: batchId } });
  return batchId;
}

/**
 * Write what the run actually changed.
 *
 * Takes `ApplyResult.touched`, which already excludes skips — a row that
 * matched a record already holding its values did not change it, and recording
 * it would record an intent rather than a change (AC4). The exclusion happens
 * where the outcome is known rather than here, so there is no second place that
 * could disagree about what "touched" means.
 */
export async function recordTouchedRecords(
  jobId: string,
  touched: readonly TouchedRecord[],
): Promise<number> {
  for (let index = 0; index < touched.length; index += LEDGER_BATCH) {
    const slice = touched.slice(index, index + LEDGER_BATCH);
    await prisma.transferTouchedRecord.createMany({
      data: slice.map((record) => ({
        jobId,
        targetType: record.model,
        targetId: record.recordId,
        action: record.action === "create" ? ("CREATE" as const) : ("UPDATE" as const),
        rowNumber: record.rowNumber,
      })),
    });
  }
  return touched.length;
}

export interface TouchedPage {
  records: {
    id: string;
    targetType: string;
    targetId: string;
    action: "CREATE" | "UPDATE";
    rowNumber: number;
  }[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * What one job touched, in one indexed query (AC2).
 *
 * Ordered by `(jobId, id)`, which is the index it reads through. Offset rather
 * than keyset: the first draft paginated by cursor, which pages a large ledger
 * more cheaply and would have been the ONLY endpoint in this API speaking that
 * dialect. A second pagination contract costs every client more than a deep
 * offset scan costs this one endpoint.
 */
export async function listTouchedRecords(
  jobId: string,
  input: PageRequest = {},
): Promise<TouchedPage> {
  const resolved = resolvePage(input);
  const [records, total] = await Promise.all([
    prisma.transferTouchedRecord.findMany({
      where: { jobId },
      orderBy: { id: "asc" },
      skip: resolved.skip,
      take: resolved.take,
      select: { id: true, targetType: true, targetId: true, action: true, rowNumber: true },
    }),
    prisma.transferTouchedRecord.count({ where: { jobId } }),
  ]);

  return { records, ...pageMeta(total, resolved) };
}

/**
 * Which imports touched this record — the reverse question (AC3's purpose).
 *
 * The index that makes this cheap is the one that earns the ledger's write
 * cost. A ledger readable only forwards tells you what a job did if you already
 * suspect that job; this is what somebody staring at a record that looks wrong
 * actually needs.
 */
export async function importsThatTouched(
  targetType: string,
  targetId: string,
): Promise<{ jobId: string; action: "CREATE" | "UPDATE"; rowNumber: number; createdAt: Date }[]> {
  return prisma.transferTouchedRecord.findMany({
    where: { targetType, targetId },
    orderBy: { createdAt: "desc" },
    select: { jobId: true, action: true, rowNumber: true, createdAt: true },
  });
}

/**
 * The history registry key for a Prisma model, or undefined when untracked.
 *
 * A reverse lookup rather than a second map: `trackedModels()` already names the
 * model on each entry, and a lookup table keyed the other way would be a second
 * source of truth that disagrees the first time somebody renames a model.
 */
export function historyTypeForModel(model: string): TrackedType | undefined {
  const found = Object.entries(trackedModels()).find(([, entry]) => entry.model === model);
  return found?.[0] as TrackedType | undefined;
}

/**
 * Tracked models the engine CANNOT read back by `id`, because they have none.
 *
 * 🔒 This exists to make a silent failure loud. `readRow` addresses a row as
 * `where: { id }`; `Setting` is keyed by `key` and `RoleCapability` by a
 * composite, so a generic read of either returns nothing and the history for
 * that import would simply not be written — with no error, on the one model
 * whose whole tracking rationale is that "a setting changed quietly is the
 * classic cause of an outage nobody can explain".
 *
 * So an importer for one of these is refused at BOOT rather than losing its
 * history at run time. `history-by-id.test.ts` derives this set from
 * `schema.prisma` and fails if it drifts, so it is a checked list rather than a
 * second source of truth.
 */
export const TRACKED_MODELS_WITHOUT_ID: ReadonlySet<string> = new Set([
  "RoleAssignment",
  "RoleCapability",
  "Setting",
  // Addressed by locale and key, so a deleted override's history continues (#20 D14).
  "MessageOverride",
]);

/** May the engine capture history for this model by reading it back by id? */
export function historyIsCapturableByEngine(model: string): boolean {
  return historyTypeForModel(model) !== undefined && !TRACKED_MODELS_WITHOUT_ID.has(model);
}

/** A Prisma delegate that can read one row by id. */
interface ReadableDelegate {
  findUnique: (args: {
    where: { id: string };
  }) => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;
}

/**
 * Read one row of `model` by id, inside the caller's transaction.
 *
 * The delegate is looked up by name because the engine is generic by design —
 * an importer contributes a definition, not a code path. The cast is contained
 * here and guarded by the caller only ever passing a model the history registry
 * recognises, which is a fixed list of eight.
 */
async function readRow(
  tx: Prisma.TransactionClient,
  model: string,
  id: string,
): Promise<Record<string, unknown> | null> {
  const key = model.charAt(0).toLowerCase() + model.slice(1);
  const delegate = (tx as unknown as Record<string, ReadableDelegate | undefined>)[key];
  if (!delegate?.findUnique) return null;
  return (await delegate.findUnique({ where: { id } })) ?? null;
}

/**
 * The row as it stands, for a model that carries a history — otherwise null.
 *
 * Called BEFORE the write. Returns null without a query when the model is not
 * tracked, which is the common case: eight models carry a history and an import
 * of anything else must not pay two reads a row for a record nobody will keep.
 */
export async function readHistoryBefore(
  tx: Prisma.TransactionClient,
  model: string,
  id: string | null,
): Promise<Record<string, unknown> | null> {
  if (!id || !historyIsCapturableByEngine(model)) return null;
  return readRow(tx, model, id);
}

/**
 * Record what one imported row changed, in the ENGINE rather than in the
 * definition (AC1).
 *
 * The alternative — each importer calling `captureChange` itself — works until
 * the one that forgets, and an import with no history is indistinguishable from
 * an import that changed nothing. The engine knows the model and the record id,
 * so it can read the row on both sides and let `diffFields` decide what is worth
 * storing. A definition cannot opt out and cannot get it wrong.
 *
 * Costs two reads per row, and ONLY for the eight tracked models: an untracked
 * import returns before the first query.
 */
export async function captureImportChange(
  tx: Prisma.TransactionClient,
  model: string,
  recordId: string,
  before: Record<string, unknown> | null,
): Promise<void> {
  const type = historyTypeForModel(model);
  // The stricter predicate, not merely "is it tracked": a model this engine
  // cannot read back by id is refused by `define.ts` at boot, and this is the
  // second half of that guard rather than a place to fail quietly.
  if (!type || !historyIsCapturableByEngine(model)) return;
  const after = await readRow(tx, model, recordId);
  if (!after) return;
  // `captureChange` is a no-op when nothing TRACKED changed, so a row whose
  // only difference is an untracked column produces no history — which is the
  // same rule AC4 applies to the ledger, arrived at independently.
  await captureChange(tx, type, { before, after });
}
