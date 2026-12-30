/**
 * What a sitemap contributor is (M47 T47.4a).
 *
 * The generator currently knows its sources directly, which means adding a
 * publicly-addressable thing means editing it — and forgetting is SILENT,
 * because nothing fails. A missing content type is simply a section of the site
 * that search engines never hear about, and nobody finds out from the code.
 *
 * A registry fixes half of that. The other half is `registry.ts`'s guard, which
 * detects a publicly-addressable content type that has no contributor —
 * because a registry somebody still has to remember to register is a registry
 * that solves the paperwork and not the problem.
 */

/** How often a URL is expected to change. The sitemap protocol's vocabulary. */
export const CHANGE_FREQUENCIES = [
  "always",
  "hourly",
  "daily",
  "weekly",
  "monthly",
  "yearly",
  "never",
] as const;

export type ChangeFrequency = (typeof CHANGE_FREQUENCIES)[number];

/** Whose sitemap is being built. */
export interface SitemapSite {
  /** The organisation whose storefront it is; null for the instance's, served without a key. */
  readonly organizationId: string | null;
  /**
   * For the instance's: the organisations that have an address of their own. What
   * belongs to them is listed there, because the protocol wants every URL of a
   * sitemap on its own host (https://www.sitemaps.org/protocol.html).
   */
  readonly elsewhere: readonly string[];
}

/** One URL, as a contributor yields it. */
export interface SitemapUrl {
  /** The path on this site, always beginning with `/`. Absolute URLs are refused. */
  path: string;
  /** When the thing behind it last changed, or null when nothing knows. */
  lastModified: Date | null;
  /**
   * Per-URL rather than per-source, as the precedent's `map_links` has it.
   *
   * A contributor knows things a default cannot: a product listing changes
   * daily and an about page changes yearly, and they come from the same
   * contributor in some instances.
   */
  changeFrequency: ChangeFrequency;
  /** 0.0–1.0. Relative importance WITHIN this site; crawlers ignore it across sites. */
  priority: number;
  /** The locale this URL is in, or null when the instance is single-locale. */
  locale?: string | null;
  /**
   * Sister URLs in other locales, keyed by locale (T47.4b AC2).
   *
   * Emitted as `xhtml:link rel="alternate"` entries. A locale with no sister
   * contributes NOTHING here rather than a guessed path — a broken alternate
   * link is worse than an absent one, because a crawler follows it.
   */
  alternates?: Readonly<Record<string, string>>;
  /**
   * The thing's own `noindex`, when it has one.
   *
   * Passed to the exclusion predicate rather than filtered here, deliberately:
   * a contributor that did its own filtering would be a second place where
   * "may this be published" is decided, which is exactly what D47.4 forbids.
   */
  noindex?: boolean;
  /**
   * Whether reaching this needs an entitlement.
   *
   * Today this carries per-entry ROLE restriction, which is the entitlement
   * this codebase already has. M48 T48.2 adds its own and it flows through the
   * same field to the same predicate.
   */
  entitlementRestricted?: boolean;
  /** A human label, used only by the HTML sitemap. Falls back to the path. */
  title?: string | null;
  /** The group the HTML sitemap files it under. */
  group?: string | null;
}

/**
 * A source of public URLs.
 *
 * Deliberately a FUNCTION returning everything rather than a stream: the
 * materialiser (D47.1) builds shards from the whole set, and a contributor that
 * could only be walked once would make re-sharding impossible. Contributors are
 * expected to be bounded by what the site actually publishes — which is the
 * same bound the sitemap itself has.
 */
export interface SitemapContributor {
  /** Stable, dotted snake_case. Appears in the ops report and in shard names. */
  readonly key: string;
  /** What an operator sees. */
  readonly label: string;
  /**
   * Switched off by an instance that does not publish this kind of thing.
   *
   * A function rather than a boolean, so it can ask the feature flags: a
   * contributor for a feature the instance has turned off must contribute
   * nothing rather than 404 URLs.
   */
  readonly enabled?: () => Promise<boolean>;
  /** The group the HTML sitemap files this contributor's URLs under by default. */
  readonly group: string;
  /**
   * Whether `urls` narrows to the site it is handed. A source that does not say
   * so is asked for the instance's sitemap alone: listed for an organisation it
   * was never narrowed to, it would print another one's addresses there.
   */
  readonly perSite?: boolean;
  /** Every public URL this source has on this site. */
  readonly urls: (site: SitemapSite) => Promise<SitemapUrl[]>;
}
