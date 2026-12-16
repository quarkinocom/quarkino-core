/**
 * The two `robots.txt` setting keys, on their own.
 *
 * They lived in `sitemap.service.ts`, which `assemble.ts` therefore imported —
 * and `sitemap.service.ts` reads the store (#1139), which imports `assemble.ts`
 * back. A cycle between two modules that only exchange a string constant is not
 * a design; and it is not harmless either. Under a module double, the cycle is
 * what decides which copy of `assemble.ts` a module ends up bound to, so a test
 * that replaces the page size can silently be testing the unreplaced one.
 */

/** Paths robots.txt explicitly allows, beside the disallow list. */
export const ROBOTS_ALLOW_KEY = "robots_allow";

/**
 * Paths robots.txt disallows — and, because a disallowed path must not be
 * advertised either, the same list excludes URLs from every sitemap format.
 */
export const ROBOTS_DISALLOW_KEY = "robots_disallow";
