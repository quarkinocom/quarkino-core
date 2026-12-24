import type { FastifyInstance } from "fastify";
import { getTerms } from "../../controllers/taxonomy/admin-taxonomy.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  termListQuerySchema,
  termListResponseSchema,
} from "../../models/taxonomy/taxonomy.schemas.js";
import type { ListTermsQuery } from "../../services/taxonomy/term-admin.service.js";

/**
 * The terms of every vocabulary in one flat list (#222). Writing a term, and
 * one vocabulary's tree, stay under `/admin/taxonomies/{id}`.
 */
export default function adminTermRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Querystring: ListTermsQuery }>(
    "/",
    {
      onRequest: fastify.requirePermission("taxonomy.list", "GET /admin/terms"),
      schema: {
        tags: ["admin-taxonomies"],
        summary: "List the terms of every vocabulary (paginated)",
        operationId: "listTerms",
        "x-stability": "experimental",
        description:
          "For a picker whose choice may be a term of any vocabulary: a collection's member, a " +
          "campaign's target. `q` looks in the name and the slug, `ids` names the ones already " +
          "chosen, and each row says which vocabulary it is in.",
        security: [{ cookieAuth: [] }],
        querystring: termListQuerySchema,
        response: { 200: termListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getTerms,
  );
}
