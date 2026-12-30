import {
  attributeDimension,
  countProducts,
  facetCategories,
  facetCollections,
  facetProducts,
  queryProducts,
  type ProductQueryFilters,
  type ProductRow,
  type ProductSort,
} from "../../repositories/catalog/product-query.repository.js";
import {
  categoryNames,
  categoryTree,
  termsUnder,
} from "../../modules/content/public/categories.js";
import { entryReaderGate, type EntryReaderGate } from "../../modules/content/public/readers.js";
import { findPublishedEntrySummaries } from "../../repositories/content/entry.repository.js";
import { cachedFacets } from "../../lib/cache/catalog-facets-cache.js";
import { parseIdSet } from "../../utils/list-query.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { BadRequestError } from "../../utils/app-error.js";
import { PRODUCT_TYPE_KEY } from "./product-type-key.js";
import { catalogFacetFields, catalogFacetKeys, facetKeysOf } from "./facet-fields.js";

/**
 * Validates a raw catalog query, runs it, and (for facets) enriches the brand
 * dimension with brand names. The repository keeps the SQL injection-safe; this
 * layer normalizes/whitelists the inputs.
 */

const SORTS: ProductSort[] = [
  "newest",
  "price_asc",
  "price_desc",
  "featured",
  "best_selling",
  "popular",
];
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 24;

export interface ProductSearchInput extends ProductQueryFilters {
  sort?: string;
  /** Comma-separated product ids: these, in the order given (`parseIdSet`). The list only. */
  ids?: string;
  /** The products in stock before the rest, each part in the sort's order. The list only. */
  inStockFirst?: boolean;
  /** How the facets count: `default`, or `disjunctive` (see {@link FacetMode}). The facets only. */
  facetMode?: string;
  page?: number;
  pageSize?: number;
}

/**
 * How a facet group is counted.
 *
 * `default`: every count is over the products every filter matches, as the
 * facets always were. `disjunctive`: each group's counts ignore that group's
 * own filter and keep every other one, so ticking Black leaves Blue's count
 * where it was instead of dropping it to the products that are both, which is
 * the count a multi-select filter panel shows (Algolia's disjunctive faceting,
 * Elasticsearch's post_filter with per-facet filters). Opt-in, so a client
 * reading the counts as they were is not told something else.
 */
export type FacetMode = "default" | "disjunctive";
export const FACET_MODES: readonly FacetMode[] = ["default", "disjunctive"];

export interface ProductSearchResult {
  rows: ProductRow[];
  /** Null only when the caller asked for no count (`withoutTotal`). */
  total: number | null;
  page: number;
  pageSize: number;
}

export interface FacetOption {
  value: string;
  label?: string;
  count: number;
}

function normalizeSort(sort: string | undefined): ProductSort {
  return sort && (SORTS as string[]).includes(sort) ? (sort as ProductSort) : "newest";
}

/**
 * `attribute` as one canonical list: a single value as a list of one, and the
 * order a client happened to send dropped, so the same filter is the same
 * facets cache entry. What the strings SAY is the filter's to judge.
 */
function canonicalAttributes(raw: ProductSearchInput["attribute"]): string[] | undefined {
  if (raw === undefined) return undefined;
  const items: readonly unknown[] = typeof raw === "string" ? [raw] : raw;
  return items.every((item): item is string => typeof item === "string")
    ? [...new Set(items)].sort()
    : (items as string[]);
}

/** `category` as one canonical list, so the same categories are one cache entry. */
function canonicalCategories(raw: ProductSearchInput["category"]): string[] | undefined {
  return raw === undefined ? undefined : [...new Set([raw].flat())].sort();
}

/** Pull just the filter fields out of the raw input (drops sort/paging). */
function pickFilters(input: ProductSearchInput): ProductQueryFilters {
  return {
    brand: input.brand,
    attribute: canonicalAttributes(input.attribute),
    availability: input.availability,
    category: canonicalCategories(input.category),
    collectionId: input.collectionId,
    priceMin: input.priceMin,
    priceMax: input.priceMax,
    onSale: input.onSale,
    featured: input.featured,
    search: input.search,
  };
}

