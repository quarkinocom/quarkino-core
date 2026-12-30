import { sitemapShardPath, sitemapUrlOn } from "./paths.js";
import { logger } from "../../../lib/logger.js";
import { assembleSitemapUrls, byLocale, disallowedPaths, shardUrls } from "./assemble.js";
import {
  renderSitemapHtml,
  renderSitemapIndexXml,
  renderSitemapJson,
  renderSitemapXml,
} from "./render.js";
import { routableTypesWithoutContributor } from "./registry.js";
import { NO_LOCALE } from "./locale.js";
import { getStorefrontUrl } from "../../settings/storefront-url.js";
import { settingsOf, siteOf } from "./site.js";
import {
  dropOtherShards,
  findShard,
  hasShardsOf,
  listXmlShards,
  oldestShardBuiltAt,
  organizationsWithShards,
  shardName,
  storeShard,
  type SitemapFormat,
} from "./store.js";

/**
 * The materialised sitemap (M47 T47.4a, decision D47.1).
 *
 * A queued job writes each shard; the route serves what is stored. A MISS
 * builds exactly the ONE missing shard synchronously and stores it — which
 * bounds the worst request to a shard rather than to the whole site, and means
 * a cold instance answers correctly instead of 404ing until a job has run
 * (AC7).
 *
 * ## Regeneration is debounced, and that is a correctness property
 *
 * A busy editing session is a hundred content changes in a minute. Regenerating
 * per change would spend the site's capacity rebuilding a document nobody has
 * asked for yet, a hundred times, to produce the same file. The debounce means
 * a hundred edits produce ONE rebuild — asserted by counting rebuilds rather
 * than by timing anything, because a timing assertion is a flake waiting for a
 * slow machine (AC8).
 */

export type { SitemapFormat } from "./store.js";

export { NO_LOCALE } from "./locale.js";

/**
 * How long a burst of content changes is collected before a rebuild.
 *
 * Thirty seconds: long enough that an editor saving repeatedly produces one
 * rebuild, short enough that a publish is in the sitemap before anybody thinks
 * to look. A crawler's schedule is measured in hours, so nothing downstream can
 * tell the difference.
 */
export const REGENERATION_DEBOUNCE_MS = 30_000;

let debounceTimer: NodeJS.Timeout | null = null;
let rebuildCount = 0;

/** How many full rebuilds have run. The AC8 assertion counts this. */
export function sitemapRebuildCount(): number {
  return rebuildCount;
}

/**
 * Whether a rebuild has been ASKED FOR and not yet run.
 *
 * `sitemapRebuildCount` cannot answer that: `flushSitemapRegeneration()`
 * rebuilds whether or not anything asked, so a test that flushes and counts
 * passes even when the write it is about asked for nothing (#1146).
 */
export function sitemapRegenerationPending(): boolean {
  return debounceTimer !== null;
}

/** Test seam: forget the counter and any pending debounce. */
export function resetSitemapRebuildStateForTests(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = null;
  rebuildCount = 0;
}

/**
 * Ask for a rebuild, at most one per debounce window (AC8).
 *
 * Called from content writes. Deliberately does NOT await: a save must not wait
 * for a sitemap, and the caller has nothing useful to do with the result.
 */
export function requestSitemapRegeneration(): void {
  if (debounceTimer) return;
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void regenerateSitemap().catch((error: unknown) => {
      // 🔔 An unindexed site earns nothing, so a failed generation is an OPS
      // alert rather than a silent skip — this is one of the failures the
      // milestone's notification sweep names.
      logger.error({ err: error }, "sitemap regeneration failed");
    });
  }, REGENERATION_DEBOUNCE_MS);
  debounceTimer.unref();
}

/** When the stored documents were last built, or null for an empty store. */
export const sitemapBuiltAt = oldestShardBuiltAt;

/** Run the pending rebuild now rather than at the end of the window. */
export async function flushSitemapRegeneration(): Promise<void> {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  await regenerateSitemap();
}

export interface RegenerationReport {
  shards: number;
  urls: number;
  perContributor: { key: string; produced: number; excluded: number; invalid: number }[];
  excludedByReason: Record<string, number>;
  /** Routable content types the assembled sitemap does not cover (AC3). */
  uncoveredTypes: string[];
  durationMs: number;
}

/**
 * Rebuild every stored document: the instance's, and every organisation's own
 * that a storefront has asked for. One nobody asks for is not built, and is
 * built whole the first time somebody does.
 */
