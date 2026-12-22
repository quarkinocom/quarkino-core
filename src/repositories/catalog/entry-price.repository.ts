import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/** Persistence for authored per-currency prices (M29 T29.9). */

export interface EntryPriceWrite {
  amountMinor: number;
  compareAtMinor?: number | null;
  validFrom?: Date | null;
  validTo?: Date | null;
}

export async function listEntryPricesPage(
  entryId: string,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    filter?: Prisma.EntryPriceWhereInput;
    orderBy?: Prisma.EntryPriceOrderByWithRelationInput[];
  },
) {
  const where = { ...(filter ?? {}), entryId };
  const [rows, total] = await prisma.$transaction([
    prisma.entryPrice.findMany({
      where,
      orderBy: orderBy ?? [{ currencyCode: "asc" }, { priceListId: "asc" }],
      skip,
      take,
    }),
    prisma.entryPrice.count({ where }),
  ]);
  return { rows, total };
}

export function findEntryPriceById(id: string) {
  return prisma.entryPrice.findUnique({ where: { id } });
}

/**
 * Create or replace one authored price. Not `upsert`: the unique key includes a
 * nullable column, which Prisma cannot address in a `where`, so the row is
 * looked up first (both paths are covered by the DB's partial unique index).
 */
export async function saveEntryPrice(
  entryId: string,
  currencyCode: string,
  priceListId: string | null,
  data: EntryPriceWrite,
  /**
   * The caller's transaction, when it has one (M55 T55.1b). The price and the
   * history bar it produces must commit together, so the write has to be able
   * to join a transaction the service opened rather than owning one of its own.
   */
  client: Prisma.TransactionClient = prisma,
  /** One of the product's units, for its override (M79 T79.3); null is the product's own row. */
  productUnitId: string | null = null,
) {
  // The PRODUCT's row (#1293), unless a unit is named. A unit's override carries the same entry,
  // currency and list, and without `productUnitId: null` an edit of the
  // product's price could land on it: the product's price unchanged, the
  // unit's silently moved, and no price-history bar, because the saved row
  // was a unit's.
  const existing = await client.entryPrice.findFirst({
    where: { entryId, currencyCode, priceListId, productUnitId },
  });
  if (existing) return client.entryPrice.update({ where: { id: existing.id }, data });
  return client.entryPrice.create({
    data: { entryId, currencyCode, priceListId, productUnitId, ...data },
  });
}

export function deleteEntryPrice(id: string) {
  return prisma.entryPrice.delete({ where: { id } });
}

/**
 * Every authored price for a page of entries, in ONE query — the batching that
 * keeps a 24-product list at zero per-row lookups (T29.9 AC9). Both the
 * requested price list and the entry's own (null) rows come back together so
 * the resolver can apply its precedence without a second round trip.
 */
export function findEntryPricesForEntries(
  entryIds: string[],
  currencyCodes: string[],
  /** The lists the buyer has, or none: their rows come back with the entry's own (null) rows. */
  priceListIds: string | readonly string[] | null = null,
) {
  if (entryIds.length === 0 || currencyCodes.length === 0) return Promise.resolve([]);
  const lists = typeof priceListIds === "string" ? [priceListIds] : (priceListIds ?? []);
  return prisma.entryPrice.findMany({
    where: {
      entryId: { in: entryIds },
      currencyCode: { in: currencyCodes },
      ...(lists.length > 0
        ? { OR: [{ priceListId: { in: [...lists] } }, { priceListId: null }] }
        : { priceListId: null }),
    },
  });
}

export function countEntryPricesForCurrency(currencyCode: string) {
  return prisma.entryPrice.count({ where: { currencyCode } });
}
