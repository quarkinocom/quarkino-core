import {
  getProductFacets,
  searchProducts,
  type ProductFacets,
  type ProductSearchInput,
  type ProductSearchResult,
} from "./product-query.service.js";
import { firstImage, toProductCard, type ProductCard, type ProductImage } from "./catalog-view.js";
import { PRODUCT_TYPE_KEY } from "./product-type-key.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import {
  GUEST_GATE,
  entryReaderGate,
  getPublishedEntry,
  listPublishedEntries,
} from "../content/content-read.service.js";
import { featuredAssetId } from "../../modules/content/public/readers.js";
import {
  findPublishedEntrySummaries,
  findReadableParents,
} from "../../repositories/content/entry.repository.js";
import { findCardFields } from "../../modules/content/public/content-types.js";
import { findPresentAssetIds } from "../../repositories/media/asset.repository.js";
import { mediaPath } from "../../lib/storage/keys.js";
import type { PublicEntry } from "../content/content-view.js";
import { buildPriceContext, resolvePricesFor, toPublicPrice } from "./price.service.js";
import { inReaderLanguage } from "./campaign-badge.js";
import type { ResolvedPrice } from "./price-resolver.js";
import {
  liveVariantsForEntries,
  priceRangeOf,
  variantPriceKey,
  variantPricedEntries,
  variantSaleWindow,
} from "./variant-read.js";
import { saleWindowToday, toPublicSaleWindow } from "../inventory/sale-window.js";

/**
 * Public-facing catalog orchestration: turns a query into product cards (with
 * brand names resolved), serves a single product via the M1 public read, and
 * exposes the facet options.
 */

export interface ProductCardList {
  products: ProductCard[];
  total: number;
  page: number;
  pageSize: number;
}

export { PRODUCT_TYPE_KEY };

/**
 * The image each product shows, by its id, as its card shows it: the
 * featured asset as a proxied WebP, else the first product media image. One
 * asset read for all of them. A product with neither has none.
 */
export async function productImagesOf(
  rows: readonly { id: string; data: unknown }[],
  baseUrl = "",
  /** Which of the featured assets exist, where the caller's own read said so. */
  known?: ReadonlySet<string>,
): Promise<Map<string, ProductImage | null>> {
  const dataOf = (row: { data: unknown }) => (row.data ?? {}) as Record<string, unknown>;
  const ids = [
    ...new Set(rows.map((r) => featuredAssetId(dataOf(r))).filter((id): id is string => !!id)),
  ];
  const present = known ?? (await findPresentAssetIds(ids));
  return new Map(
    rows.map((row) => {
      const data = dataOf(row);
      const id = featuredAssetId(data);
      const alt = (data.featured_image as { alt?: unknown } | undefined)?.alt;
      const featured: ProductImage | null =
        id && present.has(id)
          ? { url: baseUrl + mediaPath(id, "webp"), ...(typeof alt === "string" ? { alt } : {}) }
          : null;
      return [row.id, featured ?? firstImage(data.product_media)];
    }),
  );
}

/** The featured assets these rows were read with, for {@link productImagesOf}. */
export const picturedIn = (rows: readonly { data: unknown; pictured: boolean }[]) =>
  new Set(
    rows.flatMap((row) => {
      const id = row.pictured ? featuredAssetId(row.data) : null;
      return id ? [id] : [];
    }),
  );

export async function listProductCards(
  input: ProductSearchInput,
  baseUrl = "",
  currency?: string | null,
  userId?: string | null,
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null = null,
  /** The reader's language, for the campaign badges on the cards (#1118). */
  locale = "en",
): Promise<ProductCardList> {
  // M48 T48.2b: the reader is already here for pricing, and it decides
  // visibility too — a restricted product is absent from the cards.
  const { rows, total, page, pageSize } = await searchProducts(input, userId ?? null, storefront);
  const products = await cardsFor(rows, baseUrl, currency, userId, locale);
  // Counted: only `suggestedProductCards` asks for no total.
  return { products, total: total ?? 0, page, pageSize };
}

/**
 * These products, in this order, as the grid's cards, with no count: gated,
 * priced and narrowed to the shop by the grid's own read, so an id the reader
 * may not see, or that is no published product of the shop, is absent.
 */
export async function productCardsByIds(
  ids: readonly string[],
  baseUrl: string,
  currency: string | null,
  userId: string | null,
  storefront: string | null,
  locale: string,
): Promise<ProductCard[]> {
  if (ids.length === 0) return [];
  const { rows } = await searchProducts(
    { ids: ids.join(","), pageSize: ids.length },
    userId,
    storefront,
    { withoutTotal: true },
  );
  return cardsFor(rows, baseUrl, currency, userId, locale);
}

/**
 * The newest products whose TITLE holds the query, as cards, with no count:
 * what the search box shows (its `total` is the grid's, counted beside it). The grid's read and the grid's cards (gated,
 * priced, narrowed to the shop), with two differences a keystroke needs: the
 * match is the title alone, not the grid's `search` over the title, reference
 * and tagline, and there is no `COUNT(*)` over every match, which a box of
 * five never shows.
 */