export async function regenerateSitemap(webUrl?: string): Promise<RegenerationReport> {
  rebuildCount += 1;
  const report = await regenerateSite(null, webUrl);
  for (const organizationId of await organizationsWithShards()) {
    try {
      await regenerateSite(organizationId);
    } catch (error) {
      // One organisation deleted in the meantime does not leave the next one stale.
      logger.error({ err: error, organizationId }, "an organisation's sitemap was not regenerated");
    }
  }
  return report;
}

/**
 * Rebuild one site's documents, in all three formats.
 *
 * All three are built from ONE assembled set in ONE pass. That is not an
 * optimisation — it is what makes "they contain the same URLs" a structural
 * fact rather than a thing three code paths happen to agree on today. The JSON
 * joined them in #1139; until then it was assembled per request, and it was the
 * one surface that could disagree with the other two.
 */
async function regenerateSite(
  organizationId: string | null,
  webUrl?: string,
): Promise<RegenerationReport> {
  const startedAt = Date.now();
  const site = await siteOf(organizationId);
  const address = await addressFor(organizationId, webUrl);
  const assembled = await assembleSitemapUrls(await disallowedPaths(settingsOf(site)), site);

  const written = new Set<string>();
  const store = async (
    format: SitemapFormat,
    locale: string,
    shardIndex: number,
    body: string,
    urlCount: number,
  ) => {
    const key = { format, locale, shardIndex };
    await storeShard(organizationId, key, body, urlCount);
    written.add(shardName(key));
  };

  let shardTotal = 0;
  for (const [locale, urls] of byLocale(assembled.urls)) {
    for (const [index, shard] of shardUrls(urls).entries()) {
      await store("xml", locale, index, renderSitemapXml(address, shard), shard.length);
      shardTotal += 1;
    }
  }

  // The HTML sitemap is ONE document over the whole set: it is for a person,
  // and a person paging through shards of a sitemap is not a thing anybody
  // does. It is built from the same `assembled.urls`, which is the whole of
  // AC1.
  await store(
    "html",
    NO_LOCALE,
    0,
    renderSitemapHtml(address, assembled.urls),
    assembled.urls.length,
  );

  // The storefront's JSON data, from the same `assembled.urls` and in the same
  // pass (#1139). It used to assemble per request — 594 ms p95, growing with
  // the site, which is the cost D47.1 materialised the XML to avoid. Paged at
  // the protocol's own 50,000 rather than at a caller's page size: this is the
  // data a storefront renders ITS sitemap from, and a file over the cap is
  // rejected wholesale.
  for (const [index, page] of shardUrls(assembled.urls).entries()) {
    await store(
      "json",
      NO_LOCALE,
      index,
      renderSitemapJson(page, assembled.urls.length),
      page.length,
    );
  }

  // Shards of a locale or an index that no longer exists. Removed rather than
  // left: a stale shard is a document the index no longer references and a
  // crawler may still hold the URL of.
  await dropOtherShards(organizationId, written);

  const publishedPaths = new Set(assembled.urls.map((u) => u.path));
  const uncoveredTypes =
    organizationId === null ? await routableTypesWithoutContributor(publishedPaths, site) : [];
  if (uncoveredTypes.length > 0) {
    // AC3's anti-silence line. It is a WARNING and not a throw: a type missing
    // from the sitemap is a problem, and refusing to build the sitemap over it
    // would be a bigger one.
    logger.warn(
      { types: uncoveredTypes },
      "these routable content types publish entries that no sitemap contributor covers",
    );
  }

  const report: RegenerationReport = {
    shards: shardTotal,
    urls: assembled.urls.length,
    perContributor: assembled.perContributor,
    excludedByReason: assembled.excludedByReason,
    uncoveredTypes,
    durationMs: Date.now() - startedAt,
  };
  logger.info({ ...report, organizationId }, "sitemap regenerated");
  return report;
}

/**
 * The address a stored document is rendered with (#1146).
 *
 * A document is stored RENDERED, so whatever address it was built with is the
 * address a crawler reads. The default used to be `""`, and the debounced
 * regeneration a content write triggers passes nothing — so every instance
 * served `<loc>/about-us</loc>` from its first edit onwards, which the protocol
 * refuses: the URL "must begin with the protocol"
 * (https://www.sitemaps.org/protocol.html). No caller means the instance's own
 * address, never a relative document.
 */
async function addressFor(organizationId: string | null, webUrl?: string): Promise<string> {
  return webUrl ?? (await getStorefrontUrl(settingsOf({ organizationId })));
}