export async function searchProducts(
  input: ProductSearchInput,
  /**
   * Who is browsing (M48 T48.2b). A restricted product is ABSENT from the
   * catalogue rather than shown and refused at the door, one outside its dates or
   * bought into at another shop included (#336).
   */
  userId: string | null = null,
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null = null,
  /**
   * Not query parameters: a caller that shows no count skips the `COUNT(*)`,
   * and the search box matches the title alone (`titleSearch`).
   */
  options: { withoutTotal?: boolean; titleSearch?: string } = {},
): Promise<ProductSearchResult> {
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Math.floor(input.pageSize ?? DEFAULT_PAGE_SIZE)),
  );
  const ids = parseIdSet(input.ids, "ids");
  // The ids set the order, so a sort beside them would be ignored: refused, as
  // a filter the caller asked for and did not get is.
  for (const [param, given] of [
    ["sort", input.sort !== undefined],
    ["inStockFirst", input.inStockFirst === true],
  ] as const) {
    if (ids && given) {
      throw new BadRequestError({
        messageKey: "content.filter_ids_take_no_sort",
        params: { param },
      });
    }
  }
  const reader = await entryReaderGate(userId);
  const filters = pickFilters(input);
  const { rows, total } = await queryProducts({
    ...(ids ? { ids } : { locale: await getDefaultLocale() }),
    ...filters,
    // Read only when an attribute is asked for: the plain listing is the
    // storefront's busiest request, and without one there is nothing to check.
    ...(filters.attribute !== undefined ? await catalogFacetKeys() : {}),
    ...(filters.category !== undefined
      ? {
          categoryTermIds: termsUnder(
            await categoryTree(PRODUCT_TYPE_KEY),
            [filters.category].flat(),
          ),
        }
      : {}),
    readable: reader.sql("entries"),
    storefront,
    sort: normalizeSort(input.sort),
    ...(input.inStockFirst === true ? { inStockFirst: true } : {}),
    ...(options.withoutTotal ? { withoutTotal: true } : {}),
    ...(options.titleSearch !== undefined ? { titleSearch: options.titleSearch } : {}),
    skip: (page - 1) * pageSize,
    take: pageSize,
  });
  return { rows, total, page, pageSize };
}

/** How many products `?search=` finds this reader: the list's own `total`, with no row read. */
export async function countSearched(
  search: string,
  userId: string | null,
  storefront: string | null,
): Promise<number> {
  return countProducts({
    ...pickFilters({ search }),
    readable: (await entryReaderGate(userId)).sql("entries"),
    storefront,
    locale: await getDefaultLocale(),
  });
}

/** One of the product type's own facet fields, with its counts (#1286). */
export interface AttributeFacet {
  key: string;
  label: string;
  options: FacetOption[];
}

export interface ProductFacets {
  brand: FacetOption[];
  availability: FacetOption[];
  /**
   * Every field the product type declares `facet: true`, in the form's order,
   * each present even when nothing matches: a storefront renders its filter
   * panel from this, and a box that vanished when a search came back empty is
   * a control lost exactly when a shopper wants to widen the search.
   */
  attributes: AttributeFacet[];
  /**
   * The published collections the matching products are in, each with how
   * many, most first: `value` is what `?collectionId=` takes.
   */
  collections: CollectionFacet[];
  /**
   * The categories the matching products are in, each parent before its
   * children: `slug` is what `?category=` takes (#64).
   */
  categories: CategoryFacet[];
  /** How many products the filters match: the list's `total` for the same query. */
  total: number;
}

/** A collection the matching products are in, and how many of them. */
export interface CollectionFacet {
  id: string;
  slug: string;
  title: string;
  count: number;
}

/** A category the matching products are in, its descendants' products included. */
export interface CategoryFacet {
  id: string;
  slug: string;
  name: string;
  taxonomyKey: string;
  parentId: string | null;
  depth: number;
  count: number;
}

export async function getProductFacets(
  input: ProductSearchInput,
  userId: string | null = null,
  /** The listing's narrowing, so a facet counts the same shop's products (#1106). */
  storefront: string | null = null,
  /** The reader's language, for the facet fields' labels. Null keeps the stored ones. */
  locale: string | null = null,
): Promise<ProductFacets> {
  // The SAME narrowing the listing gets. A facet that counted restricted
  // products would tell an anonymous visitor how many members-only pieces
  // exist and under which brand — the listing being empty is not the whole
  // disclosure.
  const reader = await entryReaderGate(userId);
  const filters = pickFilters(input);
  // The language the grid lists in, not the reader's: `locale` is only the labels'.
  const shown = await getDefaultLocale();
  const mode: FacetMode = input.facetMode === "disjunctive" ? "disjunctive" : "default";
  // Keyed by everything the answer depends on: the filters, what this reader
  // may see and the shop (#1138). Two readers who may see different pieces
  // never share an entry.
  // The labels are in the answer, so the language is in the key, and the counts
  // depend on the mode, so the mode is too.
  return cachedFacets(
    { filters, entitlements: [...reader.fingerprint].sort(), storefront, locale, mode, shown },
    () => computeFacets(filters, reader, storefront, locale, shown, mode),
  );
}

