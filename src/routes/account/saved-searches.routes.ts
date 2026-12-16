import type { FastifyInstance } from "fastify";
import {
  deleteSavedSearchById,
  getSavedSearches,
  postSavedSearch,
  runSavedSearchById,
} from "../../controllers/content/saved-search.controller.js";
import {
  savedSearchBodySchema,
  savedSearchIdParamsSchema,
  savedSearchListSchema,
  savedSearchRunQuerySchema,
  savedSearchSchema,
} from "../../models/content/saved-search.schemas.js";
import { publicEntryListSchema } from "../../models/content/content-public.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * A visitor's kept searches (M66 T66.4, #433).
 *
 * 🔒 `fastify.authenticate` on every route, and that is D66.3a rather than
 * convenience: there is no anonymous variant of this feature. Saving for
 * somebody not signed in needs a durable identifier for them — a tracking
 * surface this product deliberately does not have — and a guest's saved list
 * vanishes with their cookies, which reads as a broken feature rather than a
 * privacy choice.
 */
export default function savedSearchRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/",
    {
      schema: {
        tags: ["account"],
        summary: "My saved searches",
        operationId: "listMySavedSearches",
        security: [{ cookieAuth: [] }],
        response: { 200: savedSearchListSchema, 401: errorRef },
      },
    },
    getSavedSearches,
  );

  fastify.post<{ Body: { name: string; typeKey: string; filters: Record<string, unknown> } }>(
    "/",
    {
      schema: {
        tags: ["account"],
        summary: "Keep a search",
        operationId: "createMySavedSearch",
        description:
          "The filters are stored as STRUCTURED data validated against the filter registry, " +
          "never as a raw query string \\u2014 a stored query string is a stored parser. Saving " +
          "the same name twice updates it rather than collecting two.",
        security: [{ cookieAuth: [] }],
        body: savedSearchBodySchema,
        response: { 200: savedSearchSchema, 400: errorRef, 401: errorRef, 409: errorRef },
      },
    },
    postSavedSearch,
  );

  fastify.get<{ Params: { id: string }; Querystring: { page?: number; pageSize?: number } }>(
    "/:id/run",
    {
      schema: {
        tags: ["account"],
        summary: "Run a saved search",
        operationId: "runMySavedSearch",
        description:
          "Re-authorised at execution: no permission snapshot and no cached result set. A " +
          "search saved in March returns what the viewer may see today. A filter that has " +
          "since been retired or made admin-only REFUSES with that filter's key rather than " +
          "being dropped \\u2014 dropping a clause is how a saved search silently widens.",
        security: [{ cookieAuth: [] }],
        params: savedSearchIdParamsSchema,
        querystring: savedSearchRunQuerySchema,
        response: {
          200: publicEntryListSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
        },
      },
    },
    runSavedSearchById,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags: ["account"],
        summary: "Forget a saved search",
        operationId: "deleteMySavedSearch",
        security: [{ cookieAuth: [] }],
        params: savedSearchIdParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 404: errorRef },
      },
    },
    deleteSavedSearchById,
  );
}