export async function suggestedProductCards(
  query: string,
  limit: number,
  baseUrl: string,
  currency: string | null,
  userId: string | null,
  storefront: string | null,
  locale: string,
): Promise<ProductCard[]> {
  const { rows } = await searchProducts({ pageSize: limit }, userId, storefront, {
    withoutTotal: true,
    titleSearch: query,
  });
  return cardsFor(rows, baseUrl, currency, userId, locale);
}

/** A page of product rows as cards: priced, imaged, branded, in one pass. */
async function cardsFor(
  rows: ProductSearchResult["rows"],
  baseUrl: string,
  currency: string | null | undefined,
  userId: string | null | undefined,
  locale: string,
): Promise<ProductCard[]> {
  // One rules read, one currency read, one rate lookup and ONE price query for
  // the whole page — a card never costs a query of its own (T29.9 AC9).
  const priceCtx = await buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, currency, userId });
  // The page's variants on sale, in one query whatever the page holds, priced
  // in the same pass as their products (M79 T79.6): a card says the range its
  // sizes are sold at, and a page with no variants costs what it did plus one read.
  const variantsByEntry = await liveVariantsForEntries(rows.map((row) => row.id));
  const prices = await inReaderLanguage(
    await resolvePricesFor(
      [
        ...rows.map((row) => ({ ...row, typeKey: PRODUCT_TYPE_KEY })),
        ...rows.flatMap((row) =>
          variantPricedEntries(row, variantsByEntry.get(row.id) ?? [], PRODUCT_TYPE_KEY),
        ),
      ],
      priceCtx,
    ),
    locale,
  );
  const variantPrices = (entryId: string) =>
    (variantsByEntry.get(entryId) ?? []).flatMap((variant) => {
      const price = prices.get(variantPriceKey(entryId, variant.id));
      return price ? [price] : [];
    });
  const rangeOf = (entryId: string) =>
    priceRangeOf(variantPrices(entryId).map((price) => price.amountMinor));
  // The headline a card says "from": the cheapest of the variants on sale, out
  // of the same priced list the range is (so `pricesVary` and `priceRange`
  // cannot disagree), or the product's own price where it has no priced variant.
  // The first of equal amounts wins, which is the variants' display order.
  const priceFromOf = (entryId: string) =>
    variantPrices(entryId).reduce<ResolvedPrice | null>(
      (cheapest, price) =>
        cheapest === null || price.amountMinor < cheapest.amountMinor ? price : cheapest,
      null,
    ) ??
    prices.get(entryId) ??
    null;

  // The variants a card offers, priced in the pass above (#248): what the
  // product's page lists, so a list can add a size without another read.
  // The day is asked only for a page that has one: it dates their sale windows.
  const today = variantsByEntry.size > 0 ? await saleWindowToday() : "";
  const variantsOf = (entryId: string) =>
    (variantsByEntry.get(entryId) ?? []).map((variant) => {
      const price = prices.get(variantPriceKey(entryId, variant.id));
      return {
        id: variant.id,
        code: variant.code,
        options: variant.optionValues,
        price: price ? toPublicPrice(price) : null,
        availability: variant.availability,
        maxPerOrder: variant.maxPerOrder,
        saleWindow: toPublicSaleWindow(variantSaleWindow(variant, today)),
      };
    });

  // The fields the product type puts on its cards, and the entries the
  // REFERENCE ones among them point at, resolved with the brands in one read.
  const cardFields = await findCardFields(PRODUCT_TYPE_KEY);
  const referenceKeys = cardFields.filter((f) => f.type === "REFERENCE").map((f) => f.key);
  const brandIds = [
    ...new Set(rows.map((r) => r.data.brand).filter((b): b is string => typeof b === "string")),
  ];
  const referenceIds = rows.flatMap((row) =>
    referenceKeys.flatMap((key) => (typeof row.data[key] === "string" ? [row.data[key]] : [])),
  );
  // …for this reader, as the product's page resolves them (#336).
  const summaries = await findPublishedEntrySummaries(
    [...new Set([...brandIds, ...referenceIds])],
    (await entryReaderGate(userId ?? null)).sql("e"),
  );
  const nameById = new Map(summaries.map((s) => [s.id, s.title]));
  const summaryById = new Map(summaries.map((s) => [s.id, s]));
  const cardFieldsOfRow = (data: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      cardFields.map(({ key, type }) => {
        const value = data[key];
        // A reference names an entry; it is shown only while that entry is
        // published, as on the product's page, and as its summary.
        if (type === "REFERENCE") {
          return [key, typeof value === "string" ? (summaryById.get(value) ?? null) : null];
        }
        return [key, value ?? null];
      }),
    );

  const images = await productImagesOf(rows, baseUrl);

  return rows.map((row) => {
    const brandId = typeof row.data.brand === "string" ? row.data.brand : null;
    return toProductCard(
      row,
      brandId ? (nameById.get(brandId) ?? null) : null,
      images.get(row.id) ?? null,
      prices.get(row.id) ?? null,
      rangeOf(row.id),
      variantsOf(row.id),
      priceFromOf(row.id),
      cardFieldsOfRow(row.data),
    );
  });
}

