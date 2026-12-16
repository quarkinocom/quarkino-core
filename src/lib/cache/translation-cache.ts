import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";
import type { EntityTranslations } from "../../repositories/i18n/translation.repository.js";

/**
 * Per-entity cache for the mapping-i18n store (M28 T28.1). Each key holds one
 * entity's translations across ALL locales (`field → locale → value`), so a
 * localized read filters the wanted locale in-process and a single key busts on
 * any write to that entity — no hot per-type mega-key, no locale fan-out.
 *
 * Like the sibling caches (`locale-cache`) this is a pure optimization: every op
 * degrades to a no-op when Redis is unavailable (tests run without Redis), so
 * translations simply resolve live from Postgres instead of crashing. An empty
 * `{}` is cached distinctly from a miss (`null`), so "this entity has no
 * translations" is not re-queried on every read.
 */

const PREFIX = "i18n:tr:v1:";
/** Short TTL — writes bust the key; this only bounds cross-instance staleness. */
export const TRANSLATION_TTL_SECONDS = 300;

function keyOf(entityType: string, entityId: string): string {
  return `${PREFIX}${entityType}:${entityId}`;
}

let client: Redis | null | undefined;

function getClient(): Redis | null {
  if (client === undefined) {
    try {
      client = createRedisConnection();
      client.on("error", () => {});
    } catch {
      client = null;
    }
  }
  return client;
}

function isEntityTranslations(v: unknown): v is EntityTranslations {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Read the cached translations for a set of entities in one round-trip (`MGET`).
 * Returns a map of only the ids that were cached (present but empty counts as
 * cached); ids absent from the map are misses the caller must load from the DB.
 */
export async function getCachedEntities(
  entityType: string,
  ids: string[],
): Promise<Map<string, EntityTranslations>> {
  const hits = new Map<string, EntityTranslations>();
  const redis = getClient();
  if (!redis || ids.length === 0) return hits;
  try {
    const raws = await redis.mget(ids.map((id) => keyOf(entityType, id)));
    raws.forEach((raw, i) => {
      if (raw === null) return;
      const parsed: unknown = JSON.parse(raw);
      if (isEntityTranslations(parsed)) hits.set(ids[i]!, parsed);
    });
  } catch {
    return new Map();
  }
  return hits;
}

/** Cache each entity's full translation set (best-effort; failures are ignored). */
export async function setCachedEntities(
  entityType: string,
  entities: Map<string, EntityTranslations>,
): Promise<void> {
  const redis = getClient();
  if (!redis || entities.size === 0) return;
  try {
    const pipeline = redis.pipeline();
    for (const [id, value] of entities) {
      pipeline.set(keyOf(entityType, id), JSON.stringify(value), "EX", TRANSLATION_TTL_SECONDS);
    }
    await pipeline.exec();
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}

/**
 * Drop EVERY cached translation.
 *
 * For the test reset, which has to leave a run order-independent: a bundle
 * cached by one test — including an empty one, which counts as cached — would
 * otherwise make a translation written by the next test invisible. The same
 * class of leak the currency, feature-flag and locale caches are flushed for.
 */
export async function bustAllEntityTranslations(): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    const keys = await redis.keys(`${PREFIX}*`);
    if (keys.length > 0) await redis.del(...keys);
  } catch {
    // best-effort
  }
}

/** Drop one entity's cached translations — call after any write to it. */
export async function bustEntityTranslations(entityType: string, entityId: string): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.del(keyOf(entityType, entityId));
  } catch {
    // best-effort
  }
}
