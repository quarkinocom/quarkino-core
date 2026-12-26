import { termPathSql } from "../../services/seo/term-path.js";
import { PUBLIC_VIEWER, sqlFor } from "../../services/authz/visibility.js";
import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { tsQuerySql, termTsQuerySql } from "./search-sql.js";
import { CANONICAL_PATH_SQL } from "../../services/seo/canonical-url.js";

/**
 * Raw ranked queries for the unified public `/search` (M17). Two index-backed
 * FTS reads — searchable entries and active taxonomy terms — merged by
 * `ts_rank` into one paginated set, each row carrying a `ts_headline` snippet.
 *
 * Scope (enforced in SQL, never leaks):
 *  - entries: PUBLISHED, not soft-deleted, of a `searchable` content type, not
 *    `seo.noindex`, of the requested locale (so the config is constant → GIN
 *    index usable), optionally narrowed by content-type keys.
 *  - terms: active, of an active taxonomy.
 */

export interface SearchRow {
  kind: "entry" | "term";
  id: string;
  title: string;
  slug: string;
  /** Content-type key (entry) or taxonomy key (term). */
  ref: string;
  /**
   * Best-effort public path for the frontend (canonicalPath / `/slug`).
   *
   * The expression comes from `canonical-url.ts` since M65 T65.2, so this is
   * no longer a fifth hand-written copy of that rule — the SQL and the
   * TypeScript are one definition in one file, and a test drives a corpus
   * through both against a real database.
   */
  path: string;
  rank: number;
  snippet: string;
}

/** SQL predicate for eligible entries (published, searchable, non-noindex, locale). */
function entryWhere(
  locale: string,
  tsquery: string,
  typeKeys: string[] | null,
  readable: Prisma.Sql,
  storefront: string | null,
): Prisma.Sql {
  const clauses: Prisma.Sql[] = [
    Prisma.sql`e.deleted_at IS NULL`,
    Prisma.sql`e.status = 'PUBLISHED'`,
    Prisma.sql`e.locale = ${locale}`,
    Prisma.sql`ct.searchable = true`,
    Prisma.sql`coalesce((e.seo ->> 'noindex')::boolean, false) = false`,
    Prisma.sql`e.search_vector @@ ${tsQuerySql(locale, tsquery)}`,
    // AC2: public search is a public surface, so it sees unrestricted rows only.
    // Written through the shared rule so there is one definition of the word.
    sqlFor(PUBLIC_VIEWER, Prisma.raw(`e."visible_to_role_ids"`)),
    // 🔒 M48 T48.2b AC2. Search is one of the two surfaces the breakdown names
    // as where gated content leaks, and the reason is structural rather than
    // careless: this query is built from scratch, so it inherits NOTHING from
    // the read path's filtering. The clause is passed in and ANDed
    // unconditionally, on the `sqlFor` line above's reasoning — a caller who
    // has to decide whether to include it is a caller who can forget to.
    readable,
  ];
  if (typeKeys && typeKeys.length > 0) {
    clauses.push(Prisma.sql`ct.key IN (${Prisma.join(typeKeys)})`);
  }
  // #1106: a storefront sees its own shop's entries. Terms are not narrowed —
  // a taxonomy is shared by the whole instance (`scoped-tables.ts`).
  if (storefront) clauses.push(Prisma.sql`e.organization_id = ${storefront}`);
  return Prisma.join(clauses, " AND ");
}

/** SQL predicate for eligible terms (active term of an active taxonomy). */
function termWhere(tsquery: string): Prisma.Sql {
  return Prisma.sql`t.is_active = true AND tax.is_active = true AND t.search_vector @@ ${termTsQuerySql(tsquery)}`;
}

/**
 * Where `ts_headline` puts the start and the end of a match: two private-use
 * characters, never markup (F-058). The excerpt is the author's RAW text — a
 * `<script>` typed into a field is in it as written — so the caller escapes the
 * whole excerpt first and only then turns these two into `<mark>` and `</mark>`.
 * With `<mark>` as the selector itself the two could not be told apart.
 */
