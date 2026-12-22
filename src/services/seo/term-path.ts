import { Prisma } from "../../generated/prisma/client.js";
import {
  DEFAULT_TERM_PATH_PATTERN,
  TERM_PATH_PATTERN_KEY,
  termPathPatternProblem,
} from "../settings/term-path-setting.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";

/**
 * Where a taxonomy term's page lives on the storefront (F-625).
 *
 * Three places named it three ways: the sitemap `/taxonomies/{key}/{slug}`,
 * search `/{key}/{slug}`, the API `/taxonomies/{key}/terms/{slug}`. A term page
 * is the storefront's route, so the storefront's pattern is an instance
 * setting, and everything that links to a term builds the path here.
 *
 * `{slug}` is required; `{key}` (the vocabulary's key) is optional. There is
 * no `{locale}`: a term has no locale and the storefront mounts no locale
 * prefix, so a pattern that named one would have nothing to put there.
 */
export { TERM_PATH_PATTERN_KEY, DEFAULT_TERM_PATH_PATTERN, termPathPatternProblem };

/** The pattern in force: the instance's, or the default when it is unset or unusable. */
export async function getTermPathPattern(): Promise<string> {
  const stored = await resolveSettingValue(TERM_PATH_PATTERN_KEY, null);
  return typeof stored === "string" && termPathPatternProblem(stored) === null
    ? stored
    : DEFAULT_TERM_PATH_PATTERN;
}

/** One term's path under a pattern. */
export function termPathOf(pattern: string, taxonomyKey: string, slug: string): string {
  return pattern.replaceAll("{key}", taxonomyKey).replaceAll("{slug}", slug);
}

/**
 * The same, as an SQL expression, for search's `$queryRaw`. The pattern is a
 * bound parameter and the substitution is `replace()` in the database, so the
 * one definition is expressed twice in one file. `keyColumn` and `slugColumn`
 * are the query's own column references.
 */
export function termPathSql(
  pattern: string,
  keyColumn: Prisma.Sql,
  slugColumn: Prisma.Sql,
): Prisma.Sql {
  return Prisma.sql`replace(replace(${pattern}::text, '{key}', ${keyColumn}), '{slug}', ${slugColumn})`;
}
