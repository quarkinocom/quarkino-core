import type { FastifyInstance } from "fastify";
import { setReaderCacheControl } from "../../utils/vary.js";
import { getSuggestions } from "../../controllers/catalog/catalog-suggest.controller.js";
import {
  suggestQuerySchema,
  suggestResponseSchema,
} from "../../models/catalog/catalog-suggest.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The shop's search box, while a person types (live suggestions). Public and
 * read-only, mounted under `/catalog` beside the product list it previews; a
 * signed-in buyer's answer holds their own prices and members-only products,
 * so it is cached as the list is (F-057).
 */
export default function catalogSuggestRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateOptional);
  fastify.addHook("onSend", (request, reply, payload, done) => {
    setReaderCacheControl(reply, Boolean(request.authUserId), "public, max-age=60");
    done(null, payload);
  });

  fastify.get<{ Querystring: { q: string; limit?: number; currency?: string } }>(
    "/suggest",
    {
      schema: {
        tags: ["catalog"],
        summary: "Suggest collections and products for what is being typed into the shop's search",
        operationId: "suggestCatalog",
        querystring: suggestQuerySchema,
        response: { 200: suggestResponseSchema, 400: errorRef },
      },
    },
    getSuggestions,
  );
}
