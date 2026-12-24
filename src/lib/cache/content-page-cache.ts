import { logger } from "../logger.js";
import type { Redis } from "ioredis";
import { createRedisConnection } from "../queue/connection.js";
import { bustMenusByDependency } from "./menu-cache.js";

/**
 * A tiny Redis-backed cache for assembled public content *pages* (M14 T14.5) —
 * the single-request composition of an entry with its inherited fields,
 * breadcrumbs, and reverse listings. Keyed `page:v1:<typeKey>:<slug>` with a TTL
 * safety net; writes bust the affected keys explicitly (`bustPages`). A pure
 * optimization — every op degrades gracefully to a no-op if Redis is down, so an
 * outage just means each read rebuilds from the database.
 */

const KEY_PREFIX = "page:v1:";
const TTL_SECONDS = 3600;

/** Where a dependency's dependent page keys are filed (M46 T46.3b). */
const DEP_PREFIX = "pagedep:v1:";

/**
 * How long a STALE body may still be served while a rebuild runs (T46.3b AC4).
 *
 * Stale-while-revalidate exists so a bust does not turn into a latency spike:
 * one editor saving a term should not make the next visitor wait for a full
 * reassembly. The grace is short and bounded on purpose, because the content
 * being served stale may be content that was just UNPUBLISHED — beyond the
 * grace the read rebuilds synchronously rather than answering from a body
 * somebody may have deliberately taken down.
 */
export const STALE_GRACE_MS = 30_000;

/**
 * How many pages one dependency may bust before the fan-out is reported.
 *
 * A term rename can name every page in the site. Busting them is correct;
 * busting them SILENTLY is how a cache stampede becomes an incident nobody can
 * attribute. The bound is on what is REPORTED, not on what is invalidated —
 * skipping pages would leave them stale, which is the failure this whole task
 * exists to prevent.
 */
export const FAN_OUT_REPORT_THRESHOLD = 200;

/**
 * How a write to an input invalidates the pages that named it.
 *
 * `hard` drops the body: the next read rebuilds and waits. `stale` keeps it and
 * marks it, so the next read is answered immediately while the rebuild happens
 * behind it (stale-while-revalidate).
 *
 * ## The split is by FAN-OUT, not by taste
 *
 * Stale-while-revalidate exists to stop a bust becoming a latency spike, and a
 * latency spike needs a crowd: one term rename can name every page on the site,
 * and rebuilding all of them the moment the next visitors arrive is a
 * stampede. A write to ONE entry names one page and a handful of embedders —
 * there is no stampede to avoid, and the person who made the change is usually
 * the next person to look at it.
 *
 * So the narrow inputs stay `hard`, which is also what they have always been:
 * this milestone does not get to quietly turn every existing invalidation in
 * the codebase into a thirty-second delay, and a moderator who unapproves a
 * review expects it gone rather than gone shortly.
 *
 * ## Do not "simplify" this into one mode
 *
 * It reads like an inconsistency and it is not. T46.3b AC4 originally asked for
 * stale-while-revalidate on EVERY bust; building it that way failed a UGC test
 * that had been passing for two milestones, because an unapproved review stayed
 * on the page. The AC was amended rather than the test — see the amendment note
 * under T46.3b in `docs/milestones/M46-page-composition-layout.md`.
 *
 * Collapsing this to all-stale re-breaks moderation. Collapsing it to all-hard
 * makes one term rename rebuild every page in a section as the next visitors
 * arrive, which is the thing the AC was written to prevent. The two-mode split
 * is the answer, and putting the mode beside the reason the payload depends on
 * the input — here for the kernel's inputs, in content's
 * `layout/page-dependencies.ts` for its own — is what stops it drifting back
 * into a per-caller boolean that each new call site guesses at.
 */
export type InvalidationMode = "hard" | "stale";

/** An input a composed page embeds: why it does, and how a write to it invalidates. */
export interface PageDependencyDefinition {
  /** Why the payload depends on this input. */
  readonly reason: string;
  readonly invalidation: InvalidationMode;
}

/**
 * The inputs a composed page embeds that the KERNEL owns (M76 T76.2, #1319).
 *
 * Declared beside the index rather than beside the assembler, because the
 * writes that change them are the kernel's: the media service deletes an asset
 * and the settings service changes a value, and each busts through
 * {@link bustKernelInput} without naming the module whose pages embedded it.
 * The assembler, which is content's, records these kinds as it reads them and
 * declares its own beside them (`services/content/layout/page-dependencies.ts`).
 */
