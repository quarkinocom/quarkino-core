import { PUBLIC_VIEWER, sqlFor } from "../../services/authz/visibility.js";
import { prisma } from "../../database/prisma.js";
import { intKeySql } from "./price-key.js";
import { unitOnOfferSql } from "../../utils/unit-on-offer-sql.js";
import { Prisma } from "../../generated/prisma/client.js";
import {
  assertWithinBounds,
  compileFilters,
  facetsFor,
} from "../../services/content/filters/registry.js";
import { isShortSearch } from "../../utils/short-search.js";

/**
 * A part of a word in a title, folded on both sides by `text_search_normalise`
 * as the grid's `search` is, so Persian and Arabic letters, digits, marks,
 * spaces and ZWNJ fold alike. The title alone: a word deep in a product's text
 * makes a poor suggestion. It is the first part of `search_text`, up to its "|",
 * so nothing is folded here but the query (#297). A title that holds a "|" of
 * its own is folded as it was: most databases strip the sign with the other
 * punctuation, and one with an ICU locale keeps it. The whole text is asked
 * first, because that is what the trigram index holds. A query of fewer than
 * three letters holds no trigram, so it is answered by `strpos`, as the grid's
 * short search is.
 */
function titleSearchSql(query: string): Prisma.Sql {
  const value = query.trim();
  const title = Prisma.sql`(CASE WHEN strpos(title, '|') = 0 THEN split_part(search_text, '|', 1) ELSE text_search_normalise(title) END)`;
  return isShortSearch(value)
    ? Prisma.sql`(text_search_normalise(${value}) <> '' AND strpos(${title}, text_search_normalise(${value})) > 0)`
    : Prisma.sql`(text_search_normalise(${value}) <> '' AND search_text LIKE '%' || text_search_normalise(${value}) || '%' AND ${title} LIKE '%' || text_search_normalise(${value}) || '%')`;
}

/**
 * The catalog query layer. Products are entries of the `product` content type;
 * their filterable/sortable attributes are top-level keys in `entries.data`
 * (indexed by the catalog_indexes migration). All SQL is parameterized via
 * `Prisma.sql` — filter *values* are bind parameters and the sort/dimension
 * fragments are fixed, whitelisted `Prisma.Sql` (never string-concatenated user
 * input), so this is injection-safe.
 */

export type ProductSort =
  "newest" | "price_asc" | "price_desc" | "featured" | "best_selling" | "popular";

export interface ProductQueryFilters {
  brand?: string;
  /** `key:value`, repeatable: the product type's own facet fields (#1286). */
  attribute?: readonly string[] | string;
  availability?: string;
  /** Term slugs: the products under any of them, or under a descendant (#64). */
  category?: readonly string[] | string;
  /** The live terms `category` covers, resolved by the caller; absent means none. */
  categoryTermIds?: readonly string[];
  collectionId?: string;
  priceMin?: number;
  priceMax?: number;
  onSale?: boolean;
  featured?: boolean;
  search?: string;
  /**
   * The keys `attribute` may name: the product type's facet fields the public
   * reader may read (`catalogFacetKeys`). Resolved by the caller, because it is
   * a read of the product type and this layer builds SQL; absent means none.
   */
  facetFieldKeys?: ReadonlySet<string>;
  /**
   * Those of `facetFieldKeys` that are variant options (M79 IDEA-79.1): a
   * product sold by variant is filtered and counted by its variants for these.
   */
  variantFieldKeys?: ReadonlySet<string>;
  /**
   * What this reader may open (`EntryReaderGate.sql("entries")`): the entitlement
   * (M48 T48.2b) and the date rules (#336). Absent for a caller with no reader.
   */
  readable?: Prisma.Sql;
  /**
   * The storefront's organisation, or null for the whole instance (#1106).
   * In the filters rather than beside them for the entitlement's reason: the
   * listing and its facet counts must narrow to the same shop.
   */
  storefront?: string | null;
  /**
   * The language a product is shown in: the instance's default, which its page
   * looks a slug up in. Each translation is a row of its own, so without it one
   * product is a card and a count per language, and every card but one opens a
   * 404 (#356). Left out for a list of ids, which name the rows themselves.
   */
  locale?: string;
}

