import { prisma } from "../../database/prisma.js";
import { NotFoundError } from "../../utils/app-error.js";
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
}

export async function listStockLocationsForAdmin(
  access: AdminAccess,
): Promise<{ locations: StockLocationView[] }> {
  const locations = await prisma.stockLocation.findMany({
    where: whereForOrg(access.orgScope, access.organizationId),
    orderBy: [{ isDefault: "desc" }, { key: "asc" }],
    select: { id: true, organizationId: true, key: true, name: true, isDefault: true },
  });
  return { locations };
}

export interface UnitLocationView {
  id: string;
  key: string;
  name: string;
  isDefault: boolean;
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
 * never moved into; it is said as it is.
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
      select: { id: true, key: true, name: true, isDefault: true },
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
    locations: locations.map((row) => ({ ...row, quantity: held.get(row.id) ?? 0 })),
  };
}
