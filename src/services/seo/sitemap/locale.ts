/**
 * The locale marker for URLs that belong to the SITE rather than to a language
 * (M47 T47.4b).
 *
 * `site` rather than `*`, because the value ends up in a URL path segment —
 * `/seo/sitemap-site-0.xml` — and a wildcard character in a route parameter is
 * asking a router for trouble it does not need to have.
 *
 * In its own module because both `assemble.ts` and `shards.ts` need it and
 * `shards` already imports `assemble`: putting it in either would make the
 * dependency a cycle.
 */
export const NO_LOCALE = "site";
