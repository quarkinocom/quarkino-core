import { productCardSchema } from "./catalog-public.schemas.js";

/** How many of each a suggestion box shows when it does not say. */
export const SUGGEST_DEFAULT_LIMIT = 5;
/** The most of each it may ask for: a dropdown, not a page. */
export const SUGGEST_MAX_LIMIT = 10;

/** `GET /catalog/suggest`: what is being typed, and how many of each to offer. */
export const suggestQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["q"],
  properties: {
    q: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description:
        "What has been typed so far, matched against TITLES only (a product's, a collection's, " +
        "a brand's), folded as the product list's `search` folds: Arabic and Persian letters " +
        "typed for one another, Persian and Arabic-Indic digits, marks, spaces, ZWNJ and " +
        "punctuation. One or two letters are answered.",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: SUGGEST_MAX_LIMIT,
      description: `How many collections, brands and products, each, at most. ${SUGGEST_DEFAULT_LIMIT} when omitted.`,
    },
    currency: {
      type: "string",
      minLength: 3,
      maxLength: 3,
      description: "Display the products' prices in this currency, as on the product list.",
    },
  },
} as const;

const suggestedEntrySchema = {
  type: "object",
  required: ["id", "slug", "title"],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    slug: { type: "string" },
    title: { type: "string" },
  },
} as const;

export const suggestResponseSchema = {
  type: "object",
  required: ["collections", "brands", "products", "total"],
  additionalProperties: false,
  properties: {
    collections: {
      type: "array",
      maxItems: SUGGEST_MAX_LIMIT,
      description:
        "Published collections every visitor may read whose title holds the query, by title. " +
        "`id` is what the product list's `collectionId` takes; `slug` opens its page.",
      items: suggestedEntrySchema,
    },
    brands: {
      type: "array",
      maxItems: SUGGEST_MAX_LIMIT,
      description:
        "Published brands every visitor may read whose title holds the query, by title. `id` " +
        "is what the product list's `brand` takes; `slug` opens its page.",
      items: suggestedEntrySchema,
    },
    products: {
      type: "array",
      maxItems: SUGGEST_MAX_LIMIT,
      items: productCardSchema,
      description:
        "The newest products whose title holds the query, as the product list's cards: gated, " +
        "priced and narrowed to the shop as the grid is. The title alone, not the list's " +
        "`search`, which also reads the reference and the tagline.",
    },
    total: {
      type: "integer",
      minimum: 0,
      description:
        "How many products `GET /catalog/products?search=` finds for the same words: what the box's " +
        "“all results” leads to. It may be more than the titles holding them.",
    },
  },
} as const;
