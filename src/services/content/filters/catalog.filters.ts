import { Prisma } from "../../../generated/prisma/client.js";
import { intKeySql } from "../../../repositories/catalog/price-key.js";
import { unitOnOfferSql } from "../../../utils/unit-on-offer-sql.js";
import { isShortSearch, TRIGRAM_LENGTH } from "../../../utils/short-search.js";
import { BadRequestError } from "../../../utils/app-error.js";
import { defineFilter } from "./define.js";
import type { FilterDefinition } from "./types.js";

/**
 * The catalogue's filters and its facets (M44 T44.6b).
 *
 * Every predicate here is the one `product-query.repository.ts` already built —
 * moved, not rewritten. The behaviour that has to survive is asserted by
 * `test/integration/product-query.test.ts` passing UNMODIFIED, which is the
 * only evidence worth having that a migration of a working module went well.
 *
 * ## The facets moved WITH the filters, deliberately
 *
 * The old module kept `FACET_DIMENSIONS` beside `buildWhere` as a second list
 * of the same columns. Two lists of the same thing drift, and the direction
 * they drift in is a facet counting a column the filter does not filter on —
 * a count that is confidently wrong. Here a facet is a field on the filter it
 * belongs to, so the two cannot describe different columns.
 */

/** A value that must be a non-empty string. */
function requireString(raw: unknown, key: string): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new BadRequestError({ messageKey: "content.filter_value_scalar", params: { key } });
  }
  return raw;
}

/** A value that must be a finite whole number. */
function requireInt(raw: unknown, key: string): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) {
    throw new BadRequestError({ messageKey: "content.filter_value_scalar", params: { key } });
  }
  return Math.floor(n);
}

const STRING_SCHEMA = { type: "string", minLength: 1 } as const;
const INT_SCHEMA = { type: "integer", minimum: 0 } as const;
const BOOL_SCHEMA = { type: "boolean" } as const;

/**
 * A plain `data ->> key` equality, which is what two of the catalogue's filters
 * are. Written once rather than twice, so they cannot diverge in the small way
 * that matters — one of them forgetting to be a bind parameter.
 */
const JSON_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

function jsonEquals(
  key: string,
  label: string,
  jsonKey: string,
  index: FilterDefinition["index"],
  facetKey?: string,
): FilterDefinition {
  // The facet expression has to be a LITERAL fragment, not a bind parameter.
  // `SELECT data->>$1 ... GROUP BY data->>$2` is two different expressions to
  // Postgres however identical the values are, and it refuses the grouping —
  // which is exactly how this was found. `Prisma.raw` is safe here and only
  // here: `jsonKey` is a constant from this file, checked against a strict
  // pattern below, and never anything a caller sent.
  if (!JSON_KEY_PATTERN.test(jsonKey)) {
    throw new Error(`Filter "${key}" has a JSON key that is not a bare identifier: "${jsonKey}"`);
  }
  const expr = Prisma.raw(`data->>'${jsonKey}'`);
  return defineFilter({
    key,
    label,
    surfaces: ["catalog_list"],
    contentTypes: ["product"],
    public: true,
    index,
    schema: STRING_SCHEMA,
    parse: (raw) => ({ value: requireString(raw, key) }),
    toSql: (params) => Prisma.sql`data->>${jsonKey} = ${params.value}`,
    ...(facetKey ? { facet: { key: facetKey, expr, jsonKey } } : {}),
  });
}

/**
 * The product type's own choice fields, as filters (#1286).
 *
 * The catalogue used to name four of them in code — a colour, a material, a
 * condition and one former client's own attribute — so a shop with another
 * catalogue (a bookshop's author, a wine shop's region) had a filter for a
 * field it did not have and none for the fields it did. Now it is ONE filter
 * over whichever fields the product type declares `facet: true`, the shape the
 * content list's `fields` filter already has: the allow-list arrives in the
 * request's `fieldKeys`, never from module state (#933).
 *
 * `?attribute=color:black&attribute=color:brown&attribute=material:wool` is
 * black OR brown, AND wool. Repeated values of one key widen within it and
 * different keys narrow, which is how every faceted storefront reads a second
 * tick in the same box — Shopify's Storefront API documents the same rule for
 * its `filters`. It is not the registry's last-value rule, and does not need
 * to be: that rule is for a filter sent twice, and this is one filter whose
 * value is a list.
 *
 * A field that is also a variant option is read where a product sold by
 * variant keeps it, on its variants (`variantOptionsSql`).
 *
 * Unindexed, and bounded. No expression index exists for a key an operator
 * chose at runtime, and one per chosen field would be a migration per click.
 * The GIN index on `data` narrows the candidate set, and the bound is where a
 * catalogue needs indexes of its own rather than a filter that quietly
 * degrades — the same bound the four fixed dimensions carried.
 */
