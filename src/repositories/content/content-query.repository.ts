import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { tsQuerySql } from "./search-sql.js";

/**
 * Raw query layer for the public content list's AND/OR field filtering plus the
 * optional taxonomy filter and full-text search. The `filterSql` is a
 * fully-parameterized predicate produced by content-filter.ts; `termGroups` are
 * term-id sets — a group is an OR (`term_id IN (...)`) and the groups are AND-ed
 * (so OR-mode passes a single union group, AND-mode passes one group per
 * requested term). Each group becomes an `EXISTS` over `entry_terms`.
 *
 * When `search` is set (M17), an FTS predicate (`search_vector @@ tsquery`) is
 * AND-ed in and results are ordered by `ts_rank` DESC (then the stable
 * tiebreakers). The search is **locale-scoped**: rows are restricted to the
 * given `locale` so the tsquery config (`content_search_config(locale)`) is
 * constant for the whole query — keeping the GIN index usable and matching each
 * row's vector, which was built with that same config.
 */
/**
 * The columns this branch can order by or filter on, and their SQL names
 * (M55 T55.6).
 *
 * `SEARCHABLE_COLUMNS` in `entry.repository.ts` is the precedent and the reason
 * is identical: written out rather than derived by a camel-to-snake conversion,
 * so a contract that grows an alias this branch cannot serve stops the request
 * naming the column instead of quietly ordering by something else. A silent
 * fallback here would mean "popular now in handbags" answered in slug order and
 * looking perfectly plausible.
 *
 * A column name reaching `ORDER BY` is interpolated, never bound — which is
 * exactly why it may only ever come from this table and never from the caller.
 * `publicEntryListContract` maps the caller's alias to the Prisma field; this
 * maps the Prisma field to the column; neither step accepts a string the client
 * chose.
 */
const PUBLIC_ENTRY_COLUMNS: Readonly<Record<string, string>> = {
  id: "id",
  // An internal reader's one-language narrowing (F-053); never a caller's sort.
  locale: "locale",
  sortOrder: "sort_order",
  createdAt: "created_at",
  publishedAt: "published_at",
  trendingScore: "trending_score",
};

function columnOf(field: string, what: string): Prisma.Sql {
  const column = PUBLIC_ENTRY_COLUMNS[field];
  if (!column) {
    throw new Error(
      `The public entry list cannot ${what} by "${field}". Add it to PUBLIC_ENTRY_COLUMNS, ` +
        `or the list would answer in an order — or a set — the caller did not ask for.`,
    );
  }
  return Prisma.raw(`"${column}"`);
}

/**
 * The contract's `where` as SQL clauses, for this branch (M55 T55.6).
 *
 * Two shapes only, because the public contract declares two dimensions: the
 * `ids`/`notIds` set every contract carries, and the `trendingScore IS NOT
 * NULL` narrowing that keeps unscored entries out of a trending ranking.
 * Anything else throws rather than being dropped — a predicate that vanishes
 * when the caller adds a term filter is the failure this function exists to
 * make impossible.
 */
function publicContractClauses(filter: Record<string, unknown>): Prisma.Sql[] {
  const out: Prisma.Sql[] = [];
  for (const [field, predicate] of Object.entries(filter)) {
    const column = columnOf(field, "filter");
    if (typeof predicate !== "object" || predicate === null || Array.isArray(predicate)) {
      throw new Error(
        `The public entry list cannot apply a "${typeof predicate}" predicate on "${field}".`,
      );
    }
    const unknown = Object.keys(predicate).filter((key) => !["in", "notIn", "not"].includes(key));
    if (unknown.length > 0) {
      throw new Error(
        `The public entry list cannot apply "${unknown.join(", ")}" on "${field}". Teach ` +
          `publicContractClauses the operator, or the list would answer a wider set than asked.`,
      );
    }
    const {
      in: included,
      notIn: excluded,
      not,
    } = predicate as { in?: string[]; notIn?: string[]; not?: unknown };
    if (included) out.push(Prisma.sql`${column} = ANY(${included})`);
    if (excluded) out.push(Prisma.sql`${column} <> ALL(${excluded})`);
    // The only `not` the contract's callers produce is `{ not: null }`, which is
    // "has a value". A `not` carrying anything else is refused above by the
    // operator check on its siblings and here by its own shape.
    if (not !== undefined) {
      if (not !== null) {
        throw new Error(`The public entry list can only apply "not: null" on "${field}".`);
      }
      out.push(Prisma.sql`${column} IS NOT NULL`);
    }
  }
  return out;
}

/** The contract's resolved sort as an `ORDER BY` list. */
function orderBySql(orderBy: readonly Record<string, "asc" | "desc">[]): Prisma.Sql {
  const parts = orderBy.flatMap((one) =>
    Object.entries(one).map(
      ([field, direction]) =>
        Prisma.sql`${columnOf(field, "order")} ${Prisma.raw(direction === "desc" ? "DESC" : "ASC")}`,
    ),
  );
  return Prisma.join(parts, ", ");
}