export const KERNEL_PAGE_DEPENDENCY_KINDS = {
  asset: {
    reason: "a media asset resolved into a URL in the payload",
    // The bytes are already gone when this fires, so there is no version of the
    // page that is still correct to serve.
    invalidation: "hard",
  },
  author: {
    reason:
      "an account whose comments and reviews the payload counts: they leave it while the account is not active (#251)",
    // A deactivated account's posts must leave at once, not after a refresh.
    invalidation: "hard",
  },
  setting: {
    reason: "an instance setting baked into the payload, such as the SEO defaults",
    // The widest of all — the SEO defaults are on every page there is.
    invalidation: "stale",
  },
} as const satisfies Record<string, PageDependencyDefinition>;

export type KernelPageDependencyKind = keyof typeof KERNEL_PAGE_DEPENDENCY_KINDS;

/** The index key one dependency is filed under, whichever unit declared its kind. */
export function dependencyToken(kind: string, id: string): string {
  return `${kind}:${id}`;
}

/** A cached page, plus when it was marked stale (null while it is fresh). */
interface CacheEnvelope {
  page: string;
  staleAt: number | null;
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

/**
 * Page cache key — locale so per-locale pages never bleed (M28 D2), and the
 * reader's ENTITLEMENT FINGERPRINT so a member's page and a guest's never do
 * either (M48 T48.2c AC4).
 *
 * 🔴 This is a disclosure control, not a performance one. A shared page cache
 * plus per-member content is the classic way restricted content is served to
 * the wrong person: without the audience in the key, the first member to load a
 * page fills the cache with THEIR rendering — gated fields and all — and the
 * next anonymous visitor is handed it.
 *
 * The fingerprint is derived from the entitlements the reader HOLDS, not from
 * who they are. Two members of the same tier share one entry, which is what
 * keeps the cache useful; a guest has the fixed `public` fingerprint, which is
 * the overwhelming majority of traffic and so keeps its hit rate exactly what
 * it was.
 */
export const pageKey = (
  typeKey: string,
  slug: string,
  locale: string,
  audience = PUBLIC_AUDIENCE,
) => `${KEY_PREFIX}${typeKey}:${locale}:${audience}:${slug}`;

/** The fingerprint for a reader holding nothing — every guest, and most traffic. */
export const PUBLIC_AUDIENCE = "public";

/**
 * The cache audience for a set of held entitlement keys.
 *
 * Sorted and joined rather than hashed: the set is small and code-declared, so
 * a readable key is worth more than a short one when somebody is staring at
 * Redis trying to work out why two readers saw different pages.
 */
export function audienceFor(keys: Iterable<string>): string {
  const sorted = [...keys].sort();
  return sorted.length === 0 ? PUBLIC_AUDIENCE : sorted.join("+");
}

/** What a read found: the body, and whether it needs rebuilding behind the answer. */
export interface CachedPageHit {
  page: string;
  /** True when the body is stale and the caller should refresh it in the background. */
  stale: boolean;
}

/**
 * The cached page, or null when the caller must build it.
 *
 * Returns null for a body that has been stale longer than the grace, so a page
 * taken down an hour ago is rebuilt rather than served once more — see
 * {@link STALE_GRACE_MS}.
 */
export async function getCachedPage(
  typeKey: string,
  slug: string,
  locale: string,
  now = Date.now(),
  audience = PUBLIC_AUDIENCE,
): Promise<CachedPageHit | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const raw = await redis.get(pageKey(typeKey, slug, locale, audience));
    if (!raw) return null;
    const envelope = JSON.parse(raw) as CacheEnvelope;
    if (typeof envelope?.page !== "string") return null;
    if (envelope.staleAt === null) return { page: envelope.page, stale: false };
    if (now - envelope.staleAt <= STALE_GRACE_MS) return { page: envelope.page, stale: true };
    return null;
  } catch {
    return null;
  }
}

/**
 * Store a page and file it under everything it depends on (T46.3b).
 *
 * The reverse index is written in the SAME call as the body, from the set the
 * assembler recorded — so a page cannot be cached without its dependencies
 * being recorded, and a new input cannot be forgotten by the person who adds it.
 */
