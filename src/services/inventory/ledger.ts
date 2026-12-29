import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { movementKind, signAllows, type MovementKind } from "./movement-kinds.js";
import { resolveCostTriple } from "./cost-entry.js";
import { reportsChangedForUnit } from "../reports/invalidation.js";

/**
 * The one place stock moves (M38 T38.3b).
 *
 * ## The rule
 *
 * **No path may change stock without writing a movement.** That is what turns
 * the figure on a unit from a number somebody edited into a total that
 * reconciles, and it only holds if there is exactly one way to write one.
 *
 * A rule enforced by review lasts until the first busy week, so it is enforced
 * by a test instead: `test/unit/inventory-single-write-point.test.ts` reads the
 * source and fails, naming the file, when anything outside this module writes
 * `stock_movements` or moves a unit's `quantity`.
 *
 * ## One transaction, always
 *
 * `recordMovement` takes a transaction client and does NOT open one of its own.
 * That is deliberate and is the difference between a ledger and a rumour: a
 * movement written outside the transaction that moved the state produces a
 * ledger which disagrees with reality precisely when something failed halfway.
 * The caller already has a transaction — it is changing stock — so it passes it.
 *
 * ## Append-only
 *
 * There is no `updateMovement` and no `deleteMovement`, here or anywhere. A
 * correction is a compensating entry. The database refuses the other two as
 * well, for everything that goes around this module.
 */

/** What a caller must say to move stock. */
export interface RecordMovementInput {
  /**
   * The movement's id, when the caller already has one (#758).
   *
   * Only the stock-movement IMPORT passes it: a movement exported from one
   * ledger and imported into another keeps its id, so importing the same file
   * twice finds the first run's rows and skips them instead of recording every
   * movement again. Everything else lets the database mint one.
   */
  id?: string;
  productUnitId: string;
  /**
   * Which physical piece moved (M38 T38.2a). Null for a counted unit, where
   * "which one" has no answer and inventing one would be worse than saying so.
   */
  inventoryItemId?: string | null;
  /** Signed, in the unit of measure's smallest declared increment (D38.1). */
  quantity: number;
  /** One of the six declared kinds. */
  kind: string;
  /** The reason's stable key, resolved to a row here. */
  reasonKey: string;
  /** Where the stock was; when omitted, what {@link locationFor} finds. */
  stockLocationId?: string;
  /** Who did it. Null for a movement the system wrote, e.g. an expiry sweep. */
  actorId?: string | null;
  documentType?: string | null;
  documentId?: string | null;
  /**
   * What a unit cost, as incurred (M67 T67.2, #247).
   *
   * 🔴 **Only on a movement that brings stock IN.** A sale does not get to
   * declare what the goods cost — an outbound movement's cost is derived by the
   * declared costing method from the layers it consumes, and a caller that
   * could supply one could report any margin it liked (T67.2 AC 4). Passing
   * this on a negative-quantity movement is refused, not ignored.
   *
   * The currency is optional and absent means the base currency, which is the
   * single-currency shop's entire experience of this feature (D67.2, AC 3a).
   */
  cost?: {
    amountMinor: number;
    currencyCode?: string | null;
    /** An operator's own rate for this cost alone; never written back (AC 3b). */
    rateOverride?: string | null;
  } | null;
  note?: string | null;
  occurredAt?: Date;
}

export interface RecordedMovement {
  id: string;
  productUnitId: string;
  quantity: number;
  kind: string;
  reasonId: string;
  stockLocationId: string;
}

/**
 * Writes one movement and moves the unit's cached balance by the same amount,
 * in the caller's transaction.
 *
 * Refuses, with a keyed error, every way of being wrong that would leave a row
 * nobody can interpret later: an unknown kind, a quantity whose sign
 * contradicts it, a reason that does not exist, and a reason filed under a
 * different kind. That last one is what keeps "how much did we write off this
 * quarter" answerable — a `damaged` movement recorded as a `stock_in` is not a
 * typo, it is a report that is quietly wrong for ever.
 */
