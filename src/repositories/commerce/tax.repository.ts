import { deleteIfPresent } from "../../database/claim.js";
import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { TaxClassKind } from "../../generated/prisma/enums.js";

/** Persistence for tax classes, zones and their effective-dated rates (M29 T29.6). */

export interface TaxClassWrite {
  key?: string;
  name?: string;
  kind?: TaxClassKind;
  isDefault?: boolean;
  sortOrder?: number;
}

export interface TaxZoneWrite {
  key?: string;
  name?: string;
  countryCodes?: string[];
  regionCodes?: string[];
  postcodePrefixes?: string[];
  priority?: number;
  isDefault?: boolean;
}

export interface TaxRateWrite {
  taxClassId?: string;
  taxZoneId?: string;
  name?: string;
  components?: Prisma.InputJsonValue;
  validFrom?: Date;
  validTo?: Date | null;
  isActive?: boolean;
  priority?: number;
}

const classOrder: Prisma.TaxClassOrderByWithRelationInput[] = [
  { sortOrder: "asc" },
  { key: "asc" },
];

export function listTaxClasses() {
  return prisma.taxClass.findMany({ orderBy: classOrder });
}

/**
 * Paginated reads for the three tax list views (#531). The unpaginated
 * siblings stay: tax RESOLUTION needs every zone to pick the most specific
 * match, and the rate list needs every class/zone to map ids back to keys —
 * neither is a list view.
 */
export async function listTaxClassesPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.TaxClassWhereInput;
  orderBy?: Prisma.TaxClassOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.taxClass.findMany({ where, orderBy: orderBy ?? classOrder, skip, take }),
    prisma.taxClass.count({ where }),
  ]);
  return { rows, total };
}

export function findTaxClassByKey(key: string) {
  return prisma.taxClass.findUnique({ where: { key } });
}

export function findTaxClassById(id: string) {
  return prisma.taxClass.findUnique({ where: { id } });
}

export function findDefaultTaxClass() {
  return prisma.taxClass.findFirst({ where: { isDefault: true }, orderBy: classOrder });
}

/** Create/update a class, keeping "exactly one default" true inside one transaction. */
export function upsertTaxClass(key: string, data: TaxClassWrite & { name: string }) {
  return prisma.$transaction(async (tx) => {
    if (data.isDefault) {
      await tx.taxClass.updateMany({
        where: { isDefault: true, key: { not: key } },
        data: { isDefault: false },
      });
    }
    return tx.taxClass.upsert({
      where: { key },
      create: { key, name: data.name, ...strip(data) },
      update: strip(data),
    });
  });
}

export function updateTaxClass(id: string, data: TaxClassWrite) {
  return prisma.$transaction(async (tx) => {
    if (data.isDefault) {
      await tx.taxClass.updateMany({
        where: { isDefault: true, id: { not: id } },
        data: { isDefault: false },
      });
    }
    return tx.taxClass.update({ where: { id }, data: strip(data) });
  });
}

export function countRatesForClass(taxClassId: string) {
  return prisma.taxRate.count({ where: { taxClassId } });
}

const zoneOrder = [{ priority: "desc" as const }, { key: "asc" as const }];

export function listTaxZones() {
  return prisma.taxZone.findMany({ orderBy: zoneOrder });
}

export async function listTaxZonesPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.TaxZoneWhereInput;
  orderBy?: Prisma.TaxZoneOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.taxZone.findMany({ where, orderBy: orderBy ?? zoneOrder, skip, take }),
    prisma.taxZone.count({ where }),
  ]);
  return { rows, total };
}

export function findTaxZoneById(id: string) {
  return prisma.taxZone.findUnique({ where: { id } });
}

export function findTaxZoneByKey(key: string) {
  return prisma.taxZone.findUnique({ where: { key } });
}

export function createTaxZone(data: TaxZoneWrite & { key: string; name: string }) {
  return prisma.taxZone.create({ data: { key: data.key, name: data.name, ...strip(data) } });
}

export function updateTaxZone(id: string, data: TaxZoneWrite) {
  return prisma.taxZone.update({ where: { id }, data: strip(data) });
}

export function countRatesForZone(taxZoneId: string) {
  return prisma.taxRate.count({ where: { taxZoneId } });
}

