/**
 * Where the sitemap's own documents live — the ONE module that says so (#950).
 *
 * ## The defect this file comes from
 *
 * Three places named these paths and two conventions were in use. The routes
 * served `/seo/sitemap.xml` and `/seo/sitemap-{locale}-{n}.xml`, the index's
 * `<loc>` entries agreed, and `robots.txt` advertised `/sitemap.xml` — without
 * the prefix, so **the one document a crawler is pointed at answered 404**. The
 * shards it would have led to were fine, the index was fine, every part looked
 * healthy, and the sitemap was worthless.
 *
 * That is the shape worth naming: a path is a contract between a producer and a
 * consumer that are never in the same file, so nothing typechecks it and no
 * unit test can see it. The only defences are one definition and a test that
 * FOLLOWS the advertisement instead of asserting a string — see
 * `test/integration/sitemap.test.ts`.
 *
 * `test/endpoint/_meta/sitemap-path-convention.test.ts` holds the first half:
 * these literals may appear in this module and nowhere else.
 */

/** The prefix these documents are registered under. */
export const SITEMAP_ROUTE_PREFIX = "/seo";

/** The index route, relative to the prefix — what `fastify.get` is given. */
export const SITEMAP_INDEX_ROUTE = "/sitemap.xml";

/** One shard's route, relative to the prefix. */
export const SITEMAP_SHARD_ROUTE = "/sitemap-:locale-:index.xml";

/** The human-readable sitemap's route, relative to the prefix. */
export const SITEMAP_HTML_ROUTE = "/sitemap.html";

/** The public path of the plain page, where it is SERVED (F-622). */
export function sitemapHtmlPath(): string {
  return `${SITEMAP_ROUTE_PREFIX}${SITEMAP_HTML_ROUTE}`;
}

/** The public path of the sitemap index, as a crawler must ask for it. */
export function sitemapIndexPath(): string {
  return `${SITEMAP_ROUTE_PREFIX}${SITEMAP_INDEX_ROUTE}`;
}

/** The public path of one XML shard, as the index must advertise it. */
export function sitemapShardPath(locale: string, shardIndex: number): string {
  return `${SITEMAP_ROUTE_PREFIX}/sitemap-${locale}-${shardIndex}.xml`;
}

/** An absolute URL for one of these paths on a given origin, trailing slashes trimmed. */
export function sitemapUrlOn(origin: string, path: string): string {
  return `${origin.replace(/\/+$/, "")}${path}`;
}
