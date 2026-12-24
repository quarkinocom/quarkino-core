import { resolveEntitlements } from "../membership/entitlement.service.js";
import { entitlementSql } from "../membership/content-gate.js";
import {
  attributeDimension,
  facetProducts,
  queryProducts,
  type ProductQueryFilters,
  type ProductRow,
  type ProductSort,
} from "../../repositories/catalog/product-query.repository.js";
import { findPublishedEntrySummaries } from "../../repositories/content/entry.repository.js";
import { cachedFacets } from "../../lib/cache/catalog-facets-cache.js";
import { parseIdSet } from "../../utils/list-query.js";
import { BadRequestError } from "../../utils/app-error.js";
import { catalogFacetFields, catalogFacetKeys, facetKeysOf } from "./facet-fields.js";

/**
 * Validates a raw catalog query, runs it, and (for facets) enriches the brand
 * dimension with brand names. The repository keeps the SQL injection-safe; this
 * layer normalizes/whitelists the inputs.
 */

const SORTS: ProductSort[] = ["newest", "price_asc", "price_desc", "featured"];
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 24;

export interface ProductSearchInput extends ProductQueryFilters {
  sort?: string;
  /** Comma-separated product ids: these, in the order given (`parseIdSet`). The list only. */
  ids?: string;
  /** The products in stock before the rest, each part in the sort's order. The list only. */
  inStockFirst?: boolean;
  page?: number;
  pageSize?: number;
}

export interface ProductSearchResult {
  rows: ProductRow[];
  total: number;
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

/** Pull just the filter fields out of the raw input (drops sort/paging). */
function pickFilters(input: ProductSearchInput): ProductQueryFilters {
  return {
    brand: input.brand,
    attribute: canonicalAttributes(input.attribute),
    availability: input.availability,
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
   * catalogue rather than shown and refused at the door.
   */
  userId: string | null = null,
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null = null,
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
  const entitlements = await resolveEntitlements(userId);
  const filters = pickFilters(input);
  const { rows, total } = await queryProducts({
    ...(ids ? { ids } : {}),
    ...filters,
    // Read only when an attribute is asked for: the plain listing is the
    // storefront's busiest request, and without one there is nothing to check.
    ...(filters.attribute !== undefined ? await catalogFacetKeys() : {}),
    entitlementSql: entitlementSql(entitlements),
    storefront,
    sort: normalizeSort(input.sort),
    ...(input.inStockFirst === true ? { inStockFirst: true } : {}),
    skip: (page - 1) * pageSize,
    take: pageSize,
  });
  return { rows, total, page, pageSize };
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
  const entitlements = await resolveEntitlements(userId);
  const filters = pickFilters(input);
  // Keyed by everything the answer depends on: the filters, what this reader
  // may see and the shop (#1138). Two readers who may see different pieces
  // never share an entry.
  // The labels are in the answer, so the language is in the key.
  return cachedFacets(
    { filters, entitlements: [...entitlements.keys].sort(), storefront, locale },
    () => computeFacets(filters, entitlementSql(entitlements), storefront, locale),
  );
}

async function computeFacets(
  filters: ReturnType<typeof pickFilters>,
  gate: ReturnType<typeof entitlementSql>,
  storefront: string | null,
  locale: string | null,
): Promise<ProductFacets> {
  const fields = await catalogFacetFields(locale ?? undefined);
  const keys = fields.map((field) => field.key);
  const raw = await facetProducts(
    { ...filters, ...facetKeysOf(fields), entitlementSql: gate, storefront },
    keys,
  );

  // Brand facet values are brand-entry ids — resolve their names for the UI.
  const brandBuckets = raw.brand ?? [];
  const summaries = await findPublishedEntrySummaries(brandBuckets.map((b) => b.value));
  const nameById = new Map(summaries.map((s) => [s.id, s.title]));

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
  };
}
