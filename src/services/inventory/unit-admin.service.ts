import { prisma } from "../../database/prisma.js";
import { NotFoundError, ValidationError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import {
  ensureImplicitUnit,
  projectToSisters,
} from "../../repositories/catalog/product-unit.repository.js";
import { PRODUCT_TYPE_KEY } from "../catalog/product-type-key.js";

/**
 * A product's units as an operator sees them, and the two stock thresholds
 * they set (#1280, M38 T38.4a).
 *
 * The thresholds were read by the low-stock alert (`ops-alerts.service.ts`)
 * and by the stop-sell rule (`reservation.repository.ts`) from the day they
 * were added, and written by nothing, so neither ever armed. This is their
 * writer, and the read an operator needs to find the unit to set them on:
 * no response carried a unit's id.
 *
 * ## The rule between them
 *
 * Warning and stopping are different decisions, which is why there are two
 * (the schema's own note): a shop may want telling at 5 and selling to go on
 * to 0. What cannot be meant is stopping ABOVE the warning, where the sale
 * stops before anybody was told stock was low. So a stop-sell threshold is
 * never above the low-stock one when both are set, checked against the values
 * the unit will have after the write, not only the ones in the body.
 */

export interface UnitView {
  id: string;
  /** Whose stock it is (#222): a transfer moves it between this organisation's locations. */
  organizationId: string;
  code: string | null;
  isImplicit: boolean;
  position: number;
  availability: string;
  quantity: number;
  tracksQuantity: boolean;
  lowStockThreshold: number | null;
  stopSellThreshold: number | null;
  /** The most one order may take of it; null is no cap. */
  maxPerOrder: number | null;
  /** When it was retired (M79 D79.5); null while it can be sold. */
  retiredAt: string | null;
  /** The combination a variant is; empty on a product's own unit. */
  optionValues: Record<string, unknown>;
  /** The days it is sold between, `YYYY-MM-DD`; null leaves that side open. */
  saleFrom: string | null;
  saleTo: string | null;
  heightMm: number | null;
  widthMm: number | null;
  lengthMm: number | null;
  weightGrams: number | null;
}

const VIEW = {
  id: true,
  organizationId: true,
  code: true,
  isImplicit: true,
  position: true,
  availability: true,
  quantity: true,
  tracksQuantity: true,
  lowStockThreshold: true,
  stopSellThreshold: true,
  maxPerOrder: true,
  retiredAt: true,
  optionValues: true,
  saleFrom: true,
  saleTo: true,
  heightMm: true,
  widthMm: true,
  lengthMm: true,
  weightGrams: true,
} as const;

/** The columns a unit's view is read from; `variant-admin.service.ts` reads the same. */
export const UNIT_VIEW = VIEW;

export type UnitRow = Omit<UnitView, "retiredAt" | "optionValues" | "saleFrom" | "saleTo"> & {
  retiredAt: Date | null;
  optionValues: unknown;
  saleFrom: Date | null;
  saleTo: Date | null;
};

const day = (date: Date | null): string | null => date?.toISOString().slice(0, 10) ?? null;

export const toUnitView = ({
  retiredAt,
  optionValues,
  saleFrom,
  saleTo,
  ...unit
}: UnitRow): UnitView => ({
  ...unit,
  retiredAt: retiredAt?.toISOString() ?? null,
  optionValues: (optionValues ?? {}) as Record<string, unknown>,
  saleFrom: day(saleFrom),
  saleTo: day(saleTo),
});
const toView = toUnitView;

/**
 * Every unit of the product an entry is, in display order, the retired ones
 * among them and marked: an operator reads what was sold under a code that is
 * no longer offered.
 *
 * The product's own unit is materialised here if the product has no unit at
 * all. A product sold by variant has none of its own (M79 D79.2: the first
 * variant IS that unit, promoted), and is not given another. Every
 * product has one (M38 T38.1b: the migration minted it for every product that
 * existed, and the cart mints it for each one since, on its first add), so a
 * product nobody had carted listed nothing, and an operator had no unit to set
 * a threshold on before the first sale (#1280). Minting is idempotent and
 * writes what the first cart would a moment later, so this completes the
 * model's invariant rather than changing anything the caller asked about.
 *
 * Only for a product, and only in the caller's organisation, both checked
 * before anything is written.
 */
export async function listUnitsForAdmin(
  entryId: string,
  access: AdminAccess,
): Promise<{ units: UnitView[] }> {
  const entry = await prisma.entry.findFirst({
    where: {
      id: entryId,
      deletedAt: null,
      contentType: { key: PRODUCT_TYPE_KEY },
      ...whereForOrg(access.orgScope, access.organizationId),
    },
    select: { id: true, translationGroupId: true },
  });
  if (!entry) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });
  const where = {
    translationGroupId: entry.translationGroupId,
    ...whereForOrg(access.orgScope, access.organizationId),
  };
  if ((await prisma.productUnit.count({ where })) === 0) await ensureImplicitUnit(entry.id);
  const units = await prisma.productUnit.findMany({
    where,
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: VIEW,
  });
  return { units: units.map(toView) };
}

export interface ThresholdsBody {
  lowStockThreshold?: number | null;
  stopSellThreshold?: number | null;
  maxPerOrder?: number | null;
}

/** Sets either threshold, or clears it with `null`. */
export async function setUnitThresholds(
  unitId: string,
  body: ThresholdsBody,
  access: AdminAccess,
  actorId: string,
): Promise<{ unit: UnitView }> {
  const current = await prisma.productUnit.findFirst({
    where: { id: unitId, ...whereForOrg(access.orgScope, access.organizationId) },
    select: VIEW,
  });
  if (!current) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });

  const low =
    body.lowStockThreshold !== undefined ? body.lowStockThreshold : current.lowStockThreshold;
  const stop =
    body.stopSellThreshold !== undefined ? body.stopSellThreshold : current.stopSellThreshold;
  if (low !== null && stop !== null && stop > low) {
    throw new ValidationError({ stopSellThreshold: "inventory.stop_sell_above_low_stock" });
  }

  // The product's own availability follows the stop-sell threshold (F-458), so
  // a change of it is projected in the same transaction as the edit.
  const unit = await prisma.$transaction(async (tx) => {
    const updated = await tx.productUnit.update({
      where: { id: unitId },
      data: {
        ...(body.lowStockThreshold !== undefined ? { lowStockThreshold: low } : {}),
        ...(body.stopSellThreshold !== undefined ? { stopSellThreshold: stop } : {}),
        ...(body.maxPerOrder !== undefined ? { maxPerOrder: body.maxPerOrder } : {}),
      },
      select: { ...VIEW, translationGroupId: true },
    });
    if (body.stopSellThreshold !== undefined && updated.retiredAt === null) {
      await projectToSisters(tx, updated.translationGroupId);
    }
    return updated;
  });
  await recordAudit({
    actorId,
    action: AuditAction.ProductUnitThresholdsWrite,
    targetType: AuditTargetType.ProductUnit,
    targetId: unitId,
    organizationId: current.organizationId,
    // Both sides, so a threshold that was loosened can be told from one set.
    metadata: {
      before: {
        lowStockThreshold: current.lowStockThreshold,
        stopSellThreshold: current.stopSellThreshold,
        maxPerOrder: current.maxPerOrder,
      },
      after: {
        lowStockThreshold: unit.lowStockThreshold,
        stopSellThreshold: unit.stopSellThreshold,
        maxPerOrder: unit.maxPerOrder,
      },
    },
  });
  return { unit: toView(unit) };
}
