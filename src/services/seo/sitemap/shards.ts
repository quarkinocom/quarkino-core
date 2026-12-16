import { prisma } from "../../../database/prisma.js";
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

export type SitemapFormat = "xml" | "html" | "json";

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
 * Rebuild every stored document, in all three formats.
 *
 * All three are built from ONE assembled set in ONE pass. That is not an
 * optimisation — it is what makes "they contain the same URLs" a structural
 * fact rather than a thing three code paths happen to agree on today. The JSON
 * joined them in #1139; until then it was assembled per request, and it was the
 * one surface that could disagree with the other two.
 */
export async function regenerateSitemap(webUrl?: string): Promise<RegenerationReport> {
  const startedAt = Date.now();
  rebuildCount += 1;
  const address = await addressFor(webUrl);

  const rules = await disallowedPaths();
  const assembled = await assembleSitemapUrls(rules);

  const written = new Set<string>();
  let shardTotal = 0;

  for (const [locale, urls] of byLocale(assembled.urls)) {
    const shards = shardUrls(urls);
    for (const [index, shard] of shards.entries()) {
      await storeShard("xml", locale, index, renderSitemapXml(address, shard), shard.length);
      written.add(`xml:${locale}:${index}`);
      shardTotal += 1;
    }
  }

  // The HTML sitemap is ONE document over the whole set: it is for a person,
  // and a person paging through shards of a sitemap is not a thing anybody
  // does. It is built from the same `assembled.urls`, which is the whole of
  // AC1.
  await storeShard(
    "html",
    NO_LOCALE,
    0,
    renderSitemapHtml(address, assembled.urls),
    assembled.urls.length,
  );
  written.add(`html:${NO_LOCALE}:0`);

  // The storefront's JSON data, from the same `assembled.urls` and in the same
  // pass (#1139). It used to assemble per request — 594 ms p95, growing with
  // the site, which is the cost D47.1 materialised the XML to avoid. Paged at
  // the protocol's own 50,000 rather than at a caller's page size: this is the
  // data a storefront renders ITS sitemap from, and a file over the cap is
  // rejected wholesale.
  const pages = shardUrls(assembled.urls);
  for (const [index, page] of pages.entries()) {
    await storeShard(
      "json",
      NO_LOCALE,
      index,
      renderSitemapJson(page, assembled.urls.length),
      page.length,
    );
    written.add(`json:${NO_LOCALE}:${index}`);
  }

  // Shards of a locale or an index that no longer exists. Removed rather than
  // left: a stale shard is a document the index no longer references and a
  // crawler may still hold the URL of.
  await prisma.sitemapShard.deleteMany({
    where: { id: { in: await staleShardIds(written) } },
  });

  const publishedPaths = new Set(assembled.urls.map((u) => u.path));
  const uncoveredTypes = await routableTypesWithoutContributor(publishedPaths);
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
  logger.info(report, "sitemap regenerated");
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
async function addressFor(webUrl?: string): Promise<string> {
  return webUrl ?? (await getStorefrontUrl());
}

async function staleShardIds(keep: ReadonlySet<string>): Promise<string[]> {
  const all = await prisma.sitemapShard.findMany({
    select: { id: true, format: true, locale: true, shardIndex: true },
  });
  return all.filter((s) => !keep.has(`${s.format}:${s.locale}:${s.shardIndex}`)).map((s) => s.id);
}

/** Upsert, never delete-then-insert: the latter has a window with no sitemap. */
async function storeShard(
  format: SitemapFormat,
  locale: string,
  shardIndex: number,
  body: string,
  urlCount: number,
): Promise<void> {
  await prisma.sitemapShard.upsert({
    where: { format_locale_shardIndex: { format, locale, shardIndex } },
    create: { format, locale, shardIndex, body, urlCount, builtAt: new Date() },
    update: { body, urlCount, builtAt: new Date() },
  });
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
): Promise<{ body: string; builtAt: Date; urlCount: number } | null> {
  const stored = await prisma.sitemapShard.findUnique({
    where: { format_locale_shardIndex: { format, locale, shardIndex } },
  });
  if (stored) return { body: stored.body, builtAt: stored.builtAt, urlCount: stored.urlCount };

  // A miss on a format that HAS shards is a document that does not exist, not
  // a cold instance: one pass writes every shard of every format and deletes
  // the rest, so what is absent from a populated format is absent on purpose.
  // Assembling to discover that would make every guessed address — a crawler
  // walking `sitemap-en-7.xml`, a client asking for page 9 — a full walk of the
  // content tree, per request, which is exactly the budget this file exists to
  // keep (#1139).
  const populated = await prisma.sitemapShard.findFirst({
    where: { format },
    select: { id: true },
  });
  if (populated) return null;

  const built = await buildSingleShard(format, locale, shardIndex, await addressFor(webUrl));
  if (!built) return null;
  await storeShard(format, locale, shardIndex, built.body, built.urlCount);
  logger.info({ format, locale, shardIndex }, "built a missing sitemap shard on demand");
  return { ...built, builtAt: new Date() };
}

/** Assemble, take the one slice that was asked for, and render it. */
async function buildSingleShard(
  format: SitemapFormat,
  locale: string,
  shardIndex: number,
  webUrl: string,
): Promise<{ body: string; urlCount: number } | null> {
  const assembled = await assembleSitemapUrls();

  if (format === "html") {
    if (shardIndex !== 0 || locale !== NO_LOCALE) return null;
    return {
      body: renderSitemapHtml(webUrl, assembled.urls),
      urlCount: assembled.urls.length,
    };
  }

  if (format === "json") {
    if (locale !== NO_LOCALE) return null;
    const page = shardUrls(assembled.urls)[shardIndex];
    if (!page) return null;
    return { body: renderSitemapJson(page, assembled.urls.length), urlCount: page.length };
  }

  const urls = byLocale(assembled.urls).get(locale);
  if (!urls) return null;
  const shard = shardUrls(urls)[shardIndex];
  // An index nobody has: a crawler guessing shard numbers gets a 404, which is
  // the correct answer and not an error.
  if (!shard) return null;
  return { body: renderSitemapXml(webUrl, shard), urlCount: shard.length };
}

/**
 * The index document referencing every XML shard (T47.4b AC1, AC7).
 *
 * Built from what is STORED, so it can never reference a shard that does not
 * exist — an index promising a file the server 404s is worse than no index,
 * because a crawler records the failure against the site.
 */
export async function getSitemapIndex(webUrl?: string): Promise<string> {
  const address = await addressFor(webUrl);
  let shards = await prisma.sitemapShard.findMany({
    where: { format: "xml" },
    select: { locale: true, shardIndex: true, builtAt: true },
    orderBy: [{ locale: "asc" }, { shardIndex: "asc" }],
  });

  // Nothing stored at all — a cold instance. Build once so the index is real
  // rather than empty; an empty index tells a crawler the site has no pages.
  if (shards.length === 0) {
    await regenerateSitemap(address);
    shards = await prisma.sitemapShard.findMany({
      where: { format: "xml" },
      select: { locale: true, shardIndex: true, builtAt: true },
      orderBy: [{ locale: "asc" }, { shardIndex: "asc" }],
    });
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