export async function setCachedPage(
  typeKey: string,
  slug: string,
  locale: string,
  value: string,
  dependencies: readonly string[] = [],
  audience = PUBLIC_AUDIENCE,
  /**
   * A shorter life than the default, for a page that is due to change
   * (M63 T63.3 AC 9).
   *
   * Clamped into `[1, TTL_SECONDS]`. The floor matters: a boundary one second
   * away must not become a zero or negative expiry, which Redis rejects — the
   * write would fail silently and the page would be uncached rather than
   * short-lived, which is the opposite of what was asked for.
   */
  ttlSeconds = TTL_SECONDS,
): Promise<void> {
  const redis = getClient();
  if (!redis) return;
  const key = pageKey(typeKey, slug, locale, audience);
  const ttl = Math.min(TTL_SECONDS, Math.max(1, Math.ceil(ttlSeconds)));
  try {
    const envelope: CacheEnvelope = { page: value, staleAt: null };
    const pipeline = redis.multi();
    pipeline.set(key, JSON.stringify(envelope), "EX", ttl);
    for (const token of dependencies) {
      pipeline.sadd(`${DEP_PREFIX}${token}`, key);
      // The index outlives the body by design: a dependency set whose pages
      // have expired is a few dead members, and an index that expired FIRST
      // would silently stop invalidating.
      pipeline.expire(`${DEP_PREFIX}${token}`, TTL_SECONDS * 2);
    }
    await pipeline.exec();
  } catch {
    // best-effort — a failed cache write must not fail the request
  }
}

/**
 * Mark a set of pages stale rather than deleting them.
 *
 * The distinction is the whole of stale-while-revalidate: a deleted page makes
 * the next visitor wait for a full reassembly, and a stale one is answered
 * immediately while the rebuild happens behind it.
 */
export async function markStale(keys: readonly string[], now = Date.now()): Promise<void> {
  const redis = getClient();
  if (!redis || keys.length === 0) return;
  try {
    for (const key of keys) {
      const raw = await redis.get(key);
      if (!raw) continue;
      const envelope = JSON.parse(raw) as CacheEnvelope;
      if (typeof envelope?.page !== "string" || envelope.staleAt !== null) continue;
      const ttl = await redis.ttl(key);
      await redis.set(
        key,
        JSON.stringify({ page: envelope.page, staleAt: now } satisfies CacheEnvelope),
        "EX",
        ttl > 0 ? ttl : TTL_SECONDS,
      );
    }
  } catch {
    // best-effort — a failed invalidation is bounded by the TTL
  }
}

/**
 * Invalidate every page that named this dependency while it was assembled.
 *
 * The ONE invalidation entry point (T46.3b AC5). There is no per-input hook and
 * nothing branches on the kind, so an input added to the payload next year is
 * invalidated by the line that reads it — because recording and reading are the
 * same call.
 *
 * Returns how many pages it touched, which is what makes the fan-out MEASURED
 * rather than assumed: one term change busting the whole site is a fact
 * somebody should be able to see.
 */
export async function bustByDependency(token: string): Promise<number> {
  const redis = getClient();
  if (!redis) return 0;
  const indexKey = `${DEP_PREFIX}${token}`;
  try {
    const keys = await redis.smembers(indexKey);
    if (keys.length === 0) return 0;
    await markStale(keys);
    // The index entry goes with the bust: the pages it named will re-file
    // themselves on their next assembly, and keeping it would grow a set that
    // nothing ever prunes.
    await redis.del(indexKey);
    return keys.length;
  } catch {
    return 0;
  }
}

/**
 * The same, but DELETING the bodies instead of marking them stale.
 *
 * For a write that removes visibility — an unpublish, a delete. Stale-while-
 * revalidate trades a moment of staleness for latency, and that trade is only
 * acceptable while the stale body is content somebody is still allowed to see.
 */
export async function hardBustByDependency(token: string): Promise<number> {
  const redis = getClient();
  if (!redis) return 0;
  const indexKey = `${DEP_PREFIX}${token}`;
  try {
    const keys = await redis.smembers(indexKey);
    if (keys.length === 0) return 0;
    await bustPages(keys);
    await redis.del(indexKey);
    return keys.length;
  } catch {
    return 0;
  }
}

