import { productCardSchema, productCurrencyQuerySchema } from "./catalog-public.schemas.js";
import { publicEntrySchema } from "../content/content-public.schemas.js";
import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";

export const catalogSlugParamsSchema = {
  type: "object",
  required: ["slug"],
  properties: { slug: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

export const pagingQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...paginationQueryProperties },
} as const;

/** Paging, and the display currency the grid takes (F-456). */
export const pagingWithCurrencyQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...paginationQueryProperties,
    currency: productCurrencyQuerySchema.properties.currency,
  },
} as const;

const imageSchema = {
  type: ["object", "null"],
  required: ["url"],
  properties: { url: { type: "string" }, alt: { type: "string" } },
} as const;

const collectionCardSchema = {
  type: "object",
  required: ["id", "slug", "title", "cover", "excerpt"],
  properties: {
    id: {
      type: "string",
      description: "The collection's entry id: what `?collectionId=` on `/catalog/products` takes.",
    },
    slug: { type: "string" },
    title: { type: "string" },
    cover: imageSchema,
    excerpt: { type: ["string", "null"] },
  },
} as const;

const brandCardSchema = {
  type: "object",
  required: ["id", "slug", "title", "logo"],
  properties: {
    id: {
      type: "string",
      description: "The brand's entry id: what `?brand=` on `/catalog/products` takes.",
    },
    slug: { type: "string" },
    title: { type: "string" },
    logo: imageSchema,
  },
} as const;

export const collectionsListResponseSchema = {
  type: "object",
  required: ["collections", "total", "page", "pageSize"],
  properties: {
    collections: { type: "array", items: collectionCardSchema },
    ...paginationMetaProperties,
  },
} as const;

export const brandsListResponseSchema = {
  type: "object",
  required: ["brands", "total", "page", "pageSize"],
  properties: {
    brands: { type: "array", items: brandCardSchema },
    ...paginationMetaProperties,
  },
} as const;

export const collectionDetailResponseSchema = {
  type: "object",
  required: ["collection", "products", "total", "page", "pageSize"],
  properties: {
    collection: publicEntrySchema,
    products: { type: "array", items: productCardSchema },
    ...paginationMetaProperties,
  },
} as const;

export const brandDetailResponseSchema = {
  type: "object",
  required: ["brand", "products", "total", "page", "pageSize"],
  properties: {
    brand: publicEntrySchema,
    products: { type: "array", items: productCardSchema },
    ...paginationMetaProperties,
  },
} as const;