/**
 * Serve one shard, building it if it is missing (AC7).
 *
 * The miss path builds ONLY the requested shard. Rebuilding everything on a
 * miss would make a cold instance's first sitemap request a full content walk,
 * which is the cost D47.1 exists to avoid — so a cold instance pays for one
 * shard and the debounced job fills in the rest.
 */
export async function getSitemapShard(
  format: SitemapFormat,
  locale: string,
  shardIndex: number,
  webUrl?: string,
  /** The storefront's organisation, or null for the instance's document. */
  organizationId: string | null = null,
): Promise<{ body: string; builtAt: Date; urlCount: number } | null> {
  const key = { format, locale, shardIndex };
  const stored = await findShard(organizationId, key);
  if (stored) return { body: stored.body, builtAt: stored.builtAt, urlCount: stored.urlCount };

  // A miss on a format that HAS shards is a document that does not exist, not
  // a cold instance: one pass writes every shard of every format and deletes
  // the rest, so what is absent from a populated format is absent on purpose.
  // Assembling to discover that would make every guessed address — a crawler
  // walking `sitemap-en-7.xml`, a client asking for page 9 — a full walk of the
  // content tree, per request, which is exactly the budget this file exists to
  // keep (#1139).
  if (await hasShardsOf(organizationId, format)) return null;

  // An empty store is a cold instance, and a cold instance gets ALL of it
  // (F-418). Storing the one shard that was asked for left the store "not
  // empty", so the index then listed that part alone and the other locales
  // answered 404 until the debounced job ran.
  if (organizationId === null) await regenerateSitemap(webUrl);
  else await regenerateSite(organizationId, webUrl);
  const filled = await findShard(organizationId, key);
  logger.info(
    { format, locale, shardIndex, organizationId },
    "built the sitemap on demand: the store was empty",
  );
  return filled ? { body: filled.body, builtAt: filled.builtAt, urlCount: filled.urlCount } : null;
}

/**
 * The index document referencing every XML shard (T47.4b AC1, AC7).
 *
 * Built from what is STORED, so it can never reference a shard that does not
 * exist — an index promising a file the server 404s is worse than no index,
 * because a crawler records the failure against the site.
 */
export async function getSitemapIndex(
  webUrl?: string,
  organizationId: string | null = null,
): Promise<string> {
  const address = await addressFor(organizationId, webUrl);
  let shards = await listXmlShards(organizationId);

  // Nothing stored at all — a cold instance. Build once so the index is real
  // rather than empty; an empty index tells a crawler the site has no pages.
  if (shards.length === 0) {
    if (organizationId === null) await regenerateSitemap(address);
    else await regenerateSite(organizationId, address);
    shards = await listXmlShards(organizationId);
  }

  return renderSitemapIndexXml(
    shards.map((shard) => ({
      loc: sitemapUrlOn(address, shardPath(shard.locale, shard.shardIndex)),
      lastModified: shard.builtAt,
    })),
  );
}

/** The public path of one XML shard — defined in `paths.ts`, re-exported here. */
export const shardPath = sitemapShardPath;

/**
 * The URLs actually present in each RENDERED format (T47.4c AC1).
 *
 * Parsed back out of the documents rather than taken from the assembled array,
 * and that distinction is the whole value of the test that uses it: comparing
 * two derivations of one array is trivially equal and proves nothing. What can
 * really go wrong is a RENDERER quietly filtering — and this catches that,
 * because it reads what each document says rather than what both were built
 * from.
 */
export async function sitemapUrlSets(
  webUrl = "",
): Promise<{ xml: Set<string>; html: Set<string> }> {
  const assembled = await assembleSitemapUrls();

  const xml = new Set<string>();
  for (const [, urls] of byLocale(assembled.urls)) {
    for (const shard of shardUrls(urls)) {
      for (const loc of renderSitemapXml(webUrl, shard).matchAll(/<loc>([^<]*)<\/loc>/g)) {
        xml.add(stripBase(loc[1]!, webUrl));
      }
    }
  }

  const html = new Set<string>();
  for (const href of renderSitemapHtml(webUrl, assembled.urls).matchAll(/<a href="([^"]*)"/g)) {
    html.add(stripBase(href[1]!, webUrl));
  }

  return { xml, html };
}

/** Back to the path, so the two formats' absolute URLs are comparable. */
function stripBase(url: string, webUrl: string): string {
  const base = webUrl.replace(/\/+$/, "");
  return base && url.startsWith(base) ? url.slice(base.length) || "/" : url;
}
