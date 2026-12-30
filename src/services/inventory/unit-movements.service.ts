import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { unitMovementListContract } from "../../models/inventory/stocktake.schemas.js";
import { NotFoundError } from "../../utils/app-error.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { pageMeta } from "../../utils/pagination.js";
import { resolveAdminActors } from "../actor/actor.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import { listDateContext } from "../settings/report-settings.js";
import { withReasonLabel } from "./labels.js";
import { ledgerBalanceOf } from "./ledger.js";

export interface UnitMovementQuery extends ListQueryInput {
  reasonKey?: string;
}

/**
 * What happened to one unit's stock, newest first (#93).
 *
 * The cost of a movement is not in it: what the shop paid is a report's figure,
 * behind a permission of its own.
 */
export async function listUnitMovements(
  unitId: string,
  query: UnitMovementQuery,
  access: AdminAccess,
  locale: string,
) {
  const unit = await prisma.productUnit.findFirst({
    where: { id: unitId, ...whereForOrg(access.orgScope, access.organizationId) },
    select: { id: true },
  });
  if (!unit) throw new NotFoundError({ messageKey: "inventory.unit_not_found" });

  const resolved = unitMovementListContract.resolve(
    query,
    query.dateCalendar !== undefined ? await listDateContext() : undefined,
  );
  const where: Prisma.StockMovementWhereInput = {
    AND: [
      resolved.where,
      { productUnitId: unit.id },
      query.reasonKey === undefined ? {} : { reason: { key: query.reasonKey } },
    ],
  };
  const [rows, total, balance] = await Promise.all([
    prisma.stockMovement.findMany({
      where,
      orderBy: resolved.orderBy,
      skip: resolved.page.skip,
      take: resolved.page.take,
      select: {
        id: true,
        quantity: true,
        kind: true,
        occurredAt: true,
        actorId: true,
        note: true,
        documentType: true,
        documentId: true,
        inventoryItemId: true,
        reason: { select: { key: true, name: true } },
        stockLocation: { select: { id: true, key: true, name: true } },
      },
    }),
    prisma.stockMovement.count({ where }),
    ledgerBalanceOf(unit.id),
  ]);
  const actors = await resolveAdminActors(rows.map((row) => row.actorId));
  return {
    balance,
    movements: rows.map(({ actorId, stockLocation, ...row }) => ({
      ...row,
      location: stockLocation,
      reason: withReasonLabel(row.reason, locale),
      occurredAt: row.occurredAt.toISOString(),
      actor: actorId ? (actors.get(actorId) ?? null) : null,
    })),
    ...pageMeta(total, resolved.page),
  };
}
