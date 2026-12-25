import { Prisma } from "../../generated/prisma/client.js";
import {
  DEFAULT_TERM_PATH_PATTERN,
  TERM_PATH_PATTERN_KEY,
  termPathPatternProblem,
  getTermPathPattern,
} from "../settings/term-path-setting.js";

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
export {
  TERM_PATH_PATTERN_KEY,
  DEFAULT_TERM_PATH_PATTERN,
  termPathPatternProblem,
  getTermPathPattern,
};

/**
 * The pattern a vocabulary's terms are addressed by: its own, where it has a
 * usable one, else the instance's. A write refuses an unusable one; a value
 * that became unusable since is dropped rather than published.
 */
export function vocabularyPattern(own: string | null | undefined, instance: string): string {
  return typeof own === "string" && termPathPatternProblem(own) === null ? own : instance;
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
  /**
   * The vocabulary's own pattern column, preferred where it is set. A write
   * refuses an unusable one (as for the setting), so the query trusts it.
   */
  ownPatternColumn?: Prisma.Sql,
): Prisma.Sql {
  const inForce = ownPatternColumn
    ? Prisma.sql`coalesce(${ownPatternColumn}, ${pattern}::text)`
    : Prisma.sql`${pattern}::text`;
  return Prisma.sql`replace(replace(${inForce}, '{key}', ${keyColumn}), '{slug}', ${slugColumn})`;
}
