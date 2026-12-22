import type { FastifyInstance } from "fastify";
import { setReaderCacheControl } from "../../utils/vary.js";
import {
  getBrandBySlug,
  getBrands,
  getCollectionBySlug,
  getCollections,
} from "../../controllers/catalog/catalog-collections.controller.js";
import {
  brandDetailResponseSchema,
  brandsListResponseSchema,
  catalogSlugParamsSchema,
  collectionDetailResponseSchema,
  collectionsListResponseSchema,
  pagingQuerySchema,
  pagingWithCurrencyQuerySchema,
} from "../../models/catalog/catalog-collections.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

type Paging = { page?: number; pageSize?: number };
type PagingWithCurrency = Paging & { currency?: string };

/**
 * Public collection & brand pages. A collection/brand detail returns the
 * published entity plus its published member products (paginated). Mounted
 * under `/catalog` alongside the products API; cacheable, no cookies.
 */
export default function catalogCollectionRoutes(fastify: FastifyInstance) {
  // A card on a brand or collection page is priced for the reader (F-456): a
  // signed-in buyer's answer holds their own price list and is never stored
  // where the next visitor could be served it (F-057). A missing or invalid
  // token is simply a guest.
  fastify.addHook("onRequest", fastify.authenticateOptional);
  fastify.addHook("onSend", (request, reply, payload, done) => {
    setReaderCacheControl(reply, Boolean(request.authUserId), "public, max-age=60");
    done(null, payload);
  });

  fastify.get<{ Querystring: Paging }>(
    "/collections",
    {
      schema: {
        tags: ["catalog"],
        summary: "List published collections (paginated)",
        operationId: "listCatalogCollections",
        querystring: pagingQuerySchema,
        response: { 200: collectionsListResponseSchema, 400: errorRef },
      },
    },
    getCollections,
  );

  fastify.get<{ Params: { slug: string }; Querystring: PagingWithCurrency }>(
    "/collections/:slug",
    {
      schema: {
        tags: ["catalog"],
        summary: "Get a collection and its member products (paginated)",
        operationId: "getCatalogCollection",
        params: catalogSlugParamsSchema,
        querystring: pagingWithCurrencyQuerySchema,
        response: { 200: collectionDetailResponseSchema, 400: errorRef, 404: errorRef },
      },
    },
    getCollectionBySlug,
  );

  fastify.get<{ Querystring: Paging }>(
    "/brands",
    {
      schema: {
        tags: ["catalog"],
        summary: "List published brands (paginated)",
        operationId: "listCatalogBrands",
        querystring: pagingQuerySchema,
        response: { 200: brandsListResponseSchema, 400: errorRef },
      },
    },
    getBrands,
  );

  fastify.get<{ Params: { slug: string }; Querystring: PagingWithCurrency }>(
    "/brands/:slug",
    {
      schema: {
        tags: ["catalog"],
        summary: "Get a brand and its products (paginated)",
        operationId: "getCatalogBrand",
        params: catalogSlugParamsSchema,
        querystring: pagingWithCurrencyQuerySchema,
        response: { 200: brandDetailResponseSchema, 400: errorRef, 404: errorRef },
      },
    },
    getBrandBySlug,
  );
}
