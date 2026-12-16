import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";

/**
 * A tiny Redis-backed cache for the assembled (active-only) structure of a spec
 * form, over the same Redis the queues use. One key family:
 *   `spec:v3:<formKey>` → the assembled groups→keys skeleton (no per-entry data)
 * `bustSpecForm(formKey)` drops it on any form/group/key admin write. Per-entry
 * values + disable lists are cheap and read fresh, never cached here. The
 * skeleton is locale-independent (ids + base strings + option values); the
 * localized labels are layered on per-request from the translation store (M28
 * T28.7), so a language never bleeds into another's cached structure. Pure
 * optimization — every op degrades gracefully to a no-op if Redis is down.
 */

// v2 (M28 T28.7): the cached skeleton now carries each key's option VALUES so
// the read path can map them to localized labels. Old v1 blobs are ignored.
//
// v3 (#886): it also carries the form's own id, name and description, because
// the form's name is now localized like everything else on the sheet and the
// translations are keyed on the row id. A v2 blob has no `formId`, and
// `loadEntityTranslations("specForm", [undefined])` would silently resolve to
// the base name for every reader until the TTL ran out — so the prefix moves
// rather than the shape being widened in place. That is the same reason v1 was
// abandoned rather than migrated.
/**
 * Exported so a test names the key through this constant rather than spelling
 * it out (#886 aftermath).
 *
 * `spec-public.test.ts` hardcoded `spec:v2:` and kept passing its own
 * assertions right up until the prefix moved to v3 — at which point it asserted
 * that a key which no longer exists is present, and only the end-of-wave gate
 * saw it. A version prefix exists to be bumped; a reader that cannot follow it
 * is a reader that will be stranded by the next bump too.
 */
export const SPEC_CACHE_PREFIX = "spec:v3:";
const PREFIX = SPEC_CACHE_PREFIX;
const TTL_SECONDS = 3600;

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

const formKeyName = (formKey: string) => `${PREFIX}${formKey}`;

export async function getCachedSpecForm(formKey: string): Promise<string | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    return await redis.get(formKeyName(formKey));
  } catch {
    return null;
  }
}

export async function setCachedSpecForm(formKey: string, value: string): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.set(formKeyName(formKey), value, "EX", TTL_SECONDS);
  } catch {
    // best-effort
  }
}

/** Drop the cached structure for a form key (a form/group/key write). */
export async function bustSpecForm(formKey: string): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.del(formKeyName(formKey));
  } catch {
    // best-effort — a failed invalidation is bounded by the TTL
  }
}
