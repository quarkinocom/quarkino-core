import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { DeliveryType } from "../../generated/prisma/enums.js";
import { deleteIfPresent } from "../../database/claim.js";

/** Enabled methods, ordered — the resolver quotes each against the destination. */
export function listEnabledMethods() {
  return prisma.shippingMethod.findMany({
    where: { enabled: true },
    orderBy: [{ sortOrder: "asc" }, { title: "asc" }],
  });
}

/** Which of these ids are methods that still exist (enabled or not). */
export async function findExistingMethodIds(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.shippingMethod.findMany({
    where: { id: { in: ids } },
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id));
}

/** Every zone, for the pure matcher to score (T29.21 — matching is in code). */
export function listAllZones() {
  return prisma.shippingZone.findMany({ orderBy: { sortOrder: "asc" } });
}

/** The rates for one zone, keyed by method by the caller. */
export function findRatesForZone(zoneId: string) {
  return prisma.shippingRate.findMany({ where: { zoneId } });
}

/**
 * Every rate of an ENABLED method, with the names an operator reads (#1120).
 *
 * Enabled only: a disabled method is already off the checkout, so its rate
 * becoming unquotable takes nothing away from a customer.
 */
export function listRatesOfEnabledMethods() {
  return prisma.shippingRate.findMany({
    where: { method: { enabled: true } },
    select: {
      id: true,
      currencyCode: true,
      method: { select: { title: true } },
      zone: { select: { name: true } },
    },
    orderBy: { id: "asc" },
  });
}

/** Every rate of these methods (#222): one per zone each is priced in. */
export function listRatesOfMethods(methodIds: string[]) {
  return prisma.shippingRate.findMany({
    where: { methodId: { in: methodIds } },
    select: { methodId: true, zoneId: true, amountMinor: true, currencyCode: true },
  });
}

/** The three shipping list views, paginated (#531). */
export async function listZonesPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.ShippingZoneWhereInput;
  orderBy?: Prisma.ShippingZoneOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.shippingZone.findMany({
      where,
      orderBy: orderBy ?? [{ sortOrder: "asc" }, { name: "asc" }],
      skip,
      take,
    }),
    prisma.shippingZone.count({ where }),
  ]);
  return { rows, total };
}

export async function listMethodsPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.ShippingMethodWhereInput;
  orderBy?: Prisma.ShippingMethodOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.shippingMethod.findMany({
      where,
      orderBy: orderBy ?? [{ sortOrder: "asc" }, { title: "asc" }],
      skip,
      take,
    }),
    prisma.shippingMethod.count({ where }),
  ]);
  return { rows, total };
}

export async function listRatesPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.ShippingRateWhereInput;
  orderBy?: Prisma.ShippingRateOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.shippingRate.findMany({ where, orderBy: orderBy ?? { id: "asc" }, skip, take }),
    prisma.shippingRate.count({ where }),
  ]);
  return { rows, total };
}

// --- admin CRUD ------------------------------------------------------------

export function findZoneById(id: string) {
  return prisma.shippingZone.findUnique({ where: { id } });
}
export function findMethodById(id: string) {
  return prisma.shippingMethod.findUnique({ where: { id } });
}
export function findMethodByKey(key: string) {
  return prisma.shippingMethod.findUnique({ where: { key } });
}
/** How many rates price a method, or a zone: what deleting it takes with it (#93). */
export function countRates(where: { methodId: string } | { zoneId: string }): Promise<number> {
  return prisma.shippingRate.count({ where });
}
export function findRateById(id: string) {
  return prisma.shippingRate.findUnique({ where: { id } });
}

export interface ZoneData {
  name?: string;
  countryCodes?: string[];
  regionCodes?: string[];
  postcodePatterns?: string[];
  /** `Division.id`s this zone serves (M54 T54.6). Ids, so never upper-cased. */
  divisionIds?: string[];
  matchesUnion?: boolean;
  sortOrder?: number;
}

const upperTrim = (xs: string[]) => xs.map((x) => x.trim().toUpperCase());

export function createZone(data: ZoneData & { key: string; name: string }) {
  return prisma.shippingZone.create({
    data: {
      key: data.key,
      name: data.name,
      countryCodes: upperTrim(data.countryCodes ?? []),
      regionCodes: upperTrim(data.regionCodes ?? []),
      postcodePatterns: (data.postcodePatterns ?? []).map((p) => p.trim()),
      divisionIds: (data.divisionIds ?? []).map((d) => d.trim()),
      matchesUnion: data.matchesUnion ?? false,
      sortOrder: data.sortOrder ?? 0,
    },
  });
}
export function updateZone(id: string, data: ZoneData) {
  return prisma.shippingZone.update({
    where: { id },
    data: {
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.countryCodes !== undefined ? { countryCodes: upperTrim(data.countryCodes) } : {}),
      ...(data.regionCodes !== undefined ? { regionCodes: upperTrim(data.regionCodes) } : {}),
      ...(data.postcodePatterns !== undefined
        ? { postcodePatterns: data.postcodePatterns.map((p) => p.trim()) }
        : {}),
      ...(data.divisionIds !== undefined
        ? { divisionIds: data.divisionIds.map((d) => d.trim()) }
        : {}),
      ...(data.matchesUnion !== undefined ? { matchesUnion: data.matchesUnion } : {}),
      ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
    },
  });
}
export function deleteZone(id: string): Promise<boolean> {
  return deleteIfPresent(prisma.shippingZone, { id });
}

