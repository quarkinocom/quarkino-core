import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";

/**
 * The storefront's facet counts, cached (#1138).
 *
 * `GET /catalog/facets` is the filter sidebar beside every category page, and
 * its answer is an aggregate over every matching product. #1138 made the
 * computation one scan instead of six (578 → ~29 ms of SQL), and that was
 * still 63–74 ms p95 at ten connections against tier 1's 50. The answer for a
 * given filter set changes only when a product does, and most shoppers on a
 * category ask for the same one, so it is computed once and served from here.
 *
 * ## What the key carries, and why each part
 *
 * `facets:v4:<generation>:<sha256 of the input>`. The input is the filter set,
 * the reader's **entitlement keys** and the **storefront**: a members-only
 * piece counted into an anonymous visitor's sidebar is a disclosure (M48), and
 * one shop's counts are not another's (#1106). The canonical form sorts the
 * keys, so the same filters in another order are the same entry. The reader's
 * **locale** too, since the product type's facet fields carry labels (#1286).
 *
 * `v2` since #1286 changed the answer's shape: an entry written under `v1`
 * would have served the old shape to a new release for up to its TTL. `v3`
 * since the answer carries `collections` and `total`, and `v4` since it carries
 * `categories`, for the same reason. The
 * counting mode (`facetMode`) is part of the input, so a disjunctive answer is
 * never served for a default request.
 *
 * ## How it goes stale, and for how long
 *
 * - **An entry write bumps the generation**, and every key under the old one is
 *   dead at once. The bump sits inside `bustContentPagesForEntry`, the single
 *   entry point every entry write already calls to drop composed pages, so a
 *   product made members-only stops being counted on the next request.
 * - **The writes that bust nothing** (a reservation moving a piece's
 *   `availability`, an import) are bounded by the TTL: 60 s. Product pages live
 *   with the same gap for an hour.
 *
 * Like its siblings, it degrades to a no-op when Redis is unavailable: every
 * request computes, which is what it did before.
 */

const PREFIX = "facets:v4:";
const GENERATION_KEY = `${PREFIX}generation`;
export const FACETS_TTL_SECONDS = 60;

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

/** JSON with sorted object keys, so equal inputs are equal strings. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export const facetsKey = (generation: string, input: unknown) =>
  `${PREFIX}${generation}:${createHash("sha256").update(canonical(input)).digest("hex")}`;

/**
 * The cached answer for `input`, or `compute()`'s, stored for next time.
 * Any Redis failure falls through to `compute()`.
 */
export async function cachedFacets<T>(input: unknown, compute: () => Promise<T>): Promise<T> {
  const redis = getClient();
  if (!redis) return compute();
  let key: string | null = null;
  try {
    key = facetsKey((await redis.get(GENERATION_KEY)) ?? "0", input);
    const hit = await redis.get(key);
    if (hit !== null) return JSON.parse(hit) as T;
  } catch {
    // fall through and compute
  }
  const value = await compute();
  if (key) {
    try {
      await redis.set(key, JSON.stringify(value), "EX", FACETS_TTL_SECONDS);
    } catch {
      // best-effort
    }
  }
  return value;
}

/** Every cached count is dead from now on: a product changed. */
export async function bustCatalogFacets(): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  try {
    await redis.incr(GENERATION_KEY);
  } catch {
    // best-effort — a missed bump is bounded by the TTL
  }
}
