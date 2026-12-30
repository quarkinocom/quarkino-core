import { prisma } from "../../../database/prisma.js";
import { composedMap } from "../../../modules/composed.js";
import {
  entriesContributor,
  staticRoutesContributor,
  taxonomyContributor,
} from "./contributors.js";
import { canonicalPathOf } from "../canonical-url.js";
import { patternPathOf } from "../composed-address.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { rowsOf } from "./site.js";
import type { SitemapContributor, SitemapSite } from "./types.js";

/**
 * The sitemap contributor registry (M47 T47.4a).
 *
 * Built exactly as the report and dashboard-widget registries are: each area
 * contributes through an explicit import — no filesystem scan, so the set is
 * deterministic and nothing loads by accident — and the guards run at module
 * load.
 *
 * ## Short links are deliberately NOT a contributor
 *
 * The breakdown lists "short-linked pages" among the sources. Implemented
 * literally, that would put `/s/<key>` in the sitemap — and a short link is a
 * 302 to somewhere else. Listing redirects in a sitemap is listing URLs that
 * are not pages: search engines discard them at best, and at worst treat the
 * short path and the real path as duplicate content competing with each other,
 * which costs the real page ranking it already had.
 *
 * The PAGES those links point at are already here, contributed by
 * `content.entries`, which is what the phrase must have meant. Canonical-URL
 * management across short links is IDEA-47.10 and is not in scope; if it is
 * ever taken, this is the note that explains why nothing was here.
 */
/**
 * Every contributor the core has, and what answers where nothing was composed.
 * Which ones an instance's sitemap asks is its modules' (M72 T72.3): content
 * contributes the three the core has.
 */
export const ALL_CONTRIBUTORS: readonly SitemapContributor[] = [
  staticRoutesContributor,
  entriesContributor,
  taxonomyContributor,
];

/**
 * Build the keyed registry.
 *
 * A duplicate key would silently make one of two contributors unreachable, and
 * which one depends on import order — the worst kind of bug to be told about at
 * run time (T47.4a AC2).
 */
function buildRegistry(
  contributors: readonly SitemapContributor[],
): Map<string, SitemapContributor> {
  const map = new Map<string, SitemapContributor>();
  for (const contributor of contributors) {
    if (map.has(contributor.key)) {
      throw new Error(`Duplicate sitemap contributor key registered: "${contributor.key}"`);
    }
    map.set(contributor.key, contributor);
  }
  return map;
}

const REGISTRY = composedMap("sitemap", ALL_CONTRIBUTORS, buildRegistry);

export function allSitemapContributors(): SitemapContributor[] {
  return [...REGISTRY.values()];
}

export function getSitemapContributor(key: string): SitemapContributor | undefined {
  return REGISTRY.get(key);
}

/** Test seam — run the duplicate guard over arbitrary contributors. */
export { buildRegistry as buildSitemapRegistryForTests };

/**
 * The contributors that are switched on right now.
 *
 * A contributor for a feature the instance has turned off must contribute
 * nothing rather than a page of 404s, so `enabled` is asked per generation
 * rather than at import.
 */
export async function enabledSitemapContributors(): Promise<SitemapContributor[]> {
  const contributors = allSitemapContributors();
  const flags = await Promise.all(
    contributors.map(async (c) => (c.enabled ? c.enabled() : Promise.resolve(true))),
  );
  return contributors.filter((_, i) => flags[i]);
}

/**
 * A publicly-addressable content type that NO contributor covers (T47.4a AC3).
 *
 * This is the anti-silence assertion, and it is the reason this is a registry
 * rather than a refactor. A registry somebody still has to remember to register
 * solves the paperwork and not the problem: the failure being fixed is that a
 * new routable content type is missing from the sitemap and NOTHING SAYS SO —
 * no error, no log, no 500. Just a section of the site search engines never
 * hear about, discovered months later by somebody wondering why it ranks badly.
 *
 * Today `content.entries` covers every routable type by construction, because
 * routability is data rather than code. This guard is what will notice if that
 * ever stops being true — for instance if somebody adds a type whose URLs are
 * composed differently and quietly narrows the entries query to exclude it.
 */
export async function routableTypesWithoutContributor(
  publishedPaths: ReadonlySet<string>,
  site: SitemapSite = { organizationId: null, elsewhere: [] },
): Promise<string[]> {
  // One sample published entry per routable type. If the assembled sitemap does
  // not contain even that one URL, nothing is covering the type.
  const routable = await prisma.contentType.findMany({
    where: { isRoutable: true, isActive: true },
    select: {
      key: true,
      config: true,
      entries: {
        // One the document would list: a gated sample is absent on purpose, and
        // its type would be reported uncovered (#336).
        where: {
          ...rowsOf(site),
          status: "PUBLISHED",
          deletedAt: null,
          visibleToRoleIds: { isEmpty: true },
          requiresEntitlement: null,
          earlyAccessUntil: null,
        },
        select: { slug: true, seo: true },
        take: 1,
      },
    },
  });

  const missing: string[] = [];
  for (const type of routable) {
    const sample = type.entries[0];
    // A routable type with NOTHING published is not a gap — there is nothing to
    // publish yet, and reporting it would train an operator to ignore this.
    if (!sample) continue;
    // The sample's address as the entries contributor states it under the
    // type's path pattern, or this guard would report a covered type missing.
    // Read from the type's own config: no other row is read for it.
    const path = entryPathOf(sample.slug, sample.seo, patternPathOf(type, sample.slug));
    if (path && !publishedPaths.has(path)) missing.push(type.key);
  }
  return missing;
}

/**
 * The same path rule the entries contributor uses, so the guard asks the same
 * question — and since M65 T65.2 that is true because both call one function
 * rather than because both files say so.
 */
function entryPathOf(slug: string, seo: unknown, composedPath: string | null): string | null {
  return canonicalPathOf({ slug, seo: seo as Prisma.JsonValue, composedPath });
}
