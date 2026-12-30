import { logger } from "../../../lib/logger.js";
import {
  resolveSettingValue,
  type OrganizationContext,
} from "../../settings/setting-resolution.js";
import { normalisePath } from "../url-path.js";
import { ROBOTS_DISALLOW_KEY } from "./robots-keys.js";
import { validateSitemapUrl } from "./define.js";
import { sitemapExclusion, type DisallowedPaths } from "./exclusion.js";
import { enabledSitemapContributors } from "./registry.js";
import { NO_LOCALE } from "./locale.js";
import { settingsOf, siteOf } from "./site.js";
import type { SitemapSite, SitemapUrl } from "./types.js";

/**
 * Turning contributors into the URL set both formats are built from
 * (M47 T47.4b, T47.4c).
 *
 * This function is the single place the site's public URL set is decided. Both
 * the XML and the HTML sitemap call it, which is what makes "the two can never
 * disagree" true rather than aspirational — and what `sitemap.test.ts` asserts
 * by comparing the two SETS rather than by trusting the claim.
 */

/**
 * The per-file URL limit from the sitemap protocol.
 *
 * 50,000 is the protocol's number, not ours. A file over it is rejected by
 * crawlers wholesale — not truncated — so exceeding it does not degrade the
 * sitemap, it discards it.
 */
export const MAX_URLS_PER_SHARD = 50_000;

export interface AssembledUrl extends SitemapUrl {
  /** Which contributor produced it, for the ops report. */
  contributor: string;
}

let assemblies = 0;

/**
 * How many times the content tree has been walked.
 *
 * The budget every sitemap surface is held to is "one indexed read of a stored
 * document; it never walks the content tree", and this is what lets a test
 * assert it as a NUMBER rather than as a duration — the same way the debounce
 * is asserted by counting rebuilds (#1139). A serving request must not move it.
 */
export function sitemapAssemblyCount(): number {
  return assemblies;
}

export interface AssemblyResult {
  urls: AssembledUrl[];
  /** How many each contributor produced, and how many of those were excluded. */
  perContributor: { key: string; produced: number; excluded: number; invalid: number }[];
  /** Excluded totals by reason, so an operator can see WHICH rule bit. */
  excludedByReason: Record<string, number>;
}

/** The site's `robots_disallow` list, read ONCE per generation. */
export async function disallowedPaths(
  organization: OrganizationContext | null = null,
): Promise<DisallowedPaths> {
  const row = await resolveSettingValue(ROBOTS_DISALLOW_KEY, organization);
  if (typeof row !== "string") return [];
  return row
    .split(/[\n,]+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * Ask every enabled contributor, apply the ONE exclusion, and de-duplicate.
 *
 * A broken contributor is dropped and REPORTED rather than thrown: one source
 * yielding nonsense must not take the whole sitemap down, because the sitemap
 * being absent is worse for the site than the sitemap being incomplete.
 */
export async function assembleSitemapUrls(
  disallowed?: DisallowedPaths,
  asked?: SitemapSite,
): Promise<AssemblyResult> {
  assemblies += 1;
  const site = asked ?? (await siteOf(null));
  const rules = disallowed ?? (await disallowedPaths(settingsOf(site)));
  const contributors = (await enabledSitemapContributors()).filter(
    (contributor) => site.organizationId === null || contributor.perSite === true,
  );

  const urls: AssembledUrl[] = [];
  const perContributor: AssemblyResult["perContributor"] = [];
  const excludedByReason: Record<string, number> = {};
  // De-duplicated by PATH: two contributors can legitimately reach the same
  // page, and listing it twice is a sitemap a crawler distrusts.
  const seen = new Set<string>();

  for (const contributor of contributors) {
    let produced: SitemapUrl[];
    try {
      produced = await contributor.urls(site);
    } catch (error) {
      logger.error(
        { err: error, contributor: contributor.key },
        "a sitemap contributor failed; the rest of the sitemap is still built",
      );
      perContributor.push({ key: contributor.key, produced: 0, excluded: 0, invalid: 0 });
      continue;
    }

    let excluded = 0;
    let invalid = 0;
    for (const url of produced) {
      const problem = validateSitemapUrl(url);
      if (problem) {
        invalid += 1;
        logger.warn(
          { contributor: contributor.key, problem },
          "sitemap contributor yielded a bad URL",
        );
        continue;
      }

      // The ONE predicate (D47.4). Both formats go through here, because both
      // formats go through this function.
      const verdict = sitemapExclusion(
        {
          path: url.path,
          // A contributor only yields what it considers published; the
          // predicate is what says so out loud, and what M48 will extend.
          published: true,
          noindex: url.noindex ?? false,
          // Carried through UNCHANGED, `undefined` included: `undefined` means
          // nothing has an opinion and is not the same as `false`.
          entitlementRestricted: url.entitlementRestricted,
        },
        rules,
      );
      if (verdict.excluded) {
        excluded += 1;
        if (verdict.reason) {
          excludedByReason[verdict.reason] = (excludedByReason[verdict.reason] ?? 0) + 1;
        }
        continue;
      }

      const path = normalisePath(url.path)!;
      if (seen.has(path)) continue;
      seen.add(path);
      urls.push({ ...url, path, contributor: contributor.key });
    }
    perContributor.push({ key: contributor.key, produced: produced.length, excluded, invalid });
  }

  // Stable order, so a rebuild that changed nothing produces a byte-identical
  // shard — which is what lets a crawler's `If-Modified-Since` mean something.
  urls.sort((a, b) => a.path.localeCompare(b.path));
  return { urls, perContributor, excludedByReason };
}

/**
 * Split the URL set into shards of at most `MAX_URLS_PER_SHARD`.
 *
 * Split AFTER sorting, so a URL stays in the same shard across rebuilds unless
 * the set around it actually changed — a shard whose contents shuffle on every
 * build makes every shard look modified to a crawler, every time.
 */
export function shardUrls<T>(urls: readonly T[], size = MAX_URLS_PER_SHARD): T[][] {
  if (urls.length === 0) return [[]];
  const shards: T[][] = [];
  for (let i = 0; i < urls.length; i += size) shards.push(urls.slice(i, i + size));
  return shards;
}

/** Group the assembled set by locale, for a per-locale index. */
export function byLocale(urls: readonly AssembledUrl[]): Map<string, AssembledUrl[]> {
  const out = new Map<string, AssembledUrl[]>();
  for (const url of urls) {
    // `site` for a URL with no locale — a static route belongs to the site
    // rather than to a language, and the marker ends up in a URL segment.
    const key = url.locale ?? NO_LOCALE;
    const list = out.get(key) ?? [];
    list.push(url);
    out.set(key, list);
  }
  return out;
}
