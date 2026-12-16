import {
  loadTranslations as repoLoad,
  upsertTranslation,
  upsertTranslations,
  deleteTranslation,
  deleteForEntity,
  findEntityIdByValue,
  type EntityTranslations,
  type TranslationBundle,
  type TranslationTuple,
} from "../../repositories/i18n/translation.repository.js";
import {
  getCachedEntities,
  setCachedEntities,
  bustEntityTranslations,
} from "../../lib/cache/translation-cache.js";

/**
 * Cache-backed access to the mapping-i18n store (M28 T28.1) — the single
 * entrypoint the rest of M28 uses. Reads are cache-first (per entity, all
 * locales) and fall through to ONE batched DB query for the misses; writes
 * upsert then bust the affected entity so the next read is fresh. The registry
 * allow-list + locale enablement + validation live one layer up (T28.2); this
 * layer only moves already-validated tuples between DB, cache, and callers.
 */

export type { EntityTranslations, TranslationBundle, TranslationTuple };

/**
 * Load the translations for many entities of one type, cache-first. Entities
 * with no translations are cached as `{}` so they aren't re-queried every read.
 * The result maps every requested id to its `field → locale → value` (possibly
 * empty), ready for `mergeRecord` (T28.2).
 */
export async function loadEntityTranslations(
  entityType: string,
  ids: string[],
): Promise<TranslationBundle> {
  const bundle: TranslationBundle = new Map();
  if (ids.length === 0) return bundle;

  const cached = await getCachedEntities(entityType, ids);
  for (const [id, t] of cached) bundle.set(id, t);

  const misses = ids.filter((id) => !cached.has(id));
  if (misses.length > 0) {
    const loaded = await repoLoad(entityType, misses);
    const toCache = new Map<string, EntityTranslations>();
    for (const id of misses) {
      const t = loaded.get(id) ?? {};
      bundle.set(id, t);
      toCache.set(id, t);
    }
    await setCachedEntities(entityType, toCache);
  }
  return bundle;
}

/** Load one entity's translations (thin wrapper over the batched loader). */
export async function loadOneEntityTranslations(
  entityType: string,
  entityId: string,
): Promise<EntityTranslations> {
  const bundle = await loadEntityTranslations(entityType, [entityId]);
  return bundle.get(entityId) ?? {};
}

/** Upsert one localized value, then bust the entity's cache. */
export async function writeEntityTranslation(t: TranslationTuple): Promise<void> {
  await upsertTranslation(t);
  await bustEntityTranslations(t.entityType, t.entityId);
}

/**
 * Upsert several localized values for ONE entity atomically (one transaction),
 * then bust that entity's cache once (M28 T28.9). All tuples must share the same
 * `(entityType, entityId)`.
 */
export async function writeEntityTranslations(
  entityType: string,
  entityId: string,
  tuples: TranslationTuple[],
): Promise<void> {
  if (tuples.length === 0) return;
  await upsertTranslations(tuples);
  await bustEntityTranslations(entityType, entityId);
}

/** Remove one localized value, then bust the entity's cache. */
export async function removeEntityTranslation(
  entityType: string,
  entityId: string,
  field: string,
  locale: string,
): Promise<void> {
  await deleteTranslation(entityType, entityId, field, locale);
  await bustEntityTranslations(entityType, entityId);
}

/** Remove every translation for one entity (parent delete path), then bust. */
export async function removeAllEntityTranslations(
  entityType: string,
  entityId: string,
): Promise<void> {
  await deleteForEntity(entityType, entityId);
  await bustEntityTranslations(entityType, entityId);
}

/** Reverse lookup (D5): the entity whose `field` == `value` in `locale`. */
export { findEntityIdByValue };