export interface MethodData {
  key?: string;
  title?: string;
  courier?: string | null;
  description?: string | null;
  mediaAssetId?: string | null;
  deliveryType?: DeliveryType;
  requiresAddress?: boolean;
  requiresPickupLocation?: boolean;
  requiresSlot?: boolean;
  producesShipment?: boolean;
  chargesRate?: boolean;
  taxClassKey?: string | null;
  rules?: unknown;
  maxOffers?: number | null;
  formId?: string | null;
  enabled?: boolean;
  sortOrder?: number;
}

/** Create a method. `tx`: the transaction that holds the tax class it names (#356). */
export function createMethod(
  tx: Prisma.TransactionClient,
  data: MethodData & { key: string; title: string },
) {
  return tx.shippingMethod.create({
    data: {
      key: data.key.trim(),
      title: data.title,
      courier: data.courier ?? null,
      description: data.description ?? null,
      mediaAssetId: data.mediaAssetId ?? null,
      deliveryType: data.deliveryType ?? "HOME_DELIVERY",
      requiresAddress: data.requiresAddress ?? true,
      requiresPickupLocation: data.requiresPickupLocation ?? false,
      requiresSlot: data.requiresSlot ?? false,
      producesShipment: data.producesShipment ?? true,
      chargesRate: data.chargesRate ?? true,
      taxClassKey: data.taxClassKey ?? null,
      rules: (data.rules ?? []) as never,
      maxOffers: data.maxOffers ?? null,
      formId: data.formId ?? null,
      enabled: data.enabled ?? true,
      sortOrder: data.sortOrder ?? 0,
    },
  });
}
export function updateMethod(tx: Prisma.TransactionClient, id: string, data: MethodData) {
  return tx.shippingMethod.update({
    where: { id },
    data: {
      ...(data.key !== undefined ? { key: data.key.trim() } : {}),
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.courier !== undefined ? { courier: data.courier } : {}),
      ...(data.description !== undefined ? { description: data.description } : {}),
      ...(data.mediaAssetId !== undefined ? { mediaAssetId: data.mediaAssetId } : {}),
      ...(data.deliveryType !== undefined ? { deliveryType: data.deliveryType } : {}),
      ...(data.requiresAddress !== undefined ? { requiresAddress: data.requiresAddress } : {}),
      ...(data.requiresPickupLocation !== undefined
        ? { requiresPickupLocation: data.requiresPickupLocation }
        : {}),
      ...(data.requiresSlot !== undefined ? { requiresSlot: data.requiresSlot } : {}),
      ...(data.producesShipment !== undefined ? { producesShipment: data.producesShipment } : {}),
      ...(data.chargesRate !== undefined ? { chargesRate: data.chargesRate } : {}),
      ...(data.taxClassKey !== undefined ? { taxClassKey: data.taxClassKey } : {}),
      ...(data.rules !== undefined ? { rules: data.rules as never } : {}),
      ...(data.maxOffers !== undefined ? { maxOffers: data.maxOffers } : {}),
      ...(data.formId !== undefined ? { formId: data.formId } : {}),
      ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
      ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
    },
  });
}

export interface RateData {
  methodId: string;
  zoneId: string;
  amountMinor: number;
  currencyCode?: string;
}
export function createRate(data: RateData) {
  return prisma.shippingRate.create({
    data: {
      methodId: data.methodId,
      zoneId: data.zoneId,
      amountMinor: data.amountMinor,
      // 🔴 The last EUR in this path, and it is reached only by a shop that has
      // configured no default currency — `createShippingRate` resolves an
      // omitted currency to the shop's default before calling this (#851), and
      // `quoteShipping` falls back to the same constant for the same shop. It
      // mirrors the column default so a direct repository caller and a
      // migration agree.
      currencyCode: (data.currencyCode ?? "EUR").toUpperCase(),
    },
  });
}
export function updateRate(id: string, data: { amountMinor: number; currencyCode?: string }) {
  return prisma.shippingRate.update({
    where: { id },
    data: {
      amountMinor: data.amountMinor,
      ...(data.currencyCode !== undefined ? { currencyCode: data.currencyCode.toUpperCase() } : {}),
    },
  });
}
export function deleteRate(id: string): Promise<boolean> {
  return deleteIfPresent(prisma.shippingRate, { id });
}
