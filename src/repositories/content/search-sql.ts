import { Prisma } from "../../generated/prisma/client.js";

/**
 * Shared full-text-search SQL building blocks (M17). The regconfig mapping lives
 * in the DB as `content_search_config(locale)` (see migration `add_entry_search`)
 * so the maintenance trigger and every read query resolve the SAME config — a
 * tsvector built with one config only matches a tsquery parsed with that config,
 * so a mismatch would silently return nothing.
 */

/** Name of the shared SQL helper that maps a locale to a text-search regconfig. */
export const SEARCH_CONFIG_FN = "content_search_config";

/**
 * The regconfig used for taxonomy terms — fixed `simple` (terms are
 * locale-agnostic). Must match the `terms_search_vector_update` trigger.
 */
export const TERM_SEARCH_CONFIG = "simple";

/**
 * Turn a raw user query into a **safe** `to_tsquery` string, or `null` when it
 * carries no searchable token (empty/whitespace/punctuation-only).
 *
 * - Bare words are AND-ed (`websearch`-like "all words" semantics).
 * - A quoted `"foo bar"` becomes an ordered phrase (`foo <-> bar`).
 * - The final bare word gets a `:*` prefix for as-you-type matching.
 *
 * Injection-safe: only `[\p{L}\p{N}]` tokens are extracted from the input; the
 * output contains solely those tokens plus the controlled operators `& <-> :*`,
 * and it is always passed as a **bound parameter** to `to_tsquery` (never
 * string-concatenated into SQL). Any tsquery metacharacters in the raw input are
 * dropped, so `to_tsquery` can neither error nor be abused.
 */
export function buildSearchQuery(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const groups: string[] = [];
  let lastWasBareWord = false;
  // A quoted phrase OR a bare word (Unicode letters/digits).
  const re = /"([^"]*)"|([\p{L}\p{N}]+)/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m[1] !== undefined) {
      const words = m[1].match(/[\p{L}\p{N}]+/gu);
      if (words && words.length > 0) {
        groups.push(words.join(" <-> "));
        lastWasBareWord = false;
      }
    } else if (m[2]) {
      groups.push(m[2]);
      lastWasBareWord = true;
    }
  }
  if (groups.length === 0) return null;
  if (lastWasBareWord) {
    groups[groups.length - 1] = `${groups[groups.length - 1]}:*`;
  }
  return groups.join(" & ");
}

/**
 * The `tsquery` SQL expression for a (validated) locale + a prepared tsquery
 * string — `to_tsquery(content_search_config(:locale), :tsquery)`. Both values
 * are bound parameters.
 */
export function tsQuerySql(locale: string, tsquery: string): Prisma.Sql {
  // The function name is a fixed identifier (not user input) → Prisma.raw; the
  // locale and tsquery string are bound parameters.
  return Prisma.sql`to_tsquery(${Prisma.raw(SEARCH_CONFIG_FN)}(${locale}), ${tsquery})`;
}

/**
 * A search of entries in several languages at once: the clause that matches and
 * the rank it orders by, over the columns of `entries` (`table.` in front where
 * the query joins). One branch for each language, for a vector is only matched
 * by a query parsed with its own language's configuration; each branch's query
 * is constant, so the GIN index serves them all.
 */
export function entrySearchSql(
  locales: readonly string[],
  tsquery: string,
  table?: string,
): { matches: Prisma.Sql; rank: Prisma.Sql } {
  if (locales.length === 0) {
    throw new Error("a full-text search names the languages it searches in");
  }
  const prefix = table === undefined ? "" : `${table}.`;
  const locale = Prisma.raw(`${prefix}locale`);
  const vector = Prisma.raw(`${prefix}search_vector`);
  const branches = locales.map((code) => ({ code, query: tsQuerySql(code, tsquery) }));
  const matches = branches.map(
    ({ code, query }) => Prisma.sql`(${locale} = ${code} AND ${vector} @@ ${query})`,
  );
  const ranks = branches.map(
    ({ code, query }) => Prisma.sql`WHEN ${locale} = ${code} THEN ts_rank(${vector}, ${query})`,
  );
  return {
    matches: Prisma.sql`(${Prisma.join(matches, " OR ")})`,
    rank: Prisma.sql`CASE ${Prisma.join(ranks, " ")} ELSE 0 END`,
  };
}

/** The `tsquery` SQL expression for taxonomy terms (fixed `simple` config). */
export function termTsQuerySql(tsquery: string): Prisma.Sql {
  return Prisma.sql`to_tsquery('${Prisma.raw(TERM_SEARCH_CONFIG)}', ${tsquery})`;
}