/** Full single product — reuses the M1 public read (published-only, refs resolved). */
export function getProduct(
  slug: string,
  locale?: string,
  baseUrl = "",
  webUrl = "",
  currency: string | null = null,
  userId: string | null = null,
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null = null,
  /**
   * The reader's language, for the campaign badge (#1118). Not `locale`,
   * which is the language of the ENTRY row the slug is looked up in.
   */
  readerLocale?: string,
): Promise<PublicEntry> {
  return getPublishedEntry(
    PRODUCT_TYPE_KEY,
    slug,
    locale,
    baseUrl,
    webUrl,
    currency,
    userId,
    storefront,
    readerLocale,
  );
}

export function getCatalogFacets(
  input: ProductSearchInput,
  userId: string | null = null,
  /** The listing's narrowing, so the facets count the same shop (#1106). */
  storefront: string | null = null,
  /** The reader's language, for the facet fields' labels (#1286). */
  locale: string | null = null,
): Promise<ProductFacets> {
  return getProductFacets(input, userId, storefront, locale);
}

// --- collections & brands --------------------------------------------------

function image(value: unknown): ProductImage | null {
  if (value && typeof value === "object" && typeof (value as ProductImage).url === "string") {
    const { url, alt } = value as ProductImage;
    return alt !== undefined ? { url, alt } : { url };
  }
  return null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export interface CollectionCard {
  /** The entry id, which the product list's `?collectionId=` filter takes. */
  id: string;
  slug: string;
  title: string;
  cover: ProductImage | null;
  excerpt: string | null;
  /** The collection it is filed under, while visitors may read it; null at the root. */
  parentId: string | null;
}

export interface BrandCard {
  /** The entry id, which the product list's `?brand=` filter takes. */
  id: string;
  slug: string;
  title: string;
  logo: ProductImage | null;
}

export interface Paging {
  page?: number;
  pageSize?: number;
}

/*
 * The four catalogue groupings below take the storefront too (#1106): a brand
 * page lists that brand's products IN THIS SHOP, and a shop's collection is its
 * own entry.
 */
export async function listCollections(
  paging: Paging = {},
  baseUrl = "",
  storefront: string | null = null,
) {
  const { entries, total, page, pageSize } = await listPublishedEntries(
    "collection",
    // Its page looks the slug up in the default language, so that is the row listed (#356).
    { ...paging, onlyLocale: await getDefaultLocale() },
    baseUrl,
    "",
    null,
    storefront,
  );
  const parents = await findReadableParents(
    entries.map((entry) => entry.id),
    GUEST_GATE.sql("e"),
  );
  return {
    collections: entries.map((e) => ({
      id: e.id,
      slug: e.slug,
      title: e.title,
      cover: image(e.fields.cover),
      excerpt: text(e.fields.excerpt),
      parentId: parents.get(e.id) ?? null,
    })),
    total,
    page,
    pageSize,
  };
}

export async function getCollection(
  slug: string,
  paging: Paging = {},
  baseUrl = "",
  storefront: string | null = null,
  currency: string | null = null,
  userId: string | null = null,
  locale?: string,
) {
  const collection = await getPublishedEntry(
    "collection",
    slug,
    undefined,
    baseUrl,
    "",
    null,
    null,
    storefront,
  );
  const { products, total, page, pageSize } = await listProductCards(
    { collectionId: collection.id, ...paging },
    baseUrl,
    currency,
    userId,
    storefront,
    locale,
  );
  return { collection, products, total, page, pageSize };
}

export async function listBrands(
  paging: Paging = {},
  baseUrl = "",
  storefront: string | null = null,
) {
  const { entries, total, page, pageSize } = await listPublishedEntries(
    "brand",
    // Its page looks the slug up in the default language, so that is the row listed (#356).
    { ...paging, onlyLocale: await getDefaultLocale() },
    baseUrl,
    "",
    null,
    storefront,
  );
  return {
    brands: entries.map((e) => ({
      id: e.id,
      slug: e.slug,
      title: e.title,
      logo: image(e.fields.logo),
    })),
    total,
    page,
    pageSize,
  };
}

export async function getBrand(
  slug: string,
  paging: Paging = {},
  baseUrl = "",
  storefront: string | null = null,
  currency: string | null = null,
  userId: string | null = null,
  locale?: string,
) {
  const brand = await getPublishedEntry(
    "brand",
    slug,
    undefined,
    baseUrl,
    "",
    null,
    null,
    storefront,
  );
  const { products, total, page, pageSize } = await listProductCards(
    { brand: brand.id, ...paging },
    baseUrl,
    currency,
    userId,
    storefront,
    locale,
  );
  return { brand, products, total, page, pageSize };
}