export const MATCH_START = "\uE000";
export const MATCH_END = "\uE001";

/**
 * The `ts_headline` snippet options — a single short fragment with the match
 * between {@link MATCH_START} and {@link MATCH_END}, safe against very large
 * documents.
 */
const HEADLINE_OPTS = `StartSel=${MATCH_START}, StopSel=${MATCH_END}, MaxWords=25, MinWords=8, MaxFragments=1`;

export async function searchEntriesAndTerms(params: {
  tsquery: string;
  locale: string;
  typeKeys: string[] | null;
  skip: number;
  take: number;
  /** What this reader may open, over `e`: the entitlement (M48 T48.2b AC2) and the dates (#336). */
  readable: Prisma.Sql;
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null;
  /**
   * Where a term page lives (F-625): the instance's pattern, from `term-path.ts`,
   * under a vocabulary's own `path_pattern` where it has one.
   */
  termPathPattern: string;
}): Promise<{ rows: SearchRow[]; total: number }> {
  const { tsquery, locale, typeKeys, skip, take } = params;
  const entryQ = tsQuerySql(locale, tsquery);
  const termQ = termTsQuerySql(tsquery);
  const ew = entryWhere(locale, tsquery, typeKeys, params.readable, params.storefront);
  const tw = termWhere(tsquery);

  // Entry snippet doc: title + the values of data the public may read + seo meta
  // description. 🔒 F-654: `content_public_search_data` is the function the
  // vector's trigger uses, so the excerpt and the match are drawn from the same
  // text, and neither from a field the public read withholds.
  const entryDoc = Prisma.sql`
    coalesce(e.title, '') || ' ' ||
    coalesce((SELECT string_agg(v, ' ') FROM jsonb_each_text(content_public_search_data(e.content_type_id, e.data)) AS d(k, v)), '') || ' ' ||
    coalesce(e.seo ->> 'metaDescription', '')`;
  const termDoc = Prisma.sql`coalesce(t.name, '') || ' ' || coalesce(t.description, '')`;

  const rows = await prisma.$queryRaw<SearchRow[]>(Prisma.sql`
    WITH ent AS (
      SELECT 'entry' AS kind, e.id, e.title, e.slug, ct.key AS ref,
             ${CANONICAL_PATH_SQL} AS path,
             ts_rank(e.search_vector, ${entryQ}) AS rank,
             ts_headline(content_search_config(e.locale), ${entryDoc}, ${entryQ}, ${HEADLINE_OPTS}) AS snippet
      FROM entries e JOIN content_types ct ON ct.id = e.content_type_id
      WHERE ${ew}
    ),
    trm AS (
      SELECT 'term' AS kind, t.id, t.name AS title, t.slug, tax.key AS ref,
             ${termPathSql(params.termPathPattern, Prisma.sql`tax.key`, Prisma.sql`t.slug`, Prisma.sql`tax.path_pattern`)} AS path,
             ts_rank(t.search_vector, ${termQ}) AS rank,
             ts_headline('simple', ${termDoc}, ${termQ}, ${HEADLINE_OPTS}) AS snippet
      FROM terms t JOIN taxonomies tax ON tax.id = t.taxonomy_id
      WHERE ${tw}
    )
    SELECT kind, id, title, slug, ref, path, rank, snippet
    FROM (SELECT * FROM ent UNION ALL SELECT * FROM trm) AS merged
    ORDER BY rank DESC, kind ASC, id ASC
    LIMIT ${take} OFFSET ${skip}
  `);

  const totals = await prisma.$queryRaw<{ total: number }[]>(Prisma.sql`
    SELECT (
      (SELECT COUNT(*) FROM entries e JOIN content_types ct ON ct.id = e.content_type_id WHERE ${ew})
      +
      (SELECT COUNT(*) FROM terms t JOIN taxonomies tax ON tax.id = t.taxonomy_id WHERE ${tw})
    )::int AS total
  `);

  return { rows, total: totals[0]?.total ?? 0 };
}