export const MAX_ATTRIBUTE_VALUES = 20;
const ATTRIBUTE = /^([a-z][a-z0-9_]*):(.+)$/s;

export const ATTRIBUTE_SCHEMA = {
  type: "array",
  maxItems: MAX_ATTRIBUTE_VALUES,
  items: { type: "string", pattern: "^[a-z][a-z0-9_]*:.+$", maxLength: 200 },
} as const;

/** `key:value` strings, grouped by key, each value once. Throws on a malformed one. */
function parseAttributes(raw: unknown): [string, string[]][] {
  const items = raw === undefined || raw === null ? [] : Array.isArray(raw) ? raw : [raw];
  if (items.length > MAX_ATTRIBUTE_VALUES) {
    throw new BadRequestError({ messageKey: "content.filter_too_many" });
  }
  const byKey = new Map<string, Set<string>>();
  for (const item of items) {
    const match = typeof item === "string" ? ATTRIBUTE.exec(item) : null;
    if (!match) throw new BadRequestError({ messageKey: "content.filter_attribute_malformed" });
    const values = byKey.get(match[1]!) ?? new Set<string>();
    values.add(match[2]!);
    byKey.set(match[1]!, values);
  }
  return [...byKey].map(([key, values]) => [key, [...values]]);
}

/** The most categories one request may name. */
export const MAX_CATEGORIES = 20;

export const CATEGORY_SCHEMA = {
  type: "array",
  maxItems: MAX_CATEGORIES,
  items: { type: "string", minLength: 1, maxLength: 200 },
} as const;

/** A product's variants on sale: its units that are options, and not retired. */
const LIVE_VARIANTS_OF_ENTRY = Prisma.sql`"product_units" AS unit
  WHERE unit."translation_group_id" = entries."translation_group_id"
    AND unit."retired_at" IS NULL AND NOT unit."is_implicit"`;

/**
 * The chosen values of the product type's variant options (M79 IDEA-79.1).
 *
 * A product sold by variant keeps an option's value on its variants, so it
 * matches when ONE variant on sale has every chosen option and is in stock:
 * size M and black is a black M that can be bought, not an M in one colour and
 * a black in another size. In stock, because this is the one place the card
 * cannot say it: the product's own availability is the best of its variants,
 * and reads `in_stock` while the size asked for is gone.
 *
 * A product without variants keeps the value in its own document, and matches
 * on it as it does on any other facet field. Its document is not read once it
 * has variants: what an operator left in the field would then answer for sizes
 * the product no longer has.
 */
function variantOptionsSql(axes: [string, string[]][]): Prisma.Sql {
  const each = (source: Prisma.Sql) =>
    Prisma.join(
      axes.map(([key, values]) => Prisma.sql`${source}->>${key} IN (${Prisma.join(values)})`),
      " AND ",
    );
  return Prisma.sql`(
    EXISTS (SELECT 1 FROM ${LIVE_VARIANTS_OF_ENTRY}
      AND ${unitOnOfferSql("unit")} AND ${each(Prisma.sql`unit."option_values"`)})
    OR (NOT EXISTS (SELECT 1 FROM ${LIVE_VARIANTS_OF_ENTRY}) AND ${each(Prisma.sql`data`)})
  )`;
}

