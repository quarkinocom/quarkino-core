import { normalisePath } from "../url-path.js";

/**
 * The ONE rule about what may not be published (M47 T47.4b, decision D47.4).
 *
 * ## Why this is a single function and not a filter in each format
 *
 * A sitemap that lists a restricted URL DISCLOSES it. Naming a members-only
 * page tells everyone it exists, tells them roughly what it is from its slug,
 * and hands a crawler a target list — and it does that permanently, because the
 * sitemap is fetched and cached by people we do not control.
 *
 * Two filters that agree today are two filters that drift, and the one that
 * drifts is the one nobody reads. So there is one predicate, both formats call
 * it, and `sitemap.test.ts` proves it by driving ONE corpus through BOTH formats
 * and asserting the restricted URL is absent from each. A second implementation
 * fails that test by existing.
 *
 * ## The M48 seam
 *
 * Entitlement-restricted content is M48 T48.2 and has not landed. The hook
 * EXISTS and returns nothing, rather than being absent: an absent hook is one
 * M48 has to remember to add, and forgetting it is the disclosure this file is
 * about. When M48 lands it fills `entitlementRestricted` and every caller —
 * both formats, the index, the HTML page — inherits the exclusion without
 * knowing it happened.
 */

/** Why a URL is not published. Recorded so the ops report can say which rule bit. */
export type ExclusionReason =
  "unpublished" | "noindex" | "entitlement" | "robots_disallow" | "not_a_path";

/** What the predicate needs to know about one candidate URL. */
export interface ExclusionCandidate {
  path: string;
  /** False for anything not in a published state. */
  published: boolean;
  /** The entry's own `seo.noindex`, when it has one. */
  noindex?: boolean;
  /**
   * Whether reaching this needs an entitlement (M48 T48.2).
   *
   * Supplied by the contributor. Undefined means "nothing has an opinion",
   * which is the current state everywhere — NOT "it is public", which is why
   * the parameter is optional and the check is `=== true`.
   */
  entitlementRestricted?: boolean;
}

export interface ExclusionVerdict {
  excluded: boolean;
  reason: ExclusionReason | null;
}

/**
 * Paths an instance keeps out of the index through `robots_disallow`.
 *
 * Passed in rather than read here, so the predicate stays pure and one settings
 * read serves a whole generation instead of one per URL.
 */
export type DisallowedPaths = readonly string[];

/**
 * Decide whether a URL may appear in ANY sitemap.
 *
 * Pure, synchronous and total: every caller gets the same answer, and the
 * answer carries WHY so an operator asking "where did my page go" gets a
 * response better than "it is not there".
 */
export function sitemapExclusion(
  candidate: ExclusionCandidate,
  disallowed: DisallowedPaths = [],
): ExclusionVerdict {
  const path = normalisePath(candidate.path);
  // Not a path on this site at all. A contributor yielding one is a bug, and
  // publishing it would put somebody else's URL in our sitemap.
  if (!path) return { excluded: true, reason: "not_a_path" };

  if (!candidate.published) return { excluded: true, reason: "unpublished" };
  if (candidate.noindex === true) return { excluded: true, reason: "noindex" };
  // `=== true`, never truthiness: `undefined` means nothing has an opinion yet,
  // and the difference matters until M48 lands.
  if (candidate.entitlementRestricted === true) return { excluded: true, reason: "entitlement" };

  // Telling crawlers not to visit a path and then listing it in the sitemap is
  // the site contradicting itself, and the sitemap is the half they believe.
  for (const rule of disallowed) {
    const prefix = normalisePath(rule);
    if (!prefix) continue;
    if (path === prefix || path.startsWith(`${prefix}/`)) {
      return { excluded: true, reason: "robots_disallow" };
    }
  }

  return { excluded: false, reason: null };
}

/** The convenience form, for callers that only need the yes/no. */
export function isExcludedFromSitemap(
  candidate: ExclusionCandidate,
  disallowed: DisallowedPaths = [],
): boolean {
  return sitemapExclusion(candidate, disallowed).excluded;
}
