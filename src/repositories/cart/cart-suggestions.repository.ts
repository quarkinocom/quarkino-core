import { prisma } from "../../database/prisma.js";

/**
 * The candidates a basket's suggestions are drawn from, in ONE organisation.
 *
 * Both reads narrow to published, live products of the basket's own shop: the
 * precomputed pairs cross shops (a reader reads the whole instance), and a
 * collection or a brand could in principle be pointed at from another shop's
 * product, but a shop suggests only what it sells. Who may see a candidate,
 * and its price, are decided after, by the product list's own read.
 */

/** The product content type's key, as the catalogue names it. */
const PRODUCT = "product";

const liveProductOf = (organizationId: string) => ({
  organizationId,
  status: "PUBLISHED" as const,
  deletedAt: null,
  contentType: { key: PRODUCT },
});

/**
 * Products saved together with the basket's, strongest first: the
 * "people who saved this also saved" pairs (M66 T66.3). Every stored pair is
 * already above the privacy floor; nothing below it exists to be read.
 */
export function findSavedTogether(
  entryIds: readonly string[],
  organizationId: string,
  take: number,
): Promise<{ relatedId: string; support: number }[]> {
  if (entryIds.length === 0) return Promise.resolve([]);
  return prisma.entryRelatedEntry.findMany({
    where: {
      entryId: { in: [...entryIds] },
      relatedId: { notIn: [...entryIds] },
      related: liveProductOf(organizationId),
    },
    select: { relatedId: true, support: true },
    orderBy: [{ support: "desc" }, { relatedId: "asc" }],
    take,
  });
}

/**
 * Products that point at the same collections and brands as the basket's,
 * as reference edges. Works on a shop with no behaviour at all, which is why
 * it is the second source. `take` bounds the edges read, not the products.
 */
export async function findSharingReferences(
  entryIds: readonly string[],
  organizationId: string,
  take: number,
): Promise<{ fromEntryId: string; toEntryId: string }[]> {
  if (entryIds.length === 0) return [];
  const targets = await prisma.entryReference.findMany({
    where: { fromEntryId: { in: [...entryIds] } },
    select: { toEntryId: true },
    distinct: ["toEntryId"],
  });
  if (targets.length === 0) return [];
  return prisma.entryReference.findMany({
    where: {
      toEntryId: { in: targets.map((row) => row.toEntryId) },
      fromEntryId: { notIn: [...entryIds] },
      fromEntry: liveProductOf(organizationId),
    },
    select: { fromEntryId: true, toEntryId: true },
    orderBy: [{ fromEntryId: "asc" }, { toEntryId: "asc" }],
    take,
  });
}
