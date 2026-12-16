import type { FastifyInstance } from "fastify";
import { getSearch } from "../../controllers/search/search.controller.js";
import { searchQuerySchema, searchResponseSchema } from "../../models/search/search.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Unified public search (M17) — ranked full-text results across searchable
 * content entries and active taxonomy terms. Tokenless, cacheable, never sets a
 * cookie. Responses carry a short public `Cache-Control` + an ETag.
 */
export default function searchRoutes(fastify: FastifyInstance) {
  fastify.addHook("onSend", (_request, reply, payload, done) => {
    if (typeof reply.getHeader("Cache-Control") !== "string") {
      reply.header("Cache-Control", "public, max-age=60");
    }
    done(null, payload);
  });

  fastify.get(
    "/",
    {
      schema: {
        tags: ["search"],
        summary: "Search content entries + taxonomy terms (ranked, with snippets)",
        operationId: "searchContent",
        querystring: searchQuerySchema,
        response: { 200: searchResponseSchema, 304: { type: "null" }, 400: errorRef },
      },
    },
    getSearch,
  );
}
