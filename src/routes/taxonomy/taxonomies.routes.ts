import type { FastifyInstance } from "fastify";
import { getTaxonomyTree, getTermPage } from "../../controllers/taxonomy/taxonomy.controller.js";
import {
  publicTaxonomyResponseSchema,
  publicTermPageResponseSchema,
  taxonomyKeyParamsSchema,
  termPageQuerySchema,
  termPathParamsSchema,
} from "../../models/taxonomy/taxonomy.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Public taxonomy reads — the tokenless calls the storefront uses for category
 * and tag pages. `GET /taxonomies/:key` returns the active term tree with facet
 * counts; `GET /taxonomies/:key/terms/:slug` returns a term page (breadcrumb,
 * children, and a paginated list of published entries, optionally over the whole
 * subtree). Cacheable; only active terms/entries are exposed.
 */
export default function taxonomyRoutes(fastify: FastifyInstance) {
  const tag = "taxonomies";

  fastify.get<{ Params: { key: string } }>(
    "/:key",
    {
      schema: {
        tags: [tag],
        summary: "Get a taxonomy's active term tree (with facet counts)",
        operationId: "getPublicTaxonomy",
        params: taxonomyKeyParamsSchema,
        response: { 200: publicTaxonomyResponseSchema, 304: { type: "null" }, 404: errorRef },
      },
    },
    getTaxonomyTree,
  );

  fastify.get<{
    Params: { key: string; slug: string };
    Querystring: { includeSubtree?: boolean; page?: number; pageSize?: number };
  }>(
    "/:key/terms/:slug",
    {
      schema: {
        tags: [tag],
        summary: "Get a term page: breadcrumb + children + published entries",
        operationId: "getPublicTaxonomyTerm",
        params: termPathParamsSchema,
        querystring: termPageQuerySchema,
        response: {
          200: publicTermPageResponseSchema,
          304: { type: "null" },
          400: errorRef,
          404: errorRef,
        },
      },
    },
    getTermPage,
  );
}