export interface ProductQueryParams extends ProductQueryFilters {
  sort?: ProductSort;
  /**
   * These products only, in this order (a saved list, a hand-picked row). The
   * reader's narrowing still applies: an id it may not see, or that names no
   * published product, is absent rather than refused, as on every list.
   */
  ids?: readonly string[];
  /** The products in stock before the rest, each part in `sort`'s order. */
  inStockFirst?: boolean;
  /**
   * Skip the `COUNT(*)` (and answer `total: null`): for a caller that shows a
   * few rows and no count, such as the search box, which would otherwise pay a
   * second scan of every match on each keystroke.
   */
  withoutTotal?: boolean;
  /**
   * A part of a word in the product's TITLE alone, folded as `search` folds:
   * what the search box suggests from. Not a query parameter. Bounded as
   * `search` is, and read off the same index.
   */
  titleSearch?: string;
  skip?: number;
  take?: number;
}

/**
 * The reader's entitlement narrowing (M48 T48.2b).
 *
 * Threaded through `ProductQueryFilters` so it reaches BOTH the listing and the
 * facet counts. A facet that counted restricted products would tell an
 * anonymous visitor exactly how many members-only pieces exist, and under which
 * brand — the listing being empty is not the whole disclosure.
 */

export interface ProductRow {
  id: string;
  slug: string;
  title: string;
  data: Record<string, unknown>;
}

export interface FacetBucket {
  value: string;
  count: number;
}

const PRODUCT_TYPE = Prisma.sql`content_type_id = (SELECT id FROM content_types WHERE key = 'product')`;

/**
 * The filter values, as the registry's keys (M44 T44.6b).
 *
 * The camelCase names on `ProductQueryFilters` are the API's, and the registry
 * keys are snake_case like every other key in this codebase. Mapping them here
 * rather than renaming the interface keeps the endpoint's query string exactly
 * what it was — the migration had to be invisible from outside, and its
 * evidence is `product-query.test.ts` passing unmodified.
 */
function requestedFilters(f: ProductQueryFilters): Record<string, unknown> {
  return {
    brand: f.brand,
    attribute: f.attribute,
    availability: f.availability,
    price_min: f.priceMin,
    price_max: f.priceMax,
    // Only a TRUE toggle is a constraint. `onSale=false` is a facet nobody
    // applied, not "show me what is not on sale" — which is the composition
    // rule the registry documents, applied here rather than restated.
    ...(f.onSale ? { on_sale: true } : {}),
    ...(f.featured ? { featured: true } : {}),
    search: f.search?.trim() ? f.search.trim() : undefined,
    collection_id: f.collectionId,
    category: f.category,
  };
}

/**
 * The catalogue's WHERE, composed FROM THE REGISTRY.
 *
 * The three structural clauses stay here because they are not filters — they
 * are what makes this the product catalogue rather than a query over every
 * entry, and a caller can neither supply nor remove them.
 */
/**
 * How many rows the planner thinks `entries` holds.
 *
 * `pg_class.reltuples` — the estimate `ANALYZE` maintains — rather than a
 * `COUNT(*)`. A bound that cost a full count on every filtered request would be
 * more expensive than the unindexed filter it exists to bound, which is the
 * shape of guard that gets deleted six months later for being slow.
 *
 * Cached for a minute: the number decides a refusal threshold, not a result, so
 * a stale estimate can only mean the bound moves a minute late.
 */
let rowEstimate = { value: 0, at: 0 };
const ROW_ESTIMATE_TTL_MS = 60_000;

