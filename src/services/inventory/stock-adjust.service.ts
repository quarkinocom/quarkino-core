import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError, ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { ERROR_CODES } from "../../i18n/error-codes.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import { projectToSisters } from "../../repositories/catalog/product-unit.repository.js";
import { settleCountedAvailability } from "../../repositories/cart/reservation.repository.js";
import { recordMovement } from "./ledger.js";
import { toUnitView, UNIT_VIEW, type UnitView } from "./unit-admin.service.js";

/**
 * An operator records stock for one unit (M79 T79.4): a delivery, a write-off,
 * a correction. Until this, the only way in was a CSV import.
 *
 * It writes through `recordMovement`, the ledger's one write point, and the
 * movement is its own audit: who, when, how many, filed under which reason.
 *
 * ## The kind comes from the reason
 *
 * A reason belongs to one kind of movement, so the body names the reason and
 * not the kind. Two kinds are not an operator's to write here: `sold_out` is
 * written by a sale and `returned_in` by a claim, each with the document that
 * caused it. A stock figure that needs correcting after either is an
 * `adjustment`.
 *
 * ## What it does to availability
 *
 * A unit is offered while its availability says `in_stock`. A variant is
 * created with no stock and says `sold`; the delivery that gives it a balance
 * is what puts it on sale, and a write-off that empties it takes it off. A
 * unit that is held (`reserved`) is left as it is: the hold ends by its own
 * path. The product then reads the best of its units.
 */

/** The kinds a sale or a claim writes, with their document. */
const NOT_AN_OPERATORS = new Set(["sold_out", "returned_in"]);

/**
 * The reasons a document writes: a count, a reconciliation, an opening balance, a
 * corrected cost. Under any other hand they would read as the system's own
 * (F-473). The kinds they sit under (`adjustment`, `stock_in`) stay the
 * operator's, with their own reasons.
 */
const WRITTEN_BY_DOCUMENTS = new Set([
  "stocktake",
  "opening_balance",
  "reconciliation",
  "cost_correction",
  "transfer",
]);

export interface StockAdjustBody {
  quantity: number;
  reasonKey: string;
  /** Where the stock is; the organisation's default location when left out. */
  stockLocationId?: string;
  note?: string | null;
}

/**
 * A place takes out no more than it holds. The figure of the unit alone does
 * not say so: once stock was transferred, a write-off with no place was filed at
 * the default one and took it below nought, while the pieces stood elsewhere.
 *
 * Refused rather than taken from wherever some is: the shelf the piece broke on
 * is something the operator knows and this does not. The movement has already
 * moved the unit's own row, which holds a second write-off off until this ends.
 */
async function assertLocationHolds(
  tx: Prisma.TransactionClient,
  productUnitId: string,
  stockLocationId: string,
): Promise<void> {
  const { _sum } = await tx.stockMovement.aggregate({
    where: { productUnitId, stockLocationId },
    _sum: { quantity: true },
  });
  const quantity = _sum.quantity ?? 0;
  if (quantity >= 0) return;
  throw new AppError(
    422,
    ERROR_CODES.VALIDATION_FAILED,
    "That place holds less than that.",
    {
      fields: { stockLocationId: "inventory.location_holds_less" },
      units: [{ productUnitId, quantity }],
    },
    "inventory.location_holds_less",
  );
}

export async function adjustUnitStock(
  unitId: string,
  body: StockAdjustBody,
  access: AdminAccess,
  actorId: string,
): Promise<{ unit: UnitView }> {
  const scope = whereForOrg(access.orgScope, access.organizationId);
  const unit = await prisma.productUnit.findFirst({
    where: { id: unitId, ...scope },
    select: { id: true, translationGroupId: true, organizationId: true },
  });
  if (!unit) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });

  const reason = await prisma.stockReason.findUnique({
    where: { key: body.reasonKey },
    select: { kind: true, isActive: true },
  });
  if (!reason || !reason.isActive) {
    throw new ValidationError({ reasonKey: "inventory.reason_not_declared" });
  }
  if (NOT_AN_OPERATORS.has(reason.kind)) {
    throw new ValidationError({ reasonKey: "inventory.reason_not_an_operators" });
  }
  if (WRITTEN_BY_DOCUMENTS.has(body.reasonKey)) {
    throw new ValidationError({ reasonKey: "inventory.reason_written_by_documents" });
  }

  const after = await prisma.$transaction(async (tx) => {
    if (body.stockLocationId !== undefined) {
      // Under a lock, so a place is not retired as stock lands in it, as a transfer reads it.
      const [place] = await tx.$queryRaw<{ retired: boolean }[]>`
        SELECT retired_at IS NOT NULL AS retired FROM stock_locations
        WHERE id = ${body.stockLocationId} AND organization_id = ${unit.organizationId} FOR SHARE`;
      if (!place) throw new NotFoundError({ messageKey: "inventory.location_not_found" });
      if (place.retired && body.quantity > 0) {
        throw new ConflictError({ messageKey: "inventory.location_retired" });
      }
    }
    const { stockLocationId } = await recordMovement(tx, {
      productUnitId: unit.id,
      quantity: body.quantity,
      kind: reason.kind,
      reasonKey: body.reasonKey,
      actorId,
      note: body.note ?? null,
      ...(body.stockLocationId !== undefined ? { stockLocationId: body.stockLocationId } : {}),
    });
    const now = await tx.productUnit.findFirstOrThrow({
      where: { id: unit.id, ...scope },
      select: { quantity: true, availability: true, retiredAt: true },
    });
    // More went out than was there. Thrown here, so the movement goes with it.
    if (now.quantity < 0) {
      // The unit is named, for a caller that adjusts several (F-475).
      throw new AppError(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        "That would take stock below nought.",
        {
          fields: { quantity: "inventory.stock_below_zero" },
          units: [{ productUnitId: unit.id, quantity: now.quantity }],
        },
        "inventory.stock_below_zero",
      );
    }
    if (body.quantity < 0) await assertLocationHolds(tx, unit.id, stockLocationId);
    await settleAvailability(tx, { ...now, ...unit });
    return tx.productUnit.findFirstOrThrow({
      where: { id: unit.id, ...scope },
      select: UNIT_VIEW,
    });
  });
  return { unit: toUnitView(after) };
}

/**
 * What a new balance does to whether a unit is offered, and to its product.
 * For whatever writes a movement that is not a sale: a recorded delivery, and a
 * stocktake that closes.
 */
export async function settleAvailability(
  tx: Prisma.TransactionClient,
  unit: {
    id: string;
    translationGroupId: string;
    quantity: number;
    availability: string;
    retiredAt: Date | null;
  },
): Promise<void> {
  if (unit.retiredAt !== null) return;
  // A unit that counts a quantity has holds that count too (#8: F-092): its
  // availability follows from both, by the rule its holds and sales use.
  const counted = await tx.productUnit.findUnique({
    where: { id: unit.id },
    select: { tracksQuantity: true },
  });
  if (counted?.tracksQuantity) {
    await settleCountedAvailability(tx, unit.id);
    return;
  }
  const next =
    unit.quantity > 0 && unit.availability === "sold"
      ? "in_stock"
      : unit.quantity === 0 && unit.availability === "in_stock"
        ? "sold"
        : null;
  if (next !== null) {
    await tx.productUnit.update({ where: { id: unit.id }, data: { availability: next } });
  }
  await projectToSisters(tx, unit.translationGroupId);
}
