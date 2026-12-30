import { resolveSettingValues, type OrganizationContext } from "../settings/setting-resolution.js";
import { sitemapIndexPath, sitemapUrlOn } from "./sitemap/paths.js";

/**
 * Sitemap + robots **data** for the storefront to render as `sitemap.xml` /
 * `robots.txt`. The sitemap lists every published, routable, non-`noindex`
 * entry; robots comes from settings with safe defaults.
 */

import { MAX_URLS_PER_SHARD } from "./sitemap/assemble.js";
import { NO_LOCALE } from "./sitemap/locale.js";
import type { SitemapJsonPage } from "./sitemap/render.js";
import { ROBOTS_ALLOW_KEY, ROBOTS_DISALLOW_KEY } from "./sitemap/robots-keys.js";
import { getSitemapShard } from "./sitemap/shards.js";

export interface SitemapUrl {
  loc: string;
  lastmod: string | null;
}

export interface SitemapData {
  urls: SitemapUrl[];
  /** Every URL the site publishes, across all pages. */
  total: number;
  page: number;
  pageSize: number;
}

/**
 * The sitemap DATA the storefront reads — one stored page of it (#1139).
 *
 * It goes through the same assembly and the same exclusion predicate as the XML
 * and the HTML (D47.4, M47 T47.4a): three formats, one answer to "what does
 * this site publish". Since #1139 it reads the same STORE as well, rather than
 * assembling per request — 594 ms p95, growing with the site.
 *
 * ## What that costs, and what it buys
 *
 * - It is as fresh as the XML and no fresher: a publish reaches all three
 *   through one debounced regeneration, within 30 s (`REGENERATION_DEBOUNCE_MS`).
 *   It used to be live, and it was the only surface that was.
 * - It is **paged** at the protocol's own 50,000, not at a caller's page size.
 *   This is the data a storefront renders its own `sitemap.xml` from, and a
 *   file over the cap is rejected wholesale rather than truncated
 *   (https://www.sitemaps.org/protocol.html). A site under the cap — every site
 *   today — gets its whole set on page 1, exactly as before.
 * - The stored page holds PATHS. The base is joined here, so changing the
 *   instance's storefront address needs no rebuild.
 */
export async function buildSitemap(
  webUrl: string,
  page = 1,
  organizationId: string | null = null,
): Promise<SitemapData> {
  const stored = await getSitemapShard("json", NO_LOCALE, page - 1, webUrl, organizationId);
  // Past the last page. An empty page that still states the total is the answer
  // a client paging to the end expects, and it costs one more stored read
  // rather than a walk — `getSitemapShard` refuses to build for a format that
  // already has pages.
  const first = stored ?? (await getSitemapShard("json", NO_LOCALE, 0, webUrl, organizationId));
  const body: SitemapJsonPage = first
    ? (JSON.parse(first.body) as SitemapJsonPage)
    : { total: 0, urls: [] };
  const base = webUrl.replace(/\/+$/, "");
  return {
    urls: (stored ? body.urls : []).map((url) => ({
      loc: `${base}${url.path}`,
      lastmod: url.lastmod,
    })),
    total: body.total,
    page,
    pageSize: MAX_URLS_PER_SHARD,
  };
}

export { ROBOTS_ALLOW_KEY, ROBOTS_DISALLOW_KEY } from "./sitemap/robots-keys.js";

/** Paths kept out of the index by default when no setting overrides them. */
const DEFAULT_DISALLOW = ["/admin", "/me", "/checkout", "/cart", "/orders"];

/** Splits a newline/comma-separated setting into a clean path list. */
function parsePaths(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return [
    ...new Set(
      raw
        .split(/[\n,]+/)
        .map((p) => p.trim())
        .filter(Boolean),
    ),
  ];
}

export interface RobotsData {
  rules: { userAgent: string; allow: string[]; disallow: string[] }[];
  sitemapUrl: string;
}

export async function buildRobots(
  webUrl: string,
  organization: OrganizationContext | null = null,
): Promise<RobotsData> {
  // The storefront's own rules, and the instance's where it set none.
  const values = await resolveSettingValues([ROBOTS_ALLOW_KEY, ROBOTS_DISALLOW_KEY], organization);
  const disallow = values.get(ROBOTS_DISALLOW_KEY);
  const disallowList = disallow != null ? parsePaths(disallow) : DEFAULT_DISALLOW;
  return {
    rules: [
      { userAgent: "*", allow: parsePaths(values.get(ROBOTS_ALLOW_KEY)), disallow: disallowList },
    ],
    // 🔴 `/sitemap.xml` here and `/seo/sitemap.xml` on the route was #950: the
    // one document a crawler is pointed at answered 404 while every part of the
    // sitemap looked healthy.
    sitemapUrl: sitemapUrlOn(webUrl, sitemapIndexPath()),
  };
}
