import { setReaderCacheControl } from "../../utils/vary.js";
import type { FastifyInstance } from "fastify";
import {
  getFacets,
  getProductBySlug,
  getProductVariant,
  getProducts,
} from "../../controllers/catalog/catalog-public.controller.js";
import {
  facetsResponseSchema,
  productListQuerySchema,
  productListResponseSchema,
  productQuerySchema,
  productCurrencyQuerySchema,
  productVariantQuerySchema,
  productVariantResponseSchema,
  slugParamsSchema,
} from "../../models/catalog/catalog-public.schemas.js";
import { publicEntrySchema } from "../../models/content/content-public.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { ProductSearchInput } from "../../services/catalog/product-query.service.js";

/**
 * Public, tokenless catalog read API. Only PUBLISHED products are served;
 * responses are cacheable and set no cookie.
 */
export default function catalogRoutes(fastify: FastifyInstance) {
  // The catalog is public, but a signed-in buyer may belong to a customer
  // group whose price list changes what they are shown (M29 T29.10). A missing
  // or invalid token is simply a guest.
  fastify.addHook("onRequest", fastify.authenticateOptional);

  // 🔒 A signed-in buyer's answer holds their own price list, their
  // members-only products and their reactions: never stored where the next
  // visitor could be served it (F-057).
  fastify.addHook("onSend", (request, reply, payload, done) => {
    setReaderCacheControl(reply, Boolean(request.authUserId), "public, max-age=60");
    done(null, payload);
  });

  fastify.get<{ Querystring: ProductSearchInput }>(
    "/products",
    {
      schema: {
        tags: ["catalog"],
        summary: "List published products (filter, sort, search, paginate)",
        operationId: "listCatalogProducts",
        querystring: productListQuerySchema,
        response: { 200: productListResponseSchema, 400: errorRef },
      },
    },
    getProducts,
  );

  fastify.get<{ Querystring: ProductSearchInput }>(
    "/facets",
    {
      schema: {
        tags: ["catalog"],
        summary: "Filter facets (available brands/colors/… with counts) for the current filter set",
        operationId: "listCatalogFacets",
        querystring: productQuerySchema,
        response: { 200: facetsResponseSchema, 400: errorRef },
      },
    },
    getFacets,
  );

  fastify.get<{ Params: { slug: string }; Querystring: { currency?: string } }>(
    "/products/:slug",
    {
      schema: {
        tags: ["catalog"],
        summary: "Get a single published product (full detail, references resolved)",
        operationId: "getCatalogProduct",
        params: slugParamsSchema,
        querystring: productCurrencyQuerySchema,
        response: { 200: publicEntrySchema, 400: errorRef, 404: errorRef },
      },
    },
    getProductBySlug,
  );

  fastify.get<{
    Params: { slug: string };
    Querystring: { option: string | string[]; currency?: string };
  }>(
    "/products/:slug/variant",
    {
      schema: {
        tags: ["catalog"],
        "x-stability": "experimental",
        summary: "Resolve the chosen options of a product to its one variant on sale, or null",
        operationId: "getCatalogProductVariant",
        params: slugParamsSchema,
        querystring: productVariantQuerySchema,
        response: { 200: productVariantResponseSchema, 400: errorRef, 404: errorRef },
      },
    },
    getProductVariant,
  );
}