async function estimatedEntryRows(): Promise<number> {
  const now = Date.now();
  if (now - rowEstimate.at < ROW_ESTIMATE_TTL_MS) return rowEstimate.value;
  const rows = await prisma.$queryRaw<{ estimate: number }[]>(
    Prisma.sql`SELECT GREATEST(reltuples, 0)::int AS estimate FROM pg_class WHERE relname = 'entries'`,
  );
  rowEstimate = { value: rows[0]?.estimate ?? 0, at: now };
  return rowEstimate.value;
}

/** Test seam — drop the cached estimate so a test can move the threshold. */
export function resetEntryRowEstimateForTests(): void {
  rowEstimate = { value: 0, at: 0 };
}

function buildWhere(f: ProductQueryFilters): Prisma.Sql {
  const conds: Prisma.Sql[] = [
    PRODUCT_TYPE,
    Prisma.sql`status = 'PUBLISHED'`,
    Prisma.sql`deleted_at IS NULL`,
    // As every public list: no piece restricted to a role, and no template. The
    // product's own page refused both while the grid named them (#336).
    Prisma.sql`is_template = false`,
    sqlFor(PUBLIC_VIEWER),
  ];
  // 🔒 M48 T48.2b. In `buildWhere` rather than at either call site, so the
  // listing and the facet counts cannot disagree about what this reader may
  // see — a facet is a count of the same rows, and gating one but not the
  // other reports the existence of what the listing hid.
  if (f.readable) conds.push(f.readable);
  if (f.storefront) conds.push(Prisma.sql`organization_id = ${f.storefront}`);
  if (f.locale) conds.push(Prisma.sql`locale = ${f.locale}`);
  const filters = compileFilters(requestedFilters(f), {
    surface: "catalog_list",
    contentTypeKey: "product",
    // The product type's facet fields, which `attribute` may name and nothing
    // else reads (#1286). Empty when the caller resolved none, which refuses
    // every attribute as unknown: the fail-closed direction.
    fieldKeys: f.facetFieldKeys ?? new Set<string>(),
    variantFieldKeys: f.variantFieldKeys ?? new Set<string>(),
    categoryTermIds: f.categoryTermIds ?? [],
  });
  if (filters) conds.push(filters);
  return Prisma.join(conds, " AND ");
}

/**
 * Each order is the column list of an index on the listing's predicate (#11),
 * so the first page is read off the index instead of ranking every document:
 * `entries_published_listing_idx`, `_price_asc_idx`, `_price_desc_idx`,
 * `_featured_idx`, `_best_selling_idx` and `_popular_idx`. An expression here must stay the same expression tree as the
 * one in `20260922110000_entries_published_listing_index`, or the planner
 * cannot match it and quietly goes back to sorting — `catalog-sort-plan.test.ts`
 * is what notices.
 *
 * The featured key is a `CASE`, not a `::boolean` cast, because it is indexed
 * and a cast in an index expression runs on every write the predicate admits:
 * any published entry of any type whose `featured` is not a boolean would stop
 * saving. The two strings a BOOLEAN field stores map to themselves; anything
 * else is NULL and sorts last, where a malformed value used to be a 500.
 */
const SORTS: Record<ProductSort, Prisma.Sql> = {
  newest: Prisma.sql`published_at DESC NULLS LAST, id DESC`,
  // The same total key the price indexes are built on (#1130, `price-key.ts`).
  price_asc: Prisma.sql`${intKeySql("price_cents")} ASC NULLS LAST, id ASC`,
  price_desc: Prisma.sql`${intKeySql("price_cents")} DESC NULLS LAST, id DESC`,
  featured: Prisma.sql`(CASE data->>'featured' WHEN 'true' THEN true WHEN 'false' THEN false END) DESC NULLS LAST, published_at DESC NULLS LAST, id DESC`,
  // Worked out by the worker (`product-ranking.service.ts`, #65), never here. Each
  // ends in the newest order, so equal products keep one place across pages.
  best_selling: Prisma.sql`units_sold DESC, published_at DESC NULLS LAST, id DESC`,
  popular: Prisma.sql`favourite_count DESC, rating_hundredths DESC NULLS LAST, published_at DESC NULLS LAST, id DESC`,
};