export const catalogFilters: FilterDefinition[] = [
  jsonEquals("brand", "Brand", "brand", { kind: "index", name: "entries_brand_idx" }, "brand"),
  defineFilter({
    key: "attribute",
    label: "Product attribute",
    surfaces: ["catalog_list"],
    contentTypes: ["product"],
    public: true,
    index: {
      kind: "unindexed",
      reason:
        "a key the operator chose, so no expression index exists for it — the catalogue " +
        "migration created them for price, brand and availability only. The " +
        "`entries_data_gin_idx` containment index narrows the candidate set, and the bound " +
        "below is where this stops being good enough.",
      maxRows: 50_000,
    },
    schema: ATTRIBUTE_SCHEMA,
    parse: (raw) => ({ pairs: parseAttributes(raw) }),
    toSql: (params, context) => {
      const pairs = params.pairs as [string, string[]][];
      if (pairs.length === 0) return Prisma.sql`TRUE`;
      for (const [key] of pairs) {
        // 🔒 Only a field the product type offers as a facet, and the public
        // reader may read: anything else is refused as unknown, so a filter
        // cannot be an oracle for a field the response withholds.
        if (!context.fieldKeys.has(key)) {
          throw new BadRequestError({
            messageKey: "content.filter_unknown_field",
            params: { field: key },
          });
        }
      }
      const own = (source: Prisma.Sql, of: [string, string[]][]) =>
        of.map(([key, values]) => Prisma.sql`${source}->>${key} IN (${Prisma.join(values)})`);
      const axes = pairs.filter(([key]) => context.variantFieldKeys.has(key));
      const plain = pairs.filter(([key]) => !context.variantFieldKeys.has(key));
      return Prisma.join(
        [...own(Prisma.sql`data`, plain), ...(axes.length > 0 ? [variantOptionsSql(axes)] : [])],
        " AND ",
      );
    },
  }),
  jsonEquals(
    "availability",
    "Availability",
    "availability",
    { kind: "index", name: "entries_availability_idx" },
    "availability",
  ),

  defineFilter({
    key: "price_min",
    label: "Minimum price",
    surfaces: ["catalog_list"],
    contentTypes: ["product"],
    public: true,
    index: { kind: "index", name: "entries_price_cents_idx" },
    schema: INT_SCHEMA,
    parse: (raw) => ({ value: requireInt(raw, "price_min") }),
    toSql: (params) => Prisma.sql`${intKeySql("price_cents")} >= ${params.value}`,
  }),
  defineFilter({
    key: "price_max",
    label: "Maximum price",
    surfaces: ["catalog_list"],
    contentTypes: ["product"],
    public: true,
    index: { kind: "index", name: "entries_price_cents_idx" },
    schema: INT_SCHEMA,
    parse: (raw) => ({ value: requireInt(raw, "price_max") }),
    toSql: (params) => Prisma.sql`${intKeySql("price_cents")} <= ${params.value}`,
  }),
  defineFilter({
    key: "on_sale",
    label: "On sale",
    surfaces: ["catalog_list"],
    contentTypes: ["product"],
    public: true,
    // Declared INDEXED first, and the plan test refused it — which is the whole
    // point of T44.6c. `compare_at_cents > price_cents` compares two
    // expressions to each other, and no single-column index can serve that:
    // there is no constant to seek on. `entries_compare_at_cents_idx` exists
    // and would never have been used for this, so naming it would have been a
    // declaration that was true and useless.
    index: {
      kind: "unindexed",
      reason:
        "compares two JSON expressions to EACH OTHER rather than to a constant, so there is " +
        "nothing for a btree to seek on. Serving it properly needs an index on the difference, " +
        "which is a decision to take when a catalogue is large enough to need it rather than " +
        "one to guess now.",
      maxRows: 50_000,
    },
    schema: BOOL_SCHEMA,
    parse: (raw) => ({ value: raw === true || raw === "true" }),
    toSql: (params) =>
      params.value
        ? Prisma.sql`${intKeySql("compare_at_cents")} > ${intKeySql("price_cents")}`
        : Prisma.sql`TRUE`,
  }),
  defineFilter({
    key: "featured",
    label: "Featured",
    surfaces: ["catalog_list"],
    contentTypes: ["product"],
    public: true,
    index: {
      kind: "unindexed",
      reason:
        "a boolean over a JSON key, whose selectivity is by design low — a featured set is a " +
        "handful of products, so the planner is right to reach it through the GIN index and the " +
        "other predicates rather than through one of its own.",
      maxRows: 50_000,
    },
    schema: BOOL_SCHEMA,
    parse: (raw) => ({ value: raw === true || raw === "true" }),
    toSql: (params) =>
      params.value ? Prisma.sql`(data->>'featured')::boolean IS TRUE` : Prisma.sql`TRUE`,
  }),
  defineFilter({
    key: "search",
    label: "Search",
    surfaces: ["catalog_list"],
    contentTypes: ["product"],
    public: true,
    // A part of a word in the title, the reference or the tagline, compared
    // after `text_search_normalise` on both sides: Arabic and Persian letters
    // people type for one another, Persian and Arabic-Indic digits, marks,
    // spaces, ZWNJ and punctuation all fold, so "كيف" finds "کیف" and "۵۰۰"
    // finds "500". Punctuation folds away, so `%` and `_` are no wildcards. A
    // query that is nothing but punctuation matches nothing, as the places'
    // search does. Not the full-text search, which `?q` on the content list is.
    // The entry's side is `search_text`, a column Postgres keeps (#297): folding
    // it here cost 30 µs for every entry that matched.
    index: {
      kind: "index",
      name: "entries_search_text_stored_trgm_idx",
      shortValues: {
        isShort: (params) => isShortSearch(params.value as string),
        reason:
          `a query of fewer than ${TRIGRAM_LENGTH} letters or digits holds no trigram, and a ` +
          "trigram index asked for one reads every entry it holds. A two-letter word is a real " +
          "search, so it is answered rather than refused: by `strpos` over the same folded text, " +
          "which the planner cannot read off the index, bounded as the comparison it replaced was.",
        maxRows: 50_000,
      },
    },
    schema: STRING_SCHEMA,
    parse: (raw) => ({ value: requireString(raw, "search").trim() }),
    toSql: (params) =>
      isShortSearch(params.value as string)
        ? Prisma.sql`(text_search_normalise(${params.value}) <> '' AND strpos(search_text, text_search_normalise(${params.value})) > 0)`
        : Prisma.sql`(text_search_normalise(${params.value}) <> '' AND search_text LIKE '%' || text_search_normalise(${params.value}) || '%')`,
  }),
  defineFilter({
    key: "collection_id",
    label: "Collection",
    surfaces: ["catalog_list"],
    contentTypes: ["product"],
    public: true,
    // The subquery is answered by the reference edge's own index, not by one on
    // `entries` — named here because it is the index this predicate actually
    // relies on, which is the question the declaration asks.
    index: {
      kind: "unindexed",
      reason:
        "an `IN (SELECT from_entry_id FROM entry_references WHERE to_entry_id = ?)` — served by " +
        "`entry_references`' own index rather than by anything on `entries`, so there is no " +
        "index ON THIS TABLE to name. Declared honestly rather than pointed at an index that " +
        "would not be the one doing the work.",
      maxRows: 50_000,
    },
    schema: STRING_SCHEMA,
    parse: (raw) => ({ value: requireString(raw, "collection_id") }),
    toSql: (params) =>
      Prisma.sql`id IN (SELECT from_entry_id FROM entry_references WHERE to_entry_id = ${params.value})`,
  }),
  defineFilter({
    key: "category",
    label: "Category",
    surfaces: ["catalog_list"],
    contentTypes: ["product"],
    public: true,
    index: {
      kind: "unindexed",
      reason:
        "served by `entry_terms`' index on the term, not by one on `entries`: the terms are known " +
        "before the statement is built, so its cost grows with what the category holds rather " +
        "than with the table. The bound is therefore far above the others': a category is the " +
        "shop's main menu, and a large shop must still open one.",
      maxRows: 1_000_000,
    },
    schema: CATEGORY_SCHEMA,
    parse: (raw) => ({ slugs: Array.isArray(raw) ? raw : [raw] }),
    // The slugs are resolved by the caller (`category-tree.ts`), to the terms
    // and every live descendant. None of them live is no product, not every one.
    toSql: (_params, context) =>
      context.categoryTermIds && context.categoryTermIds.length > 0
        ? Prisma.sql`id IN (SELECT entry_id FROM entry_terms WHERE term_id = ANY(${[...context.categoryTermIds]}::text[]))`
        : Prisma.sql`FALSE`,
  }),
];