/**
 * The ORDER BY fragment that puts pins first.
 *
 * `pinned_order ASC NULLS LAST` — an unpinned row has a null order and sorts
 * after every pinned one. It is a plain column expression on purpose, so the
 * `(content_type_id, status, pinned_order, sort_order)` index serves it and so
 * the PANEL can express the identical rule through Prisma's `orderBy`. One rule
 * on both surfaces, agreeing by construction rather than by two
 * implementations happening to match (T44.4b AC2).
 *
 * ## Why the expiry is not in this expression
 *
 * It was, and it was wrong. A `CASE ... pinned_until > NOW()` is exact to the
 * millisecond in SQL and inexpressible in Prisma's `orderBy`, so it would have
 * given the storefront one ordering rule and the panel another — which is the
 * failure AC2 names. The expiry is enforced the way this codebase already
 * enforces "at time T this changes": a sweep on the content-schedule cadence,
 * exactly as `scheduledPublishAt` and `scheduledUnpublishAt` are. A pin can
 * therefore outlive its expiry by up to one sweep, identically on every
 * surface, which is the same guarantee a scheduled unpublish already gives.
 */
export const pinnedOrderSql = Prisma.sql`pinned_order ASC NULLS LAST`;

export async function findFilteredPublishedEntryIds(params: {
  contentTypeId: string;
  filterSql: Prisma.Sql | null;
  termGroups?: string[][];
  search?: { tsquery: string; locale: string };
  /**
   * Put live pins first (M44 T44.4b).
   *
   * A parameter rather than always-on, because a type that does not offer
   * pinning must order exactly as it did before this milestone — AC5 — and
   * "the column is null everywhere so it makes no difference" is an argument
   * that stops being true the first time somebody enables pinning on a
   * neighbouring type and wonders why an unrelated list moved.
   */
  pinnedFirst?: boolean;
  /**
   * The list contract's predicate (M55 T55.6), applied in BOTH branches for the
   * reason `entitlementSql` below takes both forms: a filter that stops applying
   * the moment the caller adds a search term is a list answering a wider set
   * than was asked for.
   */
  contractWhere?: Record<string, unknown>;
  /**
   * The storefront's organisation, or null for the whole instance (#1106). In
   * the query, for the entitlement's reason below: a narrowing applied to the
   * ids afterwards would leak through `total` and short the page.
   */
  storefront: string | null;
  /** The contract's resolved sort. Absent means this list's historical order. */
  orderBy?: readonly Record<string, "asc" | "desc">[];
  skip: number;
  take: number;
  /**
   * The reader's entitlement narrowing (M48 T48.2b).
   *
   * Raw SQL because this whole query is, and applied in the QUERY rather than
   * to the ids it returns: filtering after fetching leaks through the `total`
   * and through `LIMIT`/`OFFSET`, so a page could come back short for a reader
   * who is entitled to plenty.
   */
  entitlementSql?: Prisma.Sql;
}): Promise<{ ids: string[]; total: number }> {
  const clauses: Prisma.Sql[] = [
    Prisma.sql`content_type_id = ${params.contentTypeId} AND status = 'PUBLISHED' AND deleted_at IS NULL`,
    // 🔒 The public viewer's restriction, as `whereFor(PUBLIC_VIEWER)` states it
    // for the other branch: no entry restricted to a role, and no template. This
    // branch had neither, so a filter, a term, a search or a pinning type showed
    // a staff-only entry to anybody (F-053).
    Prisma.sql`cardinality(visible_to_role_ids) = 0 AND is_template = false`,
  ];
  if (params.filterSql) clauses.push(Prisma.sql`(${params.filterSql})`);
  for (const group of params.termGroups ?? []) {
    if (group.length === 0) continue;
    clauses.push(
      Prisma.sql`EXISTS (SELECT 1 FROM entry_terms et WHERE et.entry_id = entries.id AND et.term_id IN (${Prisma.join(group)}))`,
    );
  }

  // FTS: restrict to the searched locale (so the config is constant) and match.
  // The pinned block leads wherever the type enables it, and it leads even a
  // relevance sort: an editor who pinned something to the top of a listing
  // meant the top of the listing, not "unless somebody searches".
  const pinned = params.pinnedFirst ? Prisma.sql`${pinnedOrderSql},` : Prisma.empty;
  // The contract's order where the caller named one — which is also the only
  // way the pinned block is absent, since an explicit sort suppresses it.
  let orderBy = params.orderBy
    ? Prisma.sql`${pinned} ${orderBySql(params.orderBy)}`
    : Prisma.sql`${pinned} sort_order ASC, created_at ASC, id ASC`;
  if (params.search) {
    // Relevance and a named column are two answers to one question. The service
    // refuses the combination with a 400; reaching here with both would mean
    // one of them was about to be dropped in silence, so it throws instead.
    if (params.orderBy) {
      throw new Error("The public entry list cannot order by relevance AND by a column.");
    }
    const query = tsQuerySql(params.search.locale, params.search.tsquery);
    clauses.push(Prisma.sql`locale = ${params.search.locale} AND search_vector @@ ${query}`);
    // Relevance first, then the stable browse order as a deterministic tiebreak.
    orderBy = Prisma.sql`${pinned} ts_rank(search_vector, ${query}) DESC, sort_order ASC, created_at ASC, id ASC`;
  }
  if (params.contractWhere) clauses.push(...publicContractClauses(params.contractWhere));
  if (params.entitlementSql) clauses.push(params.entitlementSql);
  if (params.storefront) clauses.push(Prisma.sql`organization_id = ${params.storefront}`);
  const where = Prisma.join(clauses, " AND ");

  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM entries
    WHERE ${where}
    ORDER BY ${orderBy}
    LIMIT ${params.take} OFFSET ${params.skip}
  `);
  const totals = await prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
    SELECT COUNT(*)::int AS count FROM entries WHERE ${where}
  `);
  return { ids: rows.map((r) => r.id), total: totals[0]?.count ?? 0 };
}
