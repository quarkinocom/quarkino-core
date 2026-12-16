import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { computeCogs, type CogsResult, type CostedMovement } from "./cogs.js";
import { resolveCostingMethod } from "./costing-policy.js";
import { recordMovement } from "./ledger.js";
import { resolveCostTriple } from "./cost-entry.js";

/**
 * Cost of goods SOLD, read from the ledger (M67 T67.2 AC 7, and T67.3's input).
 *
 * ## Why the read is wider than the window
 *
 * A March figure depends on every receipt since the shop opened: under FIFO the
 * layer March consumes may have arrived in January, and under weighted average
 * the average standing when March began is the whole of January and February.
 * So this reads the movements **up to the window's end** and asks `computeCogs`
 * to count only the issues inside it.
 *
 * Slicing to the window first is the plausible wrong version — smaller, faster,
 * confidently wrong, and it announces itself only as a sudden pile of
 * `unexplainedUnits` in a number nobody reads.
 *
 * ## The method comes from ONE place
 *
 * `resolveCostingMethod`, at the window's end. A caller does not get to pass a
 * method: T67.1 AC 1's "one place in code reads it" is what stops the report
 * disagreeing with the valuation, and a parameter here would be a second place
 * wearing a default.
 */

export interface CogsQuery {
  from: Date;
  to: Date;
  organizationId?: string | null;
  productUnitId?: string;
}

export interface CogsReading extends CogsResult {
  /** The method the figure was computed under. Belongs in any report's `meta`. */
  method: string;
}

/**
 * Every movement that can affect the window's cost, oldest first.
 *
 * Scoped through `ProductUnit`, which is where a movement's organisation lives
 * — the ledger has no column of its own, deliberately (D38.3), because one
 * could disagree with its parent.
 */
async function movementsUpTo(query: CogsQuery): Promise<CostedMovement[]> {
  const where: Prisma.StockMovementWhereInput = {
    occurredAt: { lt: query.to },
    ...(query.productUnitId ? { productUnitId: query.productUnitId } : {}),
    ...(query.organizationId ? { productUnit: { organizationId: query.organizationId } } : {}),
  };
  const rows = await prisma.stockMovement.findMany({
    where,
    orderBy: { occurredAt: "asc" },
    select: { quantity: true, unitCostBaseMinor: true, occurredAt: true },
  });
  return rows;
}

export async function costOfGoodsSold(query: CogsQuery): Promise<CogsReading> {
  if (query.to <= query.from) {
    throw new ValidationError({ window: "inventory.costing_window_unordered" });
  }
  const method = await resolveCostingMethod(query.to, query.organizationId);
  const movements = await movementsUpTo(query);
  return {
    ...computeCogs(movements, method, { from: query.from, to: query.to }),
    method,
  };
}

/**
 * Correcting a cost, without editing one (T67.2 AC 5).
 *
 * The ledger is append-only and there is no `updateMovement` anywhere — a
 * correction is a compensating entry, which is the same rule that already
 * governs quantities. A cost that changed silently would change every margin
 * figure already reported and leave nothing to show that it had.
 *
 * So this writes **two** movements: one reversing the original receipt at the
 * original cost, and one re-receiving the same quantity at the corrected one.
 * Net quantity is unchanged, the old layer is consumed and a new one replaces
 * it, and the pair cites the corrected movement so the three are recognisable
 * as one event.
 *
 * 🔴 Only a receipt can be corrected. An issue's cost is derived, never stored,
 * so there is nothing on it to correct — and a caller reaching for that has a
 * costing-method question rather than a data-entry one.
 */
export async function correctReceiptCost(input: {
  movementId: string;
  /**
   * The organisation the correction is made within. Required rather than
   * inferred: the movement is reached THROUGH its product unit, which is where
   * a movement's organisation lives (D38.3 — the ledger has no column of its
   * own, deliberately, because one could disagree with its parent). Without
   * this, an operator in one tenant could restate a cost in another.
   */
  organizationId: string;
  amountMinor: number;
  currencyCode?: string | null;
  rateOverride?: string | null;
  actorId?: string | null;
  reasonKey?: string;
  note?: string | null;
}): Promise<{ reversalId: string; replacementId: string }> {
  return prisma.$transaction(async (tx) => {
    const original = await tx.stockMovement.findFirst({
      where: {
        id: input.movementId,
        productUnit: { organizationId: input.organizationId },
      },
      select: {
        id: true,
        productUnitId: true,
        inventoryItemId: true,
        stockLocationId: true,
        quantity: true,
        occurredAt: true,
        unitCostMinor: true,
        costCurrencyCode: true,
        unitCostBaseMinor: true,
        costRateId: true,
        costRateApplied: true,
      },
    });
    if (!original) throw new NotFoundError({ messageKey: "inventory.movement_not_found" });
    if (original.quantity <= 0) {
      throw new ConflictError({ messageKey: "inventory.cost_correction_needs_receipt" });
    }

    const reasonKey = input.reasonKey ?? "cost_correction";
    const corrected = await resolveCostTriple({
      amountMinor: input.amountMinor,
      currencyCode: input.currencyCode ?? null,
      rateOverride: input.rateOverride ?? null,
      at: original.occurredAt,
    });

    // The reversal carries no cost of its own: it is an outbound movement, and
    // `recordMovement` refuses a declared cost on one for the reason that
    // matters here — what leaves is valued by the method, from the layer it
    // consumes, which is exactly the layer being corrected.
    const reversal = await recordMovement(tx, {
      productUnitId: original.productUnitId,
      inventoryItemId: original.inventoryItemId,
      stockLocationId: original.stockLocationId,
      quantity: -original.quantity,
      kind: "adjustment",
      reasonKey,
      actorId: input.actorId ?? null,
      documentType: "cost_correction",
      documentId: original.id,
      note: input.note ?? `Reversing the cost recorded on ${original.id}.`,
    });

    const replacement = await recordMovement(tx, {
      productUnitId: original.productUnitId,
      inventoryItemId: original.inventoryItemId,
      stockLocationId: original.stockLocationId,
      quantity: original.quantity,
      kind: "adjustment",
      reasonKey,
      actorId: input.actorId ?? null,
      documentType: "cost_correction",
      documentId: original.id,
      cost: {
        amountMinor: corrected.unitCostMinor,
        currencyCode: corrected.costCurrencyCode,
        rateOverride: corrected.costRateApplied,
      },
      note: input.note ?? `Re-recording ${original.id} at the corrected cost.`,
    });

    return { reversalId: reversal.id, replacementId: replacement.id };
  });
}
