import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  stocktakeLineListContract,
  stocktakeListContract,
} from "../../models/inventory/stocktake.schemas.js";
import { NotFoundError } from "../../utils/app-error.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { pageMeta } from "../../utils/pagination.js";
import { resolveAdminActors } from "../actor/actor.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../audit/audit.service.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import { listDateContext } from "../settings/report-settings.js";
import {
  abandonStocktake,
  completeStocktake,
  openStocktake,
  recordCount,
  type StocktakeLineCount,
} from "./stocktake.service.js";
import { productsOfGroups } from "./unit-products.js";

/**
 * Stocktakes at the desk (D5 of #1470). The counting is `stocktake.service.ts`,
 * which takes an id on trust: every entry point here finds the stocktake inside
 * the caller's organisation first, and is refused as if there were none.
 */

const VIEW = {
  id: true,
  organizationId: true,
  state: true,
  note: true,
  stockLocation: { select: { id: true, key: true, name: true } },
  openedAt: true,
  completedAt: true,
  openedById: true,
  closedById: true,
} as const;

type Row = Prisma.StocktakeGetPayload<{ select: typeof VIEW }>;

/** The document, who opened and closed it, and how far the count has got. */
async function views(rows: readonly Row[]) {
  const ids = rows.map((row) => row.id);
  const [actors, all, counted, adjusted] = await Promise.all([
    resolveAdminActors(rows.flatMap((row) => [row.openedById, row.closedById])),
    linesPer(ids),
    linesPer(ids, { countedQuantity: { not: null } }),
    linesPer(ids, { movementId: { not: null } }),
  ]);
  const actor = (id: string | null) => (id === null ? null : (actors.get(id) ?? null));
  return rows.map((row) => ({
    id: row.id,
    state: row.state,
    note: row.note,
    location: row.stockLocation,
    openedAt: row.openedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    openedBy: actor(row.openedById),
    closedBy: actor(row.closedById),
    lines: all.get(row.id) ?? 0,
    linesCounted: counted.get(row.id) ?? 0,
    linesAdjusted: adjusted.get(row.id) ?? 0,
  }));
}

async function linesPer(
  stocktakeIds: readonly string[],
  which: Prisma.StocktakeLineWhereInput = {},
): Promise<Map<string, number>> {
  const rows = await prisma.stocktakeLine.groupBy({
    by: ["stocktakeId"],
    where: { stocktakeId: { in: [...stocktakeIds] }, ...which },
    _count: true,
  });
  return new Map(rows.map((row) => [row.stocktakeId, row._count]));
}

async function stocktakeInOrganization(id: string, access: AdminAccess): Promise<Row> {
  const row = await prisma.stocktake.findFirst({
    where: { id, ...whereForOrg(access.orgScope, access.organizationId) },
    select: VIEW,
  });
  if (!row) throw new NotFoundError({ messageKey: "inventory.stocktake_not_found" });
  return row;
}

export interface StocktakeListQuery extends ListQueryInput {
  state?: "OPEN" | "COMPLETED" | "ABANDONED";
}

export async function listStocktakes(query: StocktakeListQuery, access: AdminAccess) {
  const resolved = stocktakeListContract.resolve(
    query,
    query.dateCalendar !== undefined ? await listDateContext() : undefined,
  );
  const where: Prisma.StocktakeWhereInput = {
    AND: [
      resolved.where,
      whereForOrg(access.orgScope, access.organizationId),
      query.state === undefined ? {} : { state: query.state },
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.stocktake.findMany({
      where,
      orderBy: resolved.orderBy,
      skip: resolved.page.skip,
      take: resolved.page.take,
      select: VIEW,
    }),
    prisma.stocktake.count({ where }),
  ]);
  return { stocktakes: await views(rows), ...pageMeta(total, resolved.page) };
}

export async function getStocktake(id: string, access: AdminAccess) {
  const [stocktake] = await views([await stocktakeInOrganization(id, access)]);
  return { stocktake: stocktake! };
}

export interface StocktakeLineQuery extends ListQueryInput {
  counted?: boolean;
  adjusted?: boolean;
}

