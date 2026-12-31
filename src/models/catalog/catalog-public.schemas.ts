import { openResponse, variantSaleWindowSchema } from "../common.schemas.js";
import { pictureProperties } from "../media/media.schemas.js";
import { priceSchema } from "../commerce/price.schemas.js";
import { MAX_LIVE_VARIANTS } from "../../services/inventory/variant-limits.js";
import {
  ATTRIBUTE_SCHEMA,
  CATEGORY_SCHEMA,
} from "../../services/content/filters/catalog.filters.js";
import { ID_SET_MAX, ID_SET_MAX_CHARS } from "../../utils/list-query.js";
import { namedSchema } from "../named-schema.js";

const SORTS = ["newest", "price_asc", "price_desc", "featured", "best_selling", "popular"] as const;

/** Shared filter/sort/paging query for the product list and facets. */
export const productQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    brand: { type: "string" },
    attribute: {
      ...ATTRIBUTE_SCHEMA,
      description:
        "Filter on one of the product type's own fields, as `key:value` — a field its " +
        "definition marks `facet: true`, listed under `attributes` by `/catalog/facets`. " +
        "Repeatable: two values of one key match either, and different keys must all " +
        "match (`attribute=color:black&attribute=color:brown&attribute=material:wool`). " +
        "A key the catalogue does not offer is a 400.",
    },
    availability: { type: "string" },
    category: {
      ...CATEGORY_SCHEMA,
      description:
        "The products filed under a category, by the category's slug, or under any category " +
        "below it. Repeatable: any of them (`category=bags&category=shoes`). The slugs are the " +
        "facets' `categories`. One that is unknown or not active matches nothing, so alone it " +
        "is an empty list, never an error.",
    },
    collectionId: { type: "string" },
    priceMin: { type: "integer", minimum: 0 },
    priceMax: { type: "integer", minimum: 0 },
    onSale: { type: "boolean" },
    featured: { type: "boolean" },
    search: { type: "string" },
    sort: {
      type: "string",
      enum: SORTS,
      description:
        "`newest` when omitted. `best_selling`: units sold in paid orders over the setting " +
        "`best_selling_window_days`, less those that came back. `popular`: how many people keep " +
        "it as a favourite, then its average review. Both are worked out hourly, and end in the " +
        "newest order, so a product with no sales or no favourites comes after the rest and " +
        "equal ones keep their place from page to page.",
    },
    currency: {
      type: "string",
      minLength: 3,
      maxLength: 3,
      description:
        "Display the prices in this currency. An authored price for it is returned as-is; " +
        "otherwise the base price is converted and flagged `approximate`. Note that " +
        "`priceMin`/`priceMax` and the price sorts always apply to the BASE currency.",
    },
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
  },
} as const;

/**
 * The product list's query: the shared filters, and what only a list of cards
 * means. Its own schema, so `/catalog/facets` refuses these as unknown rather
 * than taking them and counting as if they were not there.
 */
export const productListQuerySchema = {
  ...productQuerySchema,
  additionalProperties: false,
  properties: {
    ...productQuerySchema.properties,
    ids: {
      type: "string",
      maxLength: ID_SET_MAX_CHARS,
      description:
        `Only these products, by entry id, comma-separated, at most ${ID_SET_MAX}, in the order ` +
        "given: a saved list, a hand-picked row. Each comes once. An id naming no published " +
        "product this reader may see is absent and not counted, never refused. The other " +
        "filters still narrow and `page`/`pageSize` still page. The order is the ids', so " +
        "`sort` or `inStockFirst` beside them is a 400 `content.filter_ids_take_no_sort`.",
    },
    inStockFirst: {
      type: "boolean",
      description:
        "The products whose `availability` is `in_stock` first, then the rest, each part in " +
        "`sort`'s order (newest when none is given). Off by default: without it the order is " +
        "the sort's alone, as before.",
    },
  },
} as const;

