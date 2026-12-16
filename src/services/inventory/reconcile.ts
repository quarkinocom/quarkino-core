import { prisma } from "../../database/prisma.js";
import { recordMovement, resyncCachedBalance } from "./ledger.js";

/**
 * Does the figure agree with the ledger? (M38 T38.3c)
 *
 * "Why is this showing two when we counted one" must be answerable, and the
 * answer is either "here are the movements that add up to two" or "it does not
 * add up, and here is by how much".
 *
 * ## Read-only by default, and correction is a separate decision
 *
 * This is the whole design and it is the opposite of what a reconciler usually
 * does. A self-healing reconciler destroys the evidence of the bug that caused
 * the drift: the figure quietly becomes right, nobody learns that a write path
 * is broken, and it happens again next week on a different unit. So
 * {@link reconcileStock} reports by default and corrects only when asked.
 *
 * ## A correction is a movement, not an UPDATE
 *
 * When correction IS asked for, the cached figure is not overwritten. A
 * compensating `adjustment` movement is written for the difference, attributed
 * to whoever asked, with the `reconciliation` reason — so the ledger explains
 * its own repair, and the balance arrives at the truth by addition like every
 * other figure here.
 *
 * ## Batched
 *
 * The comparison is one aggregate per page rather than a full ledger scan into
 * memory: a catalogue of any size reconciles in bounded space, and the page size
 * is the only knob.
 */

export interface StockDrift {
  productUnitId: string;
  code: string | null;
  translationGroupId: string;
  /** What the unit's cached column says. */
  cached: number;
  /** What the movements actually add up to. */
  ledger: number;
  /** `cached - ledger`. Positive means the shelf figure is overstated. */
  drift: number;
}

const DEFAULT_PAGE = 500;

/** One row of the comparison, as Postgres returns it. */
interface DriftRow {
  product_unit_id: string;
  code: string | null;
  translation_group_id: string;
  cached: number;
  ledger: number;
}

/**
 * Every unit whose cached figure disagrees with its movements.
 *
 * Done in SQL, as a LEFT JOIN aggregate, because the comparison is the whole
 * point and pulling both sides into JavaScript to subtract them would make a
 * large catalogue a memory problem rather than a correctness one.
 */
export async function findStockDrift(pageSize = DEFAULT_PAGE): Promise<StockDrift[]> {
  const drifted: StockDrift[] = [];
  let cursor: string | null = null;

  for (;;) {
    const page: DriftRow[] = await prisma.$queryRawUnsafe<DriftRow[]>(
      `SELECT pu."id"                       AS product_unit_id,
              pu."code"                     AS code,
              pu."translation_group_id"     AS translation_group_id,
              pu."quantity"                 AS cached,
              COALESCE(SUM(sm."quantity"), 0)::int AS ledger
         FROM "product_units" pu
         LEFT JOIN "stock_movements" sm ON sm."product_unit_id" = pu."id"
        WHERE ($1::text IS NULL OR pu."id" > $1::text)
        GROUP BY pu."id", pu."code", pu."translation_group_id", pu."quantity"
        ORDER BY pu."id"
        LIMIT ${pageSize}`,
      cursor,
    );
    if (page.length === 0) break;

    for (const row of page) {
      const drift = row.cached - row.ledger;
      if (drift !== 0) {
        drifted.push({
          productUnitId: row.product_unit_id,
          code: row.code,
          translationGroupId: row.translation_group_id,
          cached: row.cached,
          ledger: row.ledger,
          drift,
        });
      }
    }
    cursor = page[page.length - 1]!.product_unit_id;
    if (page.length < pageSize) break;
  }
  return drifted;
}

export interface ReconcileOptions {
  /**
   * Write compensating movements for the drift found. **Off by default** — see
   * the note at the top of this file.
   */
  correct?: boolean;
  /** Who asked. Recorded on every compensating movement (AC4). */
  actorId?: string | null;
  pageSize?: number;
}

export interface ReconcileResult {
  /** How many units were compared. */
  checked: number;
  drifted: StockDrift[];
  /** How many compensating movements were written. Zero unless `correct`. */
  corrected: number;
}

export async function reconcileStock(options: ReconcileOptions = {}): Promise<ReconcileResult> {
  const drifted = await findStockDrift(options.pageSize ?? DEFAULT_PAGE);
  const checked = await prisma.productUnit.count();
  if (!options.correct) return { checked, drifted, corrected: 0 };

  let corrected = 0;
  for (const row of drifted) {
    // A compensating movement, never an edit of the column. The ledger arrives
    // at the cached figure rather than the column being overwritten to match
    // the ledger — which is the direction that keeps the movements the
    // explanation of the number, instead of the number explaining itself.
    await prisma.$transaction(async (tx) => {
      await recordMovement(tx, {
        productUnitId: row.productUnitId,
        quantity: row.drift,
        kind: "adjustment",
        reasonKey: "reconciliation",
        actorId: options.actorId ?? null,
        note:
          `Reconciliation: the cached figure said ${row.cached} and the movements added up to ` +
          `${row.ledger}. This entry accounts for the difference; it does not explain it.`,
      });
      // `recordMovement` has already moved the cached figure by the same amount,
      // which would leave it doubly adjusted. Re-deriving it from the movements
      // settles it at what the ledger now says — and it is the ledger module
      // that writes the column, so `quantity` keeps exactly one writer.
      await resyncCachedBalance(tx, row.productUnitId);
    });
    corrected += 1;
  }
  return { checked, drifted, corrected };
}