/** `attribute` without the values of one key: that group's own filter, dropped. */
function attributesBesides(attribute: ProductQueryFilters["attribute"], key: string) {
  const items =
    attribute === undefined ? [] : typeof attribute === "string" ? [attribute] : attribute;
  const kept = items.filter((item) => !item.startsWith(`${key}:`));
  return kept.length > 0 ? kept : undefined;
}

async function computeFacets(
  filters: ReturnType<typeof pickFilters>,
  /** Who is counting, and may be told the names of the brands and collections counted (#336). */
  reader: EntryReaderGate,
  storefront: string | null,
  locale: string | null,
  /** The language of the products counted (#356). */
  shown: string,
  mode: FacetMode = "default",
): Promise<ProductFacets> {
  const [fields, tree] = await Promise.all([
    catalogFacetFields(locale ?? undefined),
    categoryTree(PRODUCT_TYPE_KEY),
  ]);
  const keys = fields.map((field) => field.key);
  const narrowing = {
    ...facetKeysOf(fields),
    ...(filters.category !== undefined
      ? { categoryTermIds: termsUnder(tree, [filters.category].flat()) }
      : {}),
    readable: reader.sql("entries"),
    storefront,
    locale: shown,
  };
  const all = { ...filters, ...narrowing };
  const [raw, collectionBuckets, categoryBuckets, total] = await Promise.all([
    facetProducts(all, keys),
    facetCollections(all),
    facetCategories(all, tree.covers),
    countProducts(all),
  ]);
  let collectionCounts = collectionBuckets;
  let categoryCounts = categoryBuckets;

  if (mode === "disjunctive") {
    // Only a group whose own filter is applied counts differently, so this is
    // one more scan per such group and none for a panel with nothing ticked.
    const recount = async (dimension: string, without: Partial<ProductQueryFilters>) => {
      raw[dimension] = (await facetProducts({ ...all, ...without }, keys))[dimension] ?? [];
    };
    if (filters.brand !== undefined) await recount("brand", { brand: undefined });
    if (filters.availability !== undefined) {
      await recount("availability", { availability: undefined });
    }
    for (const key of keys) {
      const besides = attributesBesides(filters.attribute, key);
      const items = filters.attribute === undefined ? [] : [filters.attribute].flat();
      if (items.length !== (besides?.length ?? 0)) {
        await recount(attributeDimension(key), { attribute: besides });
      }
    }
    if (filters.collectionId !== undefined) {
      collectionCounts = await facetCollections({ ...all, collectionId: undefined });
    }
    if (filters.category !== undefined) {
      categoryCounts = await facetCategories({ ...all, category: undefined }, tree.covers);
    }
  }

  // Brand facet values are brand-entry ids, and collection ones collection
  // entry ids: resolve their names for the UI, in one read.
  const brandBuckets = raw.brand ?? [];
  const summaries = await findPublishedEntrySummaries(
    [...brandBuckets.map((b) => b.value), ...collectionCounts.map((c) => c.value)],
    reader.sql("e"),
  );
  const nameById = new Map(summaries.map((s) => [s.id, s.title]));
  const collectionById = new Map(
    summaries.filter((s) => s.type === "collection").map((s) => [s.id, s]),
  );

  // Only a category that holds a product this reader may see is named, so its
  // parents, which count it too, are always there above it.
  const counted = tree.terms.filter((term) => categoryCounts.has(term.id));
  const categoryName = await categoryNames(counted, locale);

  const plain = (label: string): FacetOption[] =>
    (raw[label] ?? []).map((b) => ({ value: b.value, count: b.count }));

  return {
    brand: brandBuckets.map((b) => ({
      value: b.value,
      label: nameById.get(b.value) ?? b.value,
      count: b.count,
    })),
    availability: plain("availability"),
    attributes: fields.map((field) => {
      const labels = new Map(field.options.map((option) => [option.value, option.label]));
      return {
        key: field.key,
        label: field.label,
        // A stored value no option names any more is still counted, under its
        // own text: it is on the shelf, and hiding it would make the counts
        // and the list disagree.
        options: (raw[attributeDimension(field.key)] ?? []).map((b) => ({
          value: b.value,
          label: labels.get(b.value) ?? b.value,
          count: b.count,
        })),
      };
    }),
    // A collection no longer readable by the public is not named, as on its
    // own page.
    collections: collectionCounts.flatMap((c) => {
      const summary = collectionById.get(c.value);
      return summary
        ? [{ id: summary.id, slug: summary.slug, title: summary.title, count: c.count }]
        : [];
    }),
    categories: counted.map((term) => ({
      id: term.id,
      slug: term.slug,
      name: categoryName.get(term.id) ?? term.name,
      taxonomyKey: term.taxonomyKey,
      parentId: term.parentId,
      depth: term.depth,
      count: categoryCounts.get(term.id) ?? 0,
    })),
    total,
  };
}
