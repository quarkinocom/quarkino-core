import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { offeredAvailability } from "../../utils/unit-on-offer-sql.js";

/**
 * The units whose offer moved and was not told yet (#295, D-016). The trigger
 * on `product_units` writes them; only the worker's drain reads and removes them.
 */

export interface UnitOfferChange {
  productUnitId: string;
  translationGroupId: string;
  /** What a visitor was told before, and is told now; null where the unit is not on offer. */
  before: string | null;
  now: string | null;
}

/** The products that have waited longest, by translation group. */
export async function findProductsWithOfferChanges(limit: number): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ group: string }[]>`
    SELECT unit."translation_group_id" AS "group"
      FROM "commerce_unit_offer_changes" AS change
      JOIN "product_units" AS unit ON unit."id" = change."product_unit_id"
     GROUP BY unit."translation_group_id"
     ORDER BY min(change."changed_at"), unit."translation_group_id"
     LIMIT ${limit}`;
  return rows.map((row) => row.group);
}

/**
 * Takes the pending changes of these products, in the transaction that states them.
 *
 * 🔒 Each UNIT is locked with its change, and one a writer holds is left for the
 * next run. The trigger writes nothing where a change is already pending, so to
 * remove that row beside a write that has not committed would lose the write: its
 * unit still reads as it was, and nothing pending is left to say it moved. With
 * the unit locked there is no such write: one that comes after waits for this
 * transaction, finds no row, and leaves its own. `SKIP LOCKED` on both, so this
 * waits for nobody while others wait for it, and two workers never take one row.
 */
export async function takeUnitOfferChanges(
  tx: Prisma.TransactionClient,
  translationGroupIds: readonly string[],
): Promise<UnitOfferChange[]> {
  const rows = await tx.$queryRaw<
    {
      productUnitId: string;
      translationGroupId: string;
      before: string | null;
      availability: string;
      quantity: number;
      stopSellThreshold: number | null;
      retiredAt: Date | null;
    }[]
  >`
    SELECT change."product_unit_id" AS "productUnitId", change."offered_before" AS "before",
           unit."translation_group_id" AS "translationGroupId", unit."availability", unit."quantity",
           unit."stop_sell_threshold" AS "stopSellThreshold", unit."retired_at" AS "retiredAt"
      FROM "commerce_unit_offer_changes" AS change
      JOIN "product_units" AS unit ON unit."id" = change."product_unit_id"
     WHERE unit."translation_group_id" = ANY(${[...translationGroupIds]}::text[])
     ORDER BY unit."position", unit."id"
       FOR UPDATE OF change SKIP LOCKED
       FOR SHARE OF unit SKIP LOCKED`;
  await tx.productUnitOfferChange.deleteMany({
    where: { productUnitId: { in: rows.map((row) => row.productUnitId) } },
  });
  return rows.map((row) => ({
    productUnitId: row.productUnitId,
    translationGroupId: row.translationGroupId,
    before: row.before,
    now: row.retiredAt === null ? offeredAvailability(row) : null,
  }));
}

/** The published pages of these products: every sister, for each has an address of its own. */
export function findPublishedPagesOf(
  tx: Prisma.TransactionClient,
  translationGroupIds: readonly string[],
) {
  return tx.entry.findMany({
    where: {
      translationGroupId: { in: [...translationGroupIds] },
      status: "PUBLISHED",
      deletedAt: null,
      isTemplate: false,
    },
    select: {
      id: true,
      translationGroupId: true,
      organizationId: true,
      slug: true,
      locale: true,
      contentType: { select: { key: true } },
    },
    orderBy: [{ locale: "asc" }, { id: "asc" }],
  });
}
