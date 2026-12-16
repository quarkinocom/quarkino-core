import { prisma } from "../../database/prisma.js";

/**
 * Persistence for the generic mapping-i18n store (M28 T28.1). A `Translation`
 * row is the localized value of one small-model field, keyed by
 * `(entityType, entityId, field, locale)`. This layer is pure Prisma — the
 * registry allow-list, locale enablement, and validation live in the service
 * layer (`src/services/i18n/*`); nothing here trusts its inputs to be safe, so
 * callers must have already constrained `entityType`/`field` to the registry.
 */

export interface TranslationTuple {
  entityType: string;
  entityId: string;
  field: string;
  locale: string;
  value: string;
}

/** field → locale → value, for one entity. */
export type EntityTranslations = Record<string, Record<string, string>>;

/** entityId → its {@link EntityTranslations}. Missing ids simply have no entry. */
export type TranslationBundle = Map<string, EntityTranslations>;

/** Upsert one localized value; idempotent on the natural key (update-in-place). */
export function upsertTranslation(t: TranslationTuple) {
  const { entityType, entityId, field, locale, value } = t;
  return prisma.translation.upsert({
    where: { entityType_entityId_field_locale: { entityType, entityId, field, locale } },
    update: { value },
    create: { entityType, entityId, field, locale, value },
  });
}

/** Upsert several localized values in ONE transaction (all-or-nothing; M28 T28.9). */
export function upsertTranslations(tuples: TranslationTuple[]): Promise<unknown> {
  if (tuples.length === 0) return Promise.resolve([]);
  return prisma.$transaction(tuples.map(upsertTranslation));
}

/** Remove one localized value; a no-op if the row is already gone. */
export async function deleteTranslation(
  entityType: string,
  entityId: string,
  field: string,
  locale: string,
): Promise<void> {
  await prisma.translation.deleteMany({ where: { entityType, entityId, field, locale } });
}

/**
 * Remove every field × locale row for one entity in a single statement — call
 * this from the parent record's delete path so translations never dangle.
 */
export async function deleteForEntity(entityType: string, entityId: string): Promise<number> {
  const { count } = await prisma.translation.deleteMany({ where: { entityType, entityId } });
  return count;
}

/** Every translation row for one entity (all fields, all locales). */
export function findForEntity(entityType: string, entityId: string) {
  return prisma.translation.findMany({ where: { entityType, entityId } });
}

/**
 * Batched hydration: load the translations for MANY entities in ONE query
 * (`WHERE entity_type = ? AND entity_id IN (...)`). Optionally restrict to a set
 * of `locales`. Returns a nested map so `mergeRecord` (T28.2) can resolve a
 * field for a locale with no further I/O. This is the seam that keeps localized
 * list reads O(1) in queries instead of N+1.
 */
export async function loadTranslations(
  entityType: string,
  ids: string[],
  locales?: string[],
): Promise<TranslationBundle> {
  const bundle: TranslationBundle = new Map();
  if (ids.length === 0) return bundle;
  const rows = await prisma.translation.findMany({
    where: {
      entityType,
      entityId: { in: ids },
      ...(locales && locales.length > 0 ? { locale: { in: locales } } : {}),
    },
    select: { entityId: true, field: true, locale: true, value: true },
  });
  for (const r of rows) {
    let byField = bundle.get(r.entityId);
    if (!byField) {
      byField = {};
      bundle.set(r.entityId, byField);
    }
    (byField[r.field] ??= {})[r.locale] = r.value;
  }
  return bundle;
}

/**
 * Reverse lookup (D5): the id of the entity whose `field` translates to `value`
 * in `locale` — resolving a resource by its per-locale `urlEncode`. Backed by
 * the `(entity_type, field, locale, value)` index, so it's a point lookup.
 */
export async function findEntityIdByValue(
  entityType: string,
  field: string,
  locale: string,
  value: string,
): Promise<string | null> {
  const row = await prisma.translation.findFirst({
    where: { entityType, field, locale, value },
    select: { entityId: true },
  });
  return row?.entityId ?? null;
}