export async function recordMovement(
  tx: Prisma.TransactionClient,
  input: RecordMovementInput,
): Promise<RecordedMovement> {
  const kind = movementKind(input.kind);
  if (!kind) throw new ValidationError({ kind: "inventory.movement_kind_unknown" });
  if (!Number.isSafeInteger(input.quantity)) {
    // Not `inventory.quantity_not_integer`, which names the unit it was
    // measured in — this check has no unit loaded, and the key it used to
    // carry rendered "{unit}" verbatim in `details.fields`.
    throw new ValidationError({ quantity: "inventory.quantity_not_whole" });
  }
  if (!signAllows(kind, input.quantity)) {
    throw new ValidationError({ quantity: "inventory.movement_sign_mismatch" });
  }

  const reason = await tx.stockReason.findUnique({
    where: { key: input.reasonKey },
    select: { id: true, kind: true },
  });
  // Refused at the WRITE rather than stored and filtered later (AC6): a
  // movement whose reason nobody declared is a row that will be quietly
  // excluded from every report, which is worse than a failed write.
  if (!reason) throw new ValidationError({ reasonKey: "inventory.reason_not_declared" });
  if (reason.kind !== kind.key) {
    throw new ValidationError({ reasonKey: "inventory.reason_kind_mismatch" });
  }

  const stockLocationId = input.stockLocationId ?? (await locationFor(tx, input, kind.key));

  /**
   * 🔴 A cost may only be DECLARED on the way in (T67.2 AC 4).
   *
   * What an outbound movement cost is an answer, not an input: it is derived by
   * the costing method in force from the layers the issue consumes. A caller
   * that could state it could state any margin it liked, and the figure would
   * be indistinguishable from a computed one afterwards — which is the version
   * of this mistake nobody can find later.
   */
  if (input.cost && input.quantity < 0) {
    throw new ValidationError({ cost: "inventory.cost_not_on_outbound" });
  }
  const cost = input.cost
    ? await resolveCostTriple({
        amountMinor: input.cost.amountMinor,
        currencyCode: input.cost.currencyCode ?? null,
        rateOverride: input.cost.rateOverride ?? null,
        at: input.occurredAt ?? new Date(),
      })
    : null;

  /**
   * One physical piece may not hold two costs (T67.2 AC 3).
   *
   * A serial-tracked item carries its own acquisition cost, and the movement
   * that received it carries one too. Letting them disagree creates a
   * reconciliation nobody wins: the valuation reads one, the margin report
   * reads the other, and both are defensible. So a disagreement is refused at
   * the write — the only moment anybody could still be told about it.
   */
  if (cost && input.inventoryItemId) {
    const item = await tx.inventoryItem.findUnique({
      where: { id: input.inventoryItemId },
      select: { acquisitionCostMinor: true, acquisitionCurrencyCode: true },
    });
    if (
      item?.acquisitionCostMinor != null &&
      (item.acquisitionCostMinor !== cost.unitCostMinor ||
        (item.acquisitionCurrencyCode ?? cost.costCurrencyCode) !== cost.costCurrencyCode)
    ) {
      throw new ConflictError({ messageKey: "inventory.item_cost_disagrees" });
    }
  }

  const movement = await tx.stockMovement.create({
    data: {
      ...(input.id ? { id: input.id } : {}),
      productUnitId: input.productUnitId,
      inventoryItemId: input.inventoryItemId ?? null,
      stockLocationId,
      quantity: input.quantity,
      kind: kind.key,
      reasonId: reason.id,
      actorId: input.actorId ?? null,
      documentType: input.documentType ?? null,
      documentId: input.documentId ?? null,
      ...(cost
        ? {
            unitCostMinor: cost.unitCostMinor,
            costCurrencyCode: cost.costCurrencyCode,
            unitCostBaseMinor: cost.unitCostBaseMinor,
            costRateId: cost.costRateId,
            costRateApplied: cost.costRateApplied,
          }
        : {}),
      note: input.note ?? null,
      ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
    },
    select: {
      id: true,
      productUnitId: true,
      quantity: true,
      kind: true,
      reasonId: true,
      stockLocationId: true,
    },
  });

  // The cached figure moves by the same amount, in the same transaction, so it
  // is a running total of the ledger rather than a second opinion about it.
  await tx.productUnit.update({
    where: { id: input.productUnitId },
    data: { quantity: { increment: input.quantity } },
  });

  // Every stock change — a sale, a return, a write-off, a stocktake correction
  // — can change what a CLOSED period's stock report says, so the cached
  // answers for this organisation's inventory are retired (M43 T43.1c AC4).
  await reportsChangedForUnit(tx, input.productUnitId);

  return movement;
}

/** The kinds a customer's buying and sending back write, which name no place themselves. */
const SOLD: MovementKind = "sold_out";
const RETURNED: MovementKind = "returned_in";

/**
 * Where a movement that names no place happened (#356).
 *
 * - **A sale** takes from a place that holds the pieces: the `default` when it
 *   holds enough, else the one that holds most, where the piece itself was last
 *   put counting first when it is one we can name. Taking every sale from the
 *   default sent it below nought once the stock had been moved out of it. When
 *   no place holds enough it is the default, as before: the unit's own total is
 *   what refuses a sale, and it did not.
 * - **What comes back** goes where a sale took it from and nothing has come back
 *   yet, the latest first; to the default when that place is no longer used.
 * - **Everything else** is the default. Where a piece broke, or was counted, is
 *   something the operator knows and this does not (`stock-adjust.service.ts`).
 *
 * The unit's row is locked before the sums are read, so two sales at once do not both read the last
 * piece of one place. `recordMovement` writes that row anyway.
 *
 * The organisation is read off the UNIT, which carries it itself since D38.5 — a
 * translation group is not a table, so there is no parent row to inherit from
 * and the column is the honest shape. The MOVEMENT still has no organisation of
 * its own: it belongs to the organisation its unit does, by construction, and a
 * second column that could disagree with its parent is exactly the failure mode
 * `scoped-tables.ts` exists to prevent (D38.3).
 */
