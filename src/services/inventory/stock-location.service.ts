import { prisma } from "../../database/prisma.js";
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