/** The facets' query: the shared filters, and how the counts are counted. */
export const facetsQuerySchema = {
  ...productQuerySchema,
  additionalProperties: false,
  properties: {
    ...productQuerySchema.properties,
    facetMode: {
      type: "string",
      enum: ["default", "disjunctive"],
      description:
        "`default` (when omitted): every count is over the products all the filters match, as " +
        "before. `disjunctive`: each group's counts (brand, availability, each attribute, " +
        "collections, categories) ignore that group's own filter and keep every other, so a multi-select " +
        "panel can show what ticking one more value of a group would add. `total` is always " +
        "the products all the filters match.",
    },
  },
} as const;

/** `?currency=` on a single-product read. */
export const productCurrencyQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    currency: {
      type: "string",
      minLength: 3,
      maxLength: 3,
      description: "Display currency; falls back to the shop's own when omitted.",
    },
  },
} as const;

export const slugParamsSchema = {
  type: "object",
  required: ["slug"],
  properties: { slug: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

/** A product's picture as its card shows it; a cart line shows the same one. */
export const productImageSchema = namedSchema("ProductImage", {
  type: ["object", "null"],
  required: ["url"],
  properties: { url: { type: "string" }, alt: { type: "string" }, ...pictureProperties },
} as const);

/** One variant, key for key as a product's page lists it under `variants`. */
const publicVariantSchema = namedSchema("ProductCardVariant", {
  type: "object",
  required: ["id", "code", "options", "price", "availability", "maxPerOrder", "saleWindow"],
  properties: {
    id: { type: "string" },
    code: { type: ["string", "null"] },
    options: openResponse(
      "a variant's option values are keyed by the option fields of its product type, which operators define at runtime",
    ),
    price: priceSchema,
    availability: { type: "string" },
    maxPerOrder: {
      type: ["integer", "null"],
      description:
        "The most one order may take of this variant; null is no cap. More is refused with 422 `cart.max_per_order`. Never a stock figure.",
    },
    saleWindow: variantSaleWindowSchema,
  },
} as const);

export const productCardSchema = namedSchema("ProductCard", {
  type: "object",
  // Every key `toProductCard` always writes, null where it may be null. Only
  // `priceRange` is absent, for a product whose variants are not priced apart.
  required: [
    "id",
    "slug",
    "title",
    "brand",
    "priceCents",
    "compareAtCents",
    "price",
    "priceFrom",
    "pricesVary",
    "fields",
    "variants",
    "onSale",
    "availability",
    "image",
    "featured",
    "bestSeller",
  ],
  properties: {
    id: { type: "string" },
    slug: { type: "string" },
    title: { type: "string" },
    brand: {
      type: ["object", "null"],
      required: ["id", "name"],
      properties: { id: { type: "string" }, name: { type: "string" } },
    },
    priceCents: {
      type: ["integer", "null"],
      description: "Deprecated (M29 T29.9) — minor units of `price.currency`. Use `price`.",
    },
    compareAtCents: {
      type: ["integer", "null"],
      description: "Deprecated (M29 T29.9) — use `price.compareAtMinor`.",
    },
    price: priceSchema,
    priceRange: {
      type: "object",
      description:
        "The lowest and highest price among the product's variants, in minor units of " +
        "`price.currency`. Present only where they differ.",
      required: ["minMinor", "maxMinor"],
      properties: { minMinor: { type: "integer" }, maxMinor: { type: "integer" } },
    },
    // The cheapest of the variants on sale, priced for this reader as `price`
    // is, or the product's own price where it has no priced variant; null where
    // nothing is priced. A `$ref` takes no description beside it.
    priceFrom: priceSchema,
    fields: openResponse(
      "the fields a product type puts on its cards are named by its `config.card.fields`, which operators define at runtime: each is the field's value, null where the product holds none, and a REFERENCE the published entry's `{id, type, slug, title}` or null",
    ),
    pricesVary: {
      type: "boolean",
      description:
        "True when the variants on sale are sold at more than one price, which is exactly " +
        "when `priceRange` is present.",
    },
    variants: {
      type: "array",
      items: publicVariantSchema,
      maxItems: MAX_LIVE_VARIANTS,
      description:
        "The product's variants on sale, as its own page lists them: `id` is the `productUnitId` " +
        "`POST /cart/lines` takes. Empty for a product without variants, which is added by its id. " +
        `At most ${MAX_LIVE_VARIANTS}: a product has no more on sale at once.`,
    },
    onSale: { type: "boolean" },
    availability: { type: ["string", "null"] },
    image: productImageSchema,
    featured: { type: "boolean" },
    bestSeller: { type: "boolean" },
  },
} as const);

export const productListResponseSchema = {
  type: "object",
  required: ["products", "total", "page", "pageSize"],
  properties: {
    products: { type: "array", items: productCardSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

const facetOptionSchema = {
  type: "object",
  // `label` is absent on an availability option, whose value is its own name.
  required: ["value", "count"],
  properties: {
    value: { type: "string" },
    label: { type: "string" },
    count: { type: "integer" },
  },
} as const;

const facetArray = { type: "array", items: facetOptionSchema } as const;

/** One of the product type's facet fields, and the values it holds with their counts (#1286). */
const attributeFacetSchema = {
  type: "object",
  required: ["key", "label", "options"],
  properties: {
    key: { type: "string", description: "What `?attribute=` names, before the colon." },
    label: { type: "string", description: "The field's label, in the reader's language." },
    options: {
      ...facetArray,
      description: "The values products hold, most frequent first, each with its label.",
    },
  },
} as const;

export const facetsResponseSchema = {
  type: "object",
  required: ["brand", "availability", "attributes", "collections", "categories", "total"],
  properties: {
    brand: facetArray,
    availability: facetArray,
    attributes: {
      type: "array",
      items: attributeFacetSchema,
      description:
        "Every field the product type marks `facet: true`, in the product form's order — " +
        "present with no options when nothing matches.",
    },
    collections: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "slug", "title", "count"],
        properties: {
          id: { type: "string", description: "What `?collectionId=` takes." },
          slug: { type: "string" },
          title: { type: "string" },
          count: { type: "integer" },
        },
      },
      description:
        "The published collections the matching products are in, through the product " +
        "type's REFERENCE fields, most products first; each count is the list's `total` " +
        "with that collection applied. Empty when none is.",
    },
    categories: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "slug", "name", "taxonomyKey", "parentId", "depth", "count"],
        properties: {
          id: { type: "string" },
          slug: { type: "string", description: "What `?category=` takes." },
          name: { type: "string", description: "In the reader's language." },
          taxonomyKey: { type: "string", description: "The vocabulary the category is of." },
          parentId: { type: ["string", "null"], description: "The `id` of the one above it." },
          depth: { type: "integer", description: "0 for a top category." },
          count: { type: "integer" },
        },
      },
      description:
        "The categories the matching products are in, as a flat tree: each one before those " +
        "below it, in the operator's order. A category's count includes the products of every " +
        "category below it, each product once: the list's `total` with that category applied. " +
        "One that holds no matching product is left out.",
    },
    total: {
      type: "integer",
      description: "How many products the filters match: the list's `total` for the same query.",
    },
  },
} as const;

/**
 * Which variant a set of chosen options is (M79 IDEA-79.3). `option` is
 * `<key>:<value>`, once per option the product varies by: `option=size:m`.
 */
export const productVariantQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["option"],
  properties: {
    option: {
      anyOf: [
        { type: "string", minLength: 3, maxLength: 200, pattern: "^[a-z][a-z0-9_]*:.+$" },
        {
          type: "array",
          minItems: 1,
          // A product varies by three options at most (D79.7).
          maxItems: 3,
          items: { type: "string", minLength: 3, maxLength: 200, pattern: "^[a-z][a-z0-9_]*:.+$" },
        },
      ],
      description: "A chosen option as `key:value`; repeat it for each option of the product.",
    },
    currency: productCurrencyQuerySchema.properties.currency,
  },
} as const;

export const productVariantResponseSchema = {
  type: "object",
  required: ["variant"],
  additionalProperties: false,
  properties: {
    variant: {
      anyOf: [publicVariantSchema, { type: "null" }],
      description:
        "The one variant on sale with exactly these options, or null. Never another in its place.",
    },
  },
} as const;