/** Delete a zone, and say whether it was there. The caller checked nothing depends on it. */
export function deleteTaxZone(id: string): Promise<boolean> {
  return deleteIfPresent(prisma.taxZone, { id });
}

/** The same, for a zone that is still not the default one when it goes. */
export function deleteTaxZoneUnlessDefault(id: string): Promise<boolean> {
  return deleteIfPresent(prisma.taxZone, { id, isDefault: false });
}

/** Delete a rate, and say whether it was there (`removeTaxRate`). */
export function deleteTaxRate(id: string): Promise<boolean> {
  return deleteIfPresent(prisma.taxRate, { id });
}

function rateWhere(filter: { taxClassId?: string; taxZoneId?: string }) {
  return {
    ...(filter.taxClassId ? { taxClassId: filter.taxClassId } : {}),
    ...(filter.taxZoneId ? { taxZoneId: filter.taxZoneId } : {}),
  };
}

const rateOrder = [{ validFrom: "desc" as const }, { priority: "desc" as const }];

export async function listTaxRatesPage(
  filter: { taxClassId?: string; taxZoneId?: string },
  {
    skip,
    take,
    listFilter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.4). */
    listFilter?: Prisma.TaxRateWhereInput;
    orderBy?: Prisma.TaxRateOrderByWithRelationInput[];
  },
) {
  const where = { ...(listFilter ?? {}), ...rateWhere(filter) };
  const [rows, total] = await prisma.$transaction([
    prisma.taxRate.findMany({ where, orderBy: orderBy ?? rateOrder, skip, take }),
    prisma.taxRate.count({ where }),
  ]);
  return { rows, total };
}

export function findTaxRateById(id: string) {
  return prisma.taxRate.findUnique({ where: { id } });
}

export function createTaxRate(
  data: TaxRateWrite & {
    taxClassId: string;
    taxZoneId: string;
    name: string;
    components: Prisma.InputJsonValue;
    validFrom: Date;
  },
) {
  return prisma.taxRate.create({
    data: {
      taxClassId: data.taxClassId,
      taxZoneId: data.taxZoneId,
      name: data.name,
      components: data.components,
      validFrom: data.validFrom,
      ...strip(data),
    },
  });
}

export function updateTaxRate(id: string, data: TaxRateWrite) {
  return prisma.taxRate.update({ where: { id }, data: strip(data) });
}

/**
 * Rates for a (class, zone) that are ACTIVE and already in effect at `at`.
 * Newest-first so the caller takes the first match after its own tie-break.
 */
export function findEffectiveRates(taxClassId: string, taxZoneId: string, at: Date) {
  return prisma.taxRate.findMany({
    where: {
      taxClassId,
      taxZoneId,
      isActive: true,
      validFrom: { lte: at },
      OR: [{ validTo: null }, { validTo: { gt: at } }],
    },
    orderBy: [{ priority: "desc" }, { validFrom: "desc" }],
  });
}

/**
 * ACTIVE rates whose `validTo` falls inside `(from, to]` — the expiring-rate
 * sweep's input (M29 T29.18). Includes the class + zone so the alert can name
 * them without a second round-trip.
 */
export function findExpiringTaxRates(from: Date, to: Date) {
  return prisma.taxRate.findMany({
    where: { isActive: true, validTo: { gt: from, lte: to } },
    include: { taxClass: true, taxZone: true },
    orderBy: [{ validTo: "asc" }],
  });
}

/**
 * Whether a successor ACTIVE rate exists for the same (class, zone) that takes
 * over at or after `validTo` — so an expiring rate with continuity isn't flagged.
 */
export function countSuccessorRates(taxClassId: string, taxZoneId: string, validTo: Date) {
  return prisma.taxRate.count({
    where: { taxClassId, taxZoneId, isActive: true, validFrom: { gte: validTo } },
  });
}

/** Other ACTIVE rates for the same (class, zone) — the overlap check's input. */
export function findSiblingRates(taxClassId: string, taxZoneId: string, excludeId?: string) {
  return prisma.taxRate.findMany({
    where: {
      taxClassId,
      taxZoneId,
      isActive: true,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
  });
}

/** Every rate of one class, whatever its zone or window. */
export function listRatesOfClass(taxClassId: string) {
  return prisma.taxRate.findMany({ where: { taxClassId } });
}

/** Only the keys that were actually provided (so a patch never nulls a column). */
function strip<T extends object>(data: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}
