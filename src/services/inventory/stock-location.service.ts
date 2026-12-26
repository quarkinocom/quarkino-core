import { prisma } from "../../database/prisma.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";

/**
 * The stock locations an operator may move stock between (#172).
 *
 * `POST /admin/inventory/transfers` takes two location ids and nothing listed
 * them, so a form could only ask for raw ids. The list is the operator's
 * organisations' locations, the default first: a transfer refuses a location of
 * another organisation (404), so offering one would offer a refusal.
 */
export interface StockLocationView {
  id: string;
  organizationId: string;
  key: string;
  name: string;
  isDefault: boolean;
  /** Since when it is no longer used, or null. */
  retiredAt: Date | null;
}

const SELECT = {
  id: true,
  organizationId: true,
  key: true,
  name: true,
  isDefault: true,
  retiredAt: true,
} as const;

export async function listStockLocationsForAdmin(
  access: AdminAccess,
  filter: { includeRetired?: boolean } = {},
): Promise<{ locations: StockLocationView[] }> {
  const locations = await prisma.stockLocation.findMany({
    where: {
      ...whereForOrg(access.orgScope, access.organizationId),
      ...(filter.includeRetired ? {} : { retiredAt: null }),
    },
    orderBy: [{ isDefault: "desc" }, { key: "asc" }],
    select: SELECT,
  });
  return { locations };
}

/**
 * A second place to keep stock (#341), in the organisation the operator acts in.
 *
 * Never the default one: an organisation has its default from the install, and
 * a movement that names no location lands there.
 */
export async function createStockLocation(
  body: { key: string; name: string },
  access: AdminAccess,
): Promise<StockLocationView> {
  try {
    return await prisma.stockLocation.create({
      data: { organizationId: access.organizationId, key: body.key, name: body.name },
      select: SELECT,
    });
  } catch (error) {
    // The unique index decides, so of two creates of one key the second is told so.
    if (isUniqueViolation(error)) {
      throw new ConflictError({
        messageKey: "inventory.location_key_taken",
        params: { key: body.key },
      });
    }
    throw error;
  }
}

/**
 * Rename a location, retire it, or bring it back (#341).
 *
 * It is retired rather than deleted, as a stock reason is switched off: the
 * ledger's lines name it. Two are refused, each because stock would be lost
 * from sight: the default, where a movement that names no location lands, and
 * one that still holds stock or is being counted. The row is locked first, which
 * waits for the movements being written into it, and a transfer reads it again
 * under a lock of its own, so nothing lands in a location as it is retired.
 */
export async function updateStockLocation(
  id: string,
  body: { name?: string; retired?: boolean },
  access: AdminAccess,
): Promise<{ location: StockLocationView; before: StockLocationView }> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM stock_locations WHERE id = ${id} FOR UPDATE`;
    const before = await tx.stockLocation.findFirst({
      where: { id, ...whereForOrg(access.orgScope, access.organizationId) },
      select: SELECT,
    });
    if (!before) throw new NotFoundError({ messageKey: "inventory.location_not_found" });

    const retiring = body.retired === true && before.retiredAt === null;
    if (retiring) {
      if (before.isDefault) {
        throw new ConflictError({ messageKey: "inventory.location_is_the_default" });
      }
      const held = await tx.stockMovement.groupBy({
        by: ["productUnitId"],
        where: { stockLocationId: id },
        _sum: { quantity: true },
        having: { quantity: { _sum: { not: 0 } } },
      });
      if (held.length > 0) {
        throw new ConflictError({
          messageKey: "inventory.location_holds_stock",
          params: { units: held.length },
          details: { units: held.length },
        });
      }
      if (await tx.stocktake.count({ where: { stockLocationId: id, state: "OPEN" } })) {
        throw new ConflictError({ messageKey: "inventory.location_being_counted" });
      }
    }
    const location = await tx.stockLocation.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(retiring ? { retiredAt: new Date() } : {}),
        ...(body.retired === false ? { retiredAt: null } : {}),
      },
      select: SELECT,
    });
    return { location, before };
  });
}

export interface UnitLocationView {
  id: string;
  key: string;
  name: string;
  isDefault: boolean;
  retiredAt: Date | null;
  /** What the ledger says is here, in the unit of measure's smallest increment. */
  quantity: number;
}

/**
 * What each location holds of one unit (#172), so a transfer form can say how
 * much there is to move before it is refused.
 *
 * Summed from the ledger, as the transfer sums the source it checks: a balance
 * per location is stored nowhere. Every location of the unit's organisation is
 * here, the empty ones with 0, because the destination is usually one of them.
 * A balance may be below nought, where stock was taken out of a location it was
 * never moved into; it is said as it is. A retired location is left out unless a
 * correction since has put stock back there.
 */
export async function listUnitLocations(
  unitId: string,
  access: AdminAccess,
): Promise<{ productUnitId: string; locations: UnitLocationView[] }> {
  const unit = await prisma.productUnit.findFirst({
    where: { id: unitId, ...whereForOrg(access.orgScope, access.organizationId) },
    select: { id: true, organizationId: true },
  });
  if (!unit) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });
  const [locations, sums] = await Promise.all([
    prisma.stockLocation.findMany({
      where: { organizationId: unit.organizationId },
      orderBy: [{ isDefault: "desc" }, { key: "asc" }],
      select: { id: true, key: true, name: true, isDefault: true, retiredAt: true },
    }),
    prisma.stockMovement.groupBy({
      by: ["stockLocationId"],
      where: { productUnitId: unit.id },
      _sum: { quantity: true },
    }),
  ]);
  const held = new Map(sums.map((row) => [row.stockLocationId, row._sum.quantity ?? 0]));
  return {
    productUnitId: unit.id,
    locations: locations
      .map((row) => ({ ...row, quantity: held.get(row.id) ?? 0 }))
      .filter((row) => row.retiredAt === null || row.quantity !== 0),
  };
}
