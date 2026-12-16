import type { Prisma } from "../../generated/prisma/client.js";
import { ImportRowRefusal } from "./row-refusal.js";
import type { ImportCellError } from "./types.js";

/**
 * Running one import row so that its failure does not take the others with it.
 *
 * ## Why a `try` is not enough, and how that was established
 *
 * `previewImport` runs every row through the definition's real `apply` inside a
 * single transaction it always rolls back. Wrapping each row in `try/catch` is
 * the obvious repair and it is **wrong**: PostgreSQL aborts a transaction on
 * any server-side error, so every row after the offender fails too — the
 * preview would report one genuine failure followed by N spurious ones, which
 * is worse than the crash it replaced because it looks like an answer.
 *
 * Measured against this database rather than assumed (#1090):
 *
 * | row work                          | plain `try` | with a savepoint |
 * | --------------------------------- | ----------- | ---------------- |
 * | duplicate key through `tx.model`  | transaction dead | later rows fine |
 * | `SELECT` in the next row          | `25P02`     | succeeds         |
 *
 * `ROLLBACK TO SAVEPOINT` restores the transaction to the point before the row,
 * and a Prisma **model** call — not merely raw SQL — works again afterwards.
 * The outer rollback still discards everything, so the preview's "writes
 * nothing" guarantee is untouched.
 *
 * ## Why the two failures are told apart by asking the database
 *
 * The inviting classifier is the error's own class or code, and it cannot work:
 * a duplicate key (`P2002`) and a `findFirstOrThrow` that matched nothing
 * (`P2025`) are both `PrismaClientKnownRequestError`, and only the first aborts
 * the transaction. The list of codes that abort is Prisma's to change.
 *
 * So the distinction is **measured**: after a row throws, a trivial query says
 * which happened. Every server-side error aborts the transaction and every
 * client-side one leaves it usable, so "the query fails" is not a proxy for
 * "the database refused the write" — it is the same fact. It costs one round
 * trip per failed row and none per successful one.
 */

/** Which side refused the row. */
export type RowFailureKind = "schema" | "service";

/**
 * A fixed name, deliberately. A name per row would be dynamic SQL for no gain:
 * the helper always releases before it returns, so at most one savepoint by
 * this name exists at a time and nothing accumulates over a long file.
 */
const SAVEPOINT = "import_row";

export type RowAttempt<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      kind: RowFailureKind;
      /** The definition's own reasons, when it refused the row on purpose (#758). */
      refusal?: readonly ImportCellError[];
    };

/**
 * Run one row's work so a failure isolates to that row.
 *
 * ⚠️ Everything `run` throws is swallowed and reported as a row failure, so the
 * wrapped region must contain only the row's own work. Both import phases throw
 * a private error to force their transaction's rollback; wrapping one of those
 * throws would swallow it and **commit** the transaction it exists to undo.
 *
 * A caller that is already giving each row its own transaction still wants
 * this, so that both import phases classify a failure the same way and the
 * panel is never shown two vocabularies for one row.
 */
export async function runRowInSavepoint<T>(
  tx: Prisma.TransactionClient,
  run: () => Promise<T>,
): Promise<RowAttempt<T>> {
  await tx.$executeRawUnsafe(`SAVEPOINT ${SAVEPOINT}`);
  try {
    const value = await run();
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
    return { ok: true, value };
  } catch (error) {
    // Before the rollback, because the rollback is what clears the evidence.
    const kind = await classifyRowFailure(tx);
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
    return error instanceof ImportRowRefusal
      ? { ok: false, kind, refusal: error.errors }
      : { ok: false, kind };
  }
}

/**
 * Ask the transaction whether it is still usable. See the module note.
 *
 * Exported because the best-effort apply needs the answer without needing the
 * savepoint: it gives every row its own transaction already, so it has nothing
 * to restore — but the transaction must still be LIVE to be asked, which is why
 * it probes inside its callback rather than in the `catch` outside.
 */
export async function classifyRowFailure(tx: Prisma.TransactionClient): Promise<RowFailureKind> {
  try {
    await tx.$queryRawUnsafe(`SELECT 1`);
    return "service";
  } catch {
    return "schema";
  }
}

/**
 * The one failure shape both phases report, so a row previewed as a failure and
 * the same row applied later say the same thing.
 *
 * The operator's own row is quoted back elsewhere; the error is **not**, because
 * a database error can carry column values from records this operator never
 * asked about. Only the row number travels — which is also why the two kinds
 * are separate keys rather than one key with a detail string.
 */
export function rowFailureErrors(rowNumber: number, kind: RowFailureKind): ImportCellError[] {
  return [
    {
      column: "",
      key:
        kind === "schema"
          ? "transfer.import.row.write_failed"
          : "transfer.import.row.service_failed",
      value: String(rowNumber),
    },
  ];
}
