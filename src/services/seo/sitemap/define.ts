import { CHANGE_FREQUENCIES, type SitemapContributor, type SitemapUrl } from "./types.js";

/**
 * The sitemap-contributor factory (M47 T47.4a) — `defineReport`'s sibling.
 *
 * Every guard here throws at MODULE LOAD, which is the whole point of the
 * pattern: a contributor whose key is malformed or whose source is missing is a
 * developer mistake, and a developer mistake should stop the process starting
 * rather than reach a crawler as a silently absent section of the site.
 *
 * "Silently" is the operative word. A broken sitemap contributor produces no
 * error, no 500 and no log line — it produces a site that ranks slightly worse
 * for reasons nobody can trace, months later.
 */

/** The same dotted snake_case the report and widget registries enforce. */
const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

/** Validate and freeze one contributor. */
export function defineSitemapContributor(def: SitemapContributor): SitemapContributor {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Sitemap contributor key must be dotted snake_case: "${def.key}"`);
  }
  if (!def.label.trim()) {
    throw new Error(`Sitemap contributor "${def.key}" needs a label.`);
  }
  if (!def.group.trim()) {
    throw new Error(
      `Sitemap contributor "${def.key}" needs a group — it is what the HTML sitemap files ` +
        `its URLs under, and an ungrouped section is a wall of links.`,
    );
  }
  if (typeof def.urls !== "function") {
    throw new Error(
      `Sitemap contributor "${def.key}" declares no source of URLs, so it would contribute ` +
        `nothing forever without anything failing.`,
    );
  }
  return Object.freeze(def);
}

/**
 * Check what a contributor actually yielded.
 *
 * Called on every generation rather than only in tests: a contributor is CODE
 * somebody else wrote, and a bad value from it would otherwise reach the
 * document. The bad ones are dropped and reported rather than thrown, because
 * one broken contributor must not take the whole sitemap down.
 */
export function validateSitemapUrl(url: SitemapUrl): string | null {
  if (typeof url.path !== "string" || !url.path.startsWith("/")) {
    return `path must be a path on this site, got ${JSON.stringify(url.path)}`;
  }
  if (!CHANGE_FREQUENCIES.includes(url.changeFrequency)) {
    return `unknown changeFrequency ${JSON.stringify(url.changeFrequency)}`;
  }
  if (typeof url.priority !== "number" || url.priority < 0 || url.priority > 1) {
    return `priority must be between 0 and 1, got ${String(url.priority)}`;
  }
  return null;
}