/**
 * Invalidate every page that embedded this input, in the mode its kind
 * declares (M46 T46.3b).
 *
 * THE invalidation entry point, whoever declared the kind: content's
 * `bustPageDependency` resolves the mode of its own kinds and calls this, and
 * {@link bustKernelInput} does for the kernel's (M76 T76.2, #1319). There is
 * no hook per input and nothing branches on the kind: the assembler recorded
 * what it read, and a write says what it changed.
 *
 * Returns the fan-out, so one term change busting the whole site is a number
 * somebody can see rather than a mystery.
 */
export async function bustDependency(
  kind: string,
  id: string,
  invalidation: InvalidationMode,
): Promise<number> {
  const token = dependencyToken(kind, id);
  const fanOut =
    invalidation === "hard" ? await hardBustByDependency(token) : await bustByDependency(token);
  if (fanOut >= FAN_OUT_REPORT_THRESHOLD) {
    // Busting them all is correct; busting them SILENTLY is how a cache
    // stampede becomes an incident nobody can attribute afterwards.
    logger.warn(
      { kind, id, pages: fanOut, threshold: FAN_OUT_REPORT_THRESHOLD },
      "content page invalidation fan-out exceeded its reporting threshold",
    );
  }
  return fanOut;
}

/**
 * A write to an input the kernel owns (M76 T76.2, #1319): every page that
 * embedded it, in the mode {@link KERNEL_PAGE_DEPENDENCY_KINDS} declares, and
 * every cached menu that rendered it.
 *
 * The menus file what they rendered while they assemble, in their own index
 * (`menu-cache.ts`), for the reason the pages do: the code that reads an input
 * records it. So the media service deleting an asset asks nobody which menus
 * showed it — the question #935 had it ask, before the row went, of a table
 * that is content's. Synchronous, as the busts it replaces were: the bytes are
 * already gone when an asset's fires.
 *
 * Returns the pages' fan-out, as `bustDependency` does.
 */
export async function bustKernelInput(kind: KernelPageDependencyKind, id: string): Promise<number> {
  const pages = await bustDependency(kind, id, KERNEL_PAGE_DEPENDENCY_KINDS[kind].invalidation);
  await bustMenusByDependency(dependencyToken(kind, id));
  return pages;
}

/** How many pages currently name this dependency — the fan-out, before busting. */
export async function dependencyFanOut(token: string): Promise<number> {
  const redis = getClient();
  if (!redis) return 0;
  try {
    return await redis.scard(`${DEP_PREFIX}${token}`);
  } catch {
    return 0;
  }
}

/** Drop a set of page keys (built by `pageKey`), best-effort. */
export async function bustPages(keys: string[]): Promise<void> {
  const redis = getClient();
  if (!redis || keys.length === 0) return;
  try {
    await redis.del(...keys);
  } catch {
    // best-effort — a failed invalidation is bounded by the TTL
  }
}

/**
 * Drop EVERY audience's copy of a page (M48 T48.2c).
 *
 * The audience is part of the key, so one page is now several entries — one per
 * distinct set of entitlements that has read it. A bust that named only the
 * public key would leave every member holding an edited page until the TTL, and
 * the whole point of an invalidation is that it does not wait for one.
 *
 * A SCAN per page rather than a set of known audiences, because the audiences
 * that exist are whatever readers have turned up: enumerating them would mean
 * maintaining a second index whose only failure mode is being incomplete, which
 * is the same failure this function exists to prevent.
 */
export async function bustAllAudiences(
  pages: readonly { typeKey: string; slug: string; locale: string }[],
): Promise<void> {
  const redis = getClient();
  if (!redis || pages.length === 0) return;
  try {
    for (const page of pages) {
      // The audience sits between the locale and the slug, so the pattern
      // brackets it exactly and cannot match a different page whose slug
      // happens to share a prefix.
      const pattern = `${KEY_PREFIX}${page.typeKey}:${page.locale}:*:${page.slug}`;
      let cursor = "0";
      do {
        const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 200);
        cursor = next;
        if (keys.length > 0) await redis.del(...keys);
      } while (cursor !== "0");
    }
  } catch (error) {
    // LOGGED, not silently swallowed. Every other cache failure here is a
    // missed optimisation; this one leaves a member holding a page that has
    // been edited or taken down, so "the bust did nothing" has to be visible
    // somewhere. Still best-effort: a failed invalidation must not fail the
    // write that triggered it, and the TTL is the backstop.
    logger.warn({ error }, "failed to bust every audience of a page cache entry");
  }
}