/** Counted, expected, moved since and adjustment, line by line. */
export async function listStocktakeLines(
  id: string,
  query: StocktakeLineQuery,
  access: AdminAccess,
) {
  await stocktakeInOrganization(id, access);
  const resolved = stocktakeLineListContract.resolve(query);
  const where: Prisma.StocktakeLineWhereInput = {
    AND: [
      resolved.where,
      { stocktakeId: id },
      query.counted === undefined ? {} : { countedQuantity: query.counted ? { not: null } : null },
      query.adjusted === undefined ? {} : { movementId: query.adjusted ? { not: null } : null },
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.stocktakeLine.findMany({
      where,
      orderBy: resolved.orderBy,
      skip: resolved.page.skip,
      take: resolved.page.take,
      select: {
        id: true,
        productUnitId: true,
        inventoryItemId: true,
        expectedAtSnapshot: true,
        snapshotAt: true,
        countedQuantity: true,
        countedAt: true,
        movedSinceSnapshot: true,
        adjustment: true,
        movementId: true,
        discrepancy: true,
        note: true,
        productUnit: { select: { code: true, translationGroupId: true, optionValues: true } },
      },
    }),
    prisma.stocktakeLine.count({ where }),
  ]);
  const products = await productsOfGroups(
    rows.map((row) => row.productUnit.translationGroupId),
    access,
  );
  return {
    lines: rows.map(({ productUnit, snapshotAt, countedAt, ...row }) => ({
      ...row,
      snapshotAt: snapshotAt.toISOString(),
      countedAt: countedAt?.toISOString() ?? null,
      code: productUnit.code,
      optionValues: (productUnit.optionValues ?? {}) as Record<string, unknown>,
      product: products.get(productUnit.translationGroupId) ?? null,
    })),
    ...pageMeta(total, resolved.page),
  };
}

export async function openStocktakeForAdmin(
  body: { note?: string | null; stockLocationId?: string; productUnitIds?: readonly string[] },
  access: AdminAccess,
  actorId: string,
) {
  const { id } = await openStocktake({
    organizationId: access.organizationId,
    actorId,
    note: body.note ?? null,
    ...(body.stockLocationId !== undefined ? { stockLocationId: body.stockLocationId } : {}),
    ...(body.productUnitIds ? { productUnitIds: body.productUnitIds } : {}),
  });
  const answer = await getStocktake(id, access);
  await audit(AuditAction.StocktakeOpened, id, access.organizationId, actorId, {
    lines: answer.stocktake.lines,
    stockLocationId: answer.stocktake.location?.id ?? null,
  });
  return answer;
}

export async function recordCountsForAdmin(
  id: string,
  counts: readonly StocktakeLineCount[],
  access: AdminAccess,
  actorId: string,
) {
  const row = await stocktakeInOrganization(id, access);
  const recorded = await recordCount(id, counts);
  await audit(AuditAction.StocktakeCounted, id, row.organizationId, actorId, { recorded });
  return { recorded, ...(await getStocktake(id, access)) };
}

export async function completeStocktakeForAdmin(id: string, access: AdminAccess, actorId: string) {
  const row = await stocktakeInOrganization(id, access);
  const { linesCounted, linesAdjusted } = await completeStocktake({ stocktakeId: id, actorId });
  await audit(AuditAction.StocktakeCompleted, id, row.organizationId, actorId, {
    linesCounted,
    linesAdjusted,
  });
  return getStocktake(id, access);
}

export async function abandonStocktakeForAdmin(id: string, access: AdminAccess, actorId: string) {
  const row = await stocktakeInOrganization(id, access);
  await abandonStocktake(id, actorId);
  await audit(AuditAction.StocktakeAbandoned, id, row.organizationId, actorId, {});
  return getStocktake(id, access);
}

const audit = (
  action: AuditActionValue,
  targetId: string,
  organizationId: string,
  actorId: string,
  metadata: Prisma.InputJsonObject,
) =>
  recordAudit({
    actorId,
    action,
    targetType: AuditTargetType.Stocktake,
    targetId,
    organizationId,
    metadata,
  });