/**
 * In stock first (`?inStockFirst=true`): the product's own `availability`, the
 * one its card shows, `in_stock` before anything else, then the sort. A `CASE`
 * that is never null, so a product with no availability sorts with the rest
 * rather than first or last by accident.
 *
 * No index of its own, deliberately. Each sort's index cannot serve this key
 * ahead of it, so the page is a top-N sort of the matching rows: the cost #11
 * measured before those indexes (about 21 ms on 2 000 products), paid only by
 * the reader who asks. An index per sort with this key in front is four more
 * on `entries`, written on every product save; `catalog-sort-plan.test.ts`
 * says which plan this gets, so the day it is the slow request the evidence
 * is there.
 */
const IN_STOCK_FIRST = Prisma.sql`(CASE data->>'availability' WHEN 'in_stock' THEN 0 ELSE 1 END)`;

export async function queryProducts(
  params: ProductQueryParams,
): Promise<{ rows: ProductRow[]; total: number | null }> {
  // An unindexed filter is bounded by the size of the surface it runs on
  // (T44.6c AC3). Checked before the query rather than after the timeout.
  // A title search is bounded as the grid's `search` is: the same short-query
  // rule, over the same surface.
  assertWithinBounds(
    requestedFilters(
      params.titleSearch !== undefined ? { ...params, search: params.titleSearch } : params,
    ),
    await estimatedEntryRows(),
  );
  const base =
    params.titleSearch !== undefined
      ? Prisma.sql`${buildWhere(params)} AND ${titleSearchSql(params.titleSearch)}`
      : buildWhere(params);
  const where = params.ids ? Prisma.sql`${base} AND id IN (${Prisma.join([...params.ids])})` : base;
  // The order the ids were given in, when they were. `id` breaks no tie, as
  // each id is listed once; the set is at most a page, read off the primary key.
  const orderBy = params.ids
    ? Prisma.sql`array_position(${[...params.ids]}::text[], id)`
    : params.inStockFirst
      ? Prisma.sql`${IN_STOCK_FIRST} ASC, ${SORTS[params.sort ?? "newest"]}`
      : SORTS[params.sort ?? "newest"];
  const take = params.take ?? 24;
  const skip = params.skip ?? 0;

  const rows = await prisma.$queryRaw<ProductRow[]>(Prisma.sql`
    SELECT id, slug, title, data
    FROM entries
    WHERE ${where}
    ORDER BY ${orderBy}
    LIMIT ${take} OFFSET ${skip}
  `);
  if (params.withoutTotal) return { rows, total: null };
  const totals = await prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
    SELECT COUNT(*)::int AS count FROM entries WHERE ${where}
  `);
  return { rows, total: totals[0]?.count ?? 0 };
}

/**
 * The facet dimensions, read from the FILTERS that declare them (M44 T44.6b).
 *
 * There is no second list. The old module kept `FACET_DIMENSIONS` beside
 * `buildWhere`, which is two descriptions of the same columns and drifts in the
 * direction that produces a count nobody can reconcile with the list it
 * describes. Now a facet is a field on its filter.
 *
 * The expressions are still FIXED `Prisma.Sql` fragments from a closed
 * registry — never user input — so they remain safe to interpolate into
 * SELECT/GROUP BY.
 */
function facetDimensions(
  attributeKeys: readonly string[],
): { label: string; expr?: Prisma.Sql; jsonKey?: string }[] {
  return [
    ...facetsFor({ surface: "catalog_list", contentTypeKey: "product" }).map((facet) => ({
      label: facet.key,
      expr: facet.expr,
      ...(facet.jsonKey ? { jsonKey: facet.jsonKey } : {}),
    })),
    // The product type's facet fields (#1286): a top-level key each, so they
    // join the same one-parse scan as the registry's.
    ...attributeKeys.map((key) => ({ label: attributeDimension(key), jsonKey: key })),
  ];
}

/**
 * A product's variants on sale, for the row `of` names: the predicate the
 * `attribute` filter matches a variant option on (`variantOptionsSql`), written
 * again here because the counts are this layer's. F4 of
 * `test/endpoint/public/product-variants.test.ts` holds the two to each other:
 * every count is the list's total for that value.
 */
const liveVariantsOf = (of: Prisma.Sql) => Prisma.sql`"product_units" AS unit
  WHERE unit."translation_group_id" = ${of}.translation_group_id
    AND unit."retired_at" IS NULL AND NOT unit."is_implicit"`;

/**
 * What a variant must have to be one the request's `attribute` chose: every
 * chosen value of a variant option. `TRUE` where none was chosen. The filter
 * has already refused a malformed `attribute` by the time this is read, in the
 * same statement's WHERE.
 */
function chosenVariantSql(f: ProductQueryFilters): Prisma.Sql {
  const items =
    f.attribute === undefined ? [] : typeof f.attribute === "string" ? [f.attribute] : f.attribute;
  const byKey = new Map<string, Set<string>>();
  for (const item of items) {
    const at = item.indexOf(":");
    const key = item.slice(0, at);
    if (at < 1 || !f.variantFieldKeys?.has(key)) continue;
    byKey.set(key, (byKey.get(key) ?? new Set()).add(item.slice(at + 1)));
  }
  if (byKey.size === 0) return Prisma.sql`TRUE`;
  return Prisma.join(
    [...byKey].map(
      ([key, values]) => Prisma.sql`unit."option_values"->>${key} IN (${Prisma.join([...values])})`,
    ),
    " AND ",
  );
}

/**
 * The dimension an attribute's counts are returned under. Prefixed, so a field
 * an operator names `brand` cannot land in the registry's `brand` counts.
 */
export const attributeDimension = (key: string) => `attribute:${key}`;

/** A JSON key safe to write as a quoted identifier: the registry's own pattern. */
const FACET_JSON_KEY = /^[a-z][a-z0-9_]*$/;

/**
 * Distinct values + counts per filter dimension, over the current filter set.
 *
 * ## One scan, one parse per document (#1138)
 *
 * This was one `GROUP BY` per dimension: six queries, one after another, each
 * reading every matching product document again. At #1134's volume (2 006
 * products, documents large enough to be TOASTed) each took about 40 ms, and
 * the endpoint's p95 was 578 ms against tier 1's 50.
 *
 * Now the documents are read once. `jsonb_to_record` parses each one a single
 * time into the columns the facets read, and a `VALUES` row per dimension turns
 * each document into its (dimension, value) pairs, grouped in one pass.
 * Measured on the same data: 29 ms for all six. Writing the six `data->>'…'`
 * expressions into that `VALUES` instead measured 114 ms, because each `->>`
 * detoasts the document again; that is why the registry carries `jsonKey`.
 *
 * A facet whose expression is not a plain top-level read has no `jsonKey`,
 * and its own expression is used in the same scan.
 */
export async function facetProducts(
  filters: ProductQueryFilters,
  /** The product type's facet fields to count, under {@link attributeDimension}. */
  attributeKeys: readonly string[] = [],
): Promise<Record<string, FacetBucket[]>> {
  const dimensions = facetDimensions(attributeKeys);
  const out: Record<string, FacetBucket[]> = {};
  for (const { label } of dimensions) out[label] = [];
  if (dimensions.length === 0) return out;

  const jsonKeys = [...new Set(dimensions.flatMap((d) => (d.jsonKey ? [d.jsonKey] : [])))];
  for (const key of jsonKeys) {
    if (!FACET_JSON_KEY.test(key)) throw new Error(`Facet JSON key is not an identifier: ${key}`);
  }
  const record = jsonKeys.length
    ? Prisma.sql`CROSS JOIN LATERAL jsonb_to_record(e.data) AS r(${Prisma.raw(
        jsonKeys.map((key) => `"${key}" text`).join(", "),
      )})`
    : Prisma.empty;
  // A variant option (M79 IDEA-79.1) is counted where the filter reads it: on
  // the document of a product without variants, and for a product sold by
  // variant on each value a variant in stock has, once per product.
  const axes = attributeKeys.filter((key) => filters.variantFieldKeys?.has(key));
  const isAxis = (d: { jsonKey?: string; label: string }) =>
    d.jsonKey !== undefined &&
    axes.includes(d.jsonKey) &&
    d.label === attributeDimension(d.jsonKey);
  const pairs = Prisma.join(
    dimensions.map((d) =>
      d.jsonKey
        ? isAxis(d)
          ? Prisma.sql`(${d.label}::text, CASE WHEN e.by_variant THEN NULL ELSE r.${Prisma.raw(`"${d.jsonKey}"`)} END)`
          : Prisma.sql`(${d.label}::text, r.${Prisma.raw(`"${d.jsonKey}"`)})`
        : Prisma.sql`(${d.label}::text, ${d.expr!})`,
    ),
    ", ",
  );
  // With no axis the scan is the one #1138 measured, byte for byte.
  const source =
    axes.length === 0
      ? Prisma.sql`SELECT data FROM entries WHERE ${buildWhere(filters)}`
      : Prisma.sql`SELECT data, translation_group_id,
          EXISTS (SELECT 1 FROM ${liveVariantsOf(Prisma.sql`entries`)}) AS by_variant
        FROM entries WHERE ${buildWhere(filters)}`;
  // The variants the list matched the product on, so a count is the list's
  // total for that value: every chosen option, on one variant.
  const ofVariants = (): Prisma.Sql => {
    const chosen = chosenVariantSql(filters);
    return Prisma.join(
      axes.map(
        (key) => Prisma.sql`UNION ALL
          SELECT DISTINCT ${attributeDimension(key)}::text, unit."option_values"->>${key}
          FROM ${liveVariantsOf(Prisma.sql`e`)} AND ${unitOnOfferSql("unit")} AND ${chosen}`,
      ),
      " ",
    );
  };

  const rows = await prisma.$queryRaw<(FacetBucket & { dimension: string })[]>(Prisma.sql`
    SELECT f.dimension, f.value, COUNT(*)::int AS count
    FROM (${source}) e
    ${record}
    CROSS JOIN LATERAL (VALUES ${pairs} ${axes.length > 0 ? ofVariants() : Prisma.empty}) AS f(dimension, value)
    WHERE f.value IS NOT NULL
    GROUP BY f.dimension, f.value
    ORDER BY f.dimension, count DESC, f.value ASC
  `);
  for (const { dimension, value, count } of rows) out[dimension]?.push({ value, count });
  return out;
}

/**
 * How many of the matching products each collection holds: the collections
 * their REFERENCE fields point at, counted once per product. That is the
 * `total` the list answers for `collectionId=<that collection>` beside the same
 * filters, since that filter follows the same edge. Only a published collection
 * of the shop being read; its title and slug are the caller's to resolve.
 */
export async function facetCollections(filters: ProductQueryFilters): Promise<FacetBucket[]> {
  return prisma.$queryRaw<FacetBucket[]>(Prisma.sql`
    SELECT c.id AS value, COUNT(DISTINCT er.from_entry_id)::int AS count
    FROM entry_references er
    JOIN entries c ON c.id = er.to_entry_id
    WHERE er.from_entry_id IN (SELECT id FROM entries WHERE ${buildWhere(filters)})
      AND c.content_type_id = (SELECT id FROM content_types WHERE key = 'collection')
      AND c.status = 'PUBLISHED' AND c.deleted_at IS NULL
      ${filters.storefront ? Prisma.sql`AND c.organization_id = ${filters.storefront}` : Prisma.empty}
    GROUP BY c.id
    ORDER BY count DESC, c.id ASC
  `);
}

/**
 * How many of the matching products each category holds, its descendants'
 * included and each product once: the `total` the list answers for
 * `category=<that term>` beside the same filters (#64). `covers` is what each
 * category is made of, as (category, term) pairs, the category itself among them.
 */
export async function facetCategories(
  filters: ProductQueryFilters,
  covers: readonly { categoryId: string; termId: string }[],
): Promise<Map<string, number>> {
  if (covers.length === 0) return new Map();
  const rows = await prisma.$queryRaw<FacetBucket[]>(Prisma.sql`
    SELECT cover.category_id AS value, COUNT(DISTINCT et.entry_id)::int AS count
    FROM unnest(
      ${covers.map((c) => c.categoryId)}::text[], ${covers.map((c) => c.termId)}::text[]
    ) AS cover(category_id, term_id)
    JOIN entry_terms et ON et.term_id = cover.term_id
    WHERE et.entry_id IN (SELECT id FROM entries WHERE ${buildWhere(filters)})
    GROUP BY cover.category_id
  `);
  return new Map(rows.map((row) => [row.value, row.count]));
}

export interface SuggestedEntry {
  id: string;
  slug: string;
  title: string;
}

/** The kinds of entry the search box names beside the products. */
const SUGGESTED_TYPES = {
  collection: Prisma.sql`'collection'`,
  brand: Prisma.sql`'brand'`,
} as const;

/**
 * The published collections, or brands, whose TITLE holds the query, folded as
 * the product suggestions are ({@link titleSearchSql}).
 *
 * Only one every visitor may read: not restricted to a role, not behind an
 * entitlement, not waiting for its window (#336), not a template. A members-only collection is absent for
 * everybody rather than a suggestion that leads a guest to a refusal, the
 * fail-closed direction for a box anyone can type into.
 */
export async function suggestEntriesByTitle(
  typeKey: keyof typeof SUGGESTED_TYPES,
  query: string,
  limit: number,
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null,
  /** A guest's gate over `entries`: its entitlement and its dates. */
  readableByAnybody: Prisma.Sql,
  /** The language their pages look a slug up in, as the products' (#356). */
  locale: string,
): Promise<SuggestedEntry[]> {
  if (!query.trim()) return [];
  // The search is tested on this type's rows alone. Left to the planner, it may
  // read a trigram index whose matches are mostly PRODUCTS, thousands for a
  // word every product holds, against a shop's few collections. Materialised,
  // the type's rows are read first, off their own index. A shop has tens of
  // collections and brands, not thousands.
  return prisma.$queryRaw<SuggestedEntry[]>(Prisma.sql`
    WITH visible AS MATERIALIZED (
      SELECT id, slug, title, search_text
      FROM entries
      WHERE content_type_id = (SELECT id FROM content_types WHERE key = ${SUGGESTED_TYPES[typeKey]})
        AND status = 'PUBLISHED'
        AND deleted_at IS NULL
        AND is_template = false
        AND locale = ${locale}
        AND ${sqlFor(PUBLIC_VIEWER)}
        AND ${readableByAnybody}
        ${storefront ? Prisma.sql`AND organization_id = ${storefront}` : Prisma.empty}
    )
    SELECT id, slug, title
    FROM visible
    WHERE ${titleSearchSql(query)}
    ORDER BY title ASC, id ASC
    LIMIT ${limit}
  `);
}

/** How many products match: the list's own `total` for the same filters. */
export async function countProducts(filters: ProductQueryFilters): Promise<number> {
  const rows = await prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
    SELECT COUNT(*)::int AS count FROM entries WHERE ${buildWhere(filters)}
  `);
  return rows[0]?.count ?? 0;
}