async function locationFor(
  tx: Prisma.TransactionClient,
  input: Pick<RecordMovementInput, "productUnitId" | "inventoryItemId" | "quantity">,
  kind: string,
): Promise<string> {
  const { productUnitId } = input;
  const unit = await tx.productUnit.findUnique({
    where: { id: productUnitId },
    select: { organizationId: true },
  });
  if (!unit) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });

  const open = await tx.stockLocation.findMany({
    where: { organizationId: unit.organizationId, OR: [{ isDefault: true }, { retiredAt: null }] },
    select: { id: true, isDefault: true },
  });
  const fallback = open.find((location) => location.isDefault);
  if (!fallback) {
    // The migration seeds one per organisation and the seed covers any created
    // since. Reaching here means an instance somebody has pruned by hand, and a
    // loud refusal beats a movement filed nowhere in particular.
    throw new ConflictError({ messageKey: "inventory.no_default_location" });
  }
  // One place, which is most shops: nothing to choose, and no sum to pay for.
  if (open.length === 1 || (kind !== SOLD && kind !== RETURNED)) return fallback.id;

  await tx.$executeRaw`
    SELECT 1 FROM product_units WHERE id = ${productUnitId} FOR NO KEY UPDATE`;
  const itemId = input.inventoryItemId ?? null;
  const ids = open.map((location) => location.id);
  const [chosen] =
    kind === SOLD
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT stock_location_id AS id FROM stock_movements
          WHERE product_unit_id = ${productUnitId} AND stock_location_id = ANY(${ids})
          GROUP BY stock_location_id
          HAVING sum(quantity) >= ${-input.quantity}
          ORDER BY COALESCE(sum(quantity) FILTER (WHERE inventory_item_id = ${itemId}), 0) > 0 DESC,
                   stock_location_id = ${fallback.id} DESC,
                   sum(quantity) DESC,
                   stock_location_id
          LIMIT 1`
      : await tx.$queryRaw<{ id: string }[]>`
          SELECT stock_location_id AS id FROM stock_movements
          WHERE product_unit_id = ${productUnitId} AND stock_location_id = ANY(${ids})
            AND kind = ANY(${[SOLD, RETURNED]})
            AND (${itemId}::text IS NULL OR inventory_item_id = ${itemId})
          GROUP BY stock_location_id
          HAVING sum(quantity) < 0
          ORDER BY max(occurred_at) FILTER (WHERE kind = ${SOLD}) DESC, stock_location_id
          LIMIT 1`;
  return chosen?.id ?? fallback.id;
}

/**
 * Re-derives a unit's cached figure from its own movements, and returns it.
 *
 * Lives here rather than in `reconcile.ts` for one reason: `ProductUnit.quantity`
 * has exactly one writer, and the meta-test that enforces that is only worth
 * having if it stays absolute. A reconciler that wrote the column itself would
 * need an exemption, and an exemption is how a rule starts having exceptions.
 *
 * Note the direction. The column is set to what the MOVEMENTS say — never the
 * other way round. The ledger is the explanation and the figure is the summary;
 * a summary that disagrees with its source is the summary that is wrong.
 */
export async function resyncCachedBalance(
  tx: Prisma.TransactionClient,
  productUnitId: string,
): Promise<number> {
  const total = await tx.stockMovement.aggregate({
    where: { productUnitId },
    _sum: { quantity: true },
  });
  const balance = total._sum.quantity ?? 0;
  await tx.productUnit.update({ where: { id: productUnitId }, data: { quantity: balance } });
  return balance;
}

/** Every movement for a unit, newest first — the answer to "why does it say two". */
export function listMovementsForUnit(
  productUnitId: string,
  limit = 100,
): Promise<
  {
    id: string;
    quantity: number;
    kind: string;
    occurredAt: Date;
    note: string | null;
    reason: { key: string; name: string };
  }[]
> {
  return prisma.stockMovement.findMany({
    where: { productUnitId },
    orderBy: { occurredAt: "desc" },
    take: limit,
    select: {
      id: true,
      quantity: true,
      kind: true,
      occurredAt: true,
      note: true,
      reason: { select: { key: true, name: true } },
    },
  });
}

/**
 * The balance the LEDGER says, as distinct from the figure cached on the unit.
 *
 * Two functions rather than one, on purpose: the whole point of T38.3c is to
 * compare them, and a helper that returned "the balance" would have to pick one
 * and would make the comparison impossible to write.
 */
export async function ledgerBalanceOf(productUnitId: string): Promise<number> {
  const { _sum } = await prisma.stockMovement.aggregate({
    where: { productUnitId },
    _sum: { quantity: true },
  });
  return _sum.quantity ?? 0;
}
