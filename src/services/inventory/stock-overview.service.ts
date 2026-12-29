import { escapeLikePattern } from "../../utils/like-pattern.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { stockOverviewListContract } from "../../models/inventory/stocktake.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { pageMeta } from "../../utils/pagination.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import { PRODUCT_TYPE_KEY } from "../catalog/product-type-key.js";
import { toUnitView, UNIT_VIEW } from "./unit-admin.service.js";
import { productsOfGroups } from "./unit-products.js";

/**
 * Stock across every product (D5 of #1470): one row per unit, with the product
 * it is of.
 *
 * A product nobody has put in a cart, and whose units nobody has opened, has no
 * unit yet (`ensureImplicitUnit` mints it on first use), and so no row here.
 *
 * Retired units are left out unless they are asked for: they are kept for what
 * was sold under them and are on no shelf.
 */

export interface StockOverviewQuery extends ListQueryInput {
  q?: string;
  stock?: "low" | "out";
  includeRetired?: boolean;
  locationId?: string;
}

/** More matching products than this is not a search, and the operator narrows it. */
const TITLE_MATCH_MAX = 1000;

/** What a location holds, by unit; one of another organisation, or none, holds nothing. */
async function heldAt(stockLocationId: string, access: AdminAccess): Promise<Map<string, number>> {
  const rows = await prisma.stockMovement.groupBy({
    by: ["productUnitId"],
    where: {
      stockLocationId,
      stockLocation: { is: whereForOrg(access.orgScope, access.organizationId) },
    },
    _sum: { quantity: true },
    having: { quantity: { _sum: { not: 0 } } },
  });
  return new Map(rows.map((row) => [row.productUnitId, row._sum.quantity ?? 0]));
}

export async function listStock(query: StockOverviewQuery, access: AdminAccess) {
  const { q, stock, includeRetired, locationId, ...list } = query;
  const scope = whereForOrg(access.orgScope, access.organizationId);
  const resolved = stockOverviewListContract.resolve(list);
  const and: Prisma.ProductUnitWhereInput[] = [resolved.where, scope];
  const text = q?.trim() ?? "";
  if (text !== "") {
    // A unit's title is its product's, and no relation leads there.
    const named = await prisma.entry.findMany({
      where: {
        ...scope,
        deletedAt: null,
        contentType: { key: PRODUCT_TYPE_KEY },
        title: { contains: escapeLikePattern(text), mode: "insensitive" },
      },
      distinct: ["translationGroupId"],
      select: { translationGroupId: true },
      take: TITLE_MATCH_MAX,
    });
    and.push({
      OR: [
        { code: { contains: escapeLikePattern(text), mode: "insensitive" } },
        { translationGroupId: { in: named.map((entry) => entry.translationGroupId) } },
      ],
    });
  }
  if (includeRetired !== true) and.push({ retiredAt: null });
  // Low is what the low-stock alert calls low; out is a counted unit with none.
  if (stock === "low") {
    and.push({ quantity: { lte: prisma.productUnit.fields.lowStockThreshold } });
  }
  if (stock === "out") and.push({ tracksQuantity: true, quantity: { lte: 0 } });
  const held = locationId === undefined ? null : await heldAt(locationId, access);
  if (held) and.push({ id: { in: [...held.keys()] } });
  const where = { AND: and };
  const [rows, total] = await Promise.all([
    prisma.productUnit.findMany({
      where,
      orderBy: resolved.orderBy,
      skip: resolved.page.skip,
      take: resolved.page.take,
      select: { ...UNIT_VIEW, translationGroupId: true },
    }),
    prisma.productUnit.count({ where }),
  ]);
  const products = await productsOfGroups(
    rows.map((row) => row.translationGroupId),
    access,
  );
  return {
    units: rows.map(({ translationGroupId, ...row }) => ({
      ...toUnitView(row),
      product: products.get(translationGroupId) ?? null,
      quantityAtLocation: held?.get(row.id) ?? null,
    })),
    ...pageMeta(total, resolved.page),
  };
}
