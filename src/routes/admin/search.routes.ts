import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import {
  adminSearchQuerySchema,
  adminSearchResponseSchema,
} from "../../models/admin/admin-search.schemas.js";
import { getAdminSearch } from "../../controllers/admin/admin-search.controller.js";

/**
 * Global admin search (M21 T21.3). Any authenticated admin may call it; each
 * provider is capability-gated inside the service (a forbidden provider never
 * runs), so no per-route capability guard is needed.
 */
export default function adminSearchRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{
    Querystring: { q?: string; types?: string; contentType?: string; limit?: number };
  }>(
    "/",
    {
      schema: {
        tags: ["admin-search"],
        summary: "Global back-office search (capability-scoped, deep-linked)",
        operationId: "searchBackOffice",
        security: [{ cookieAuth: [] }],
        querystring: adminSearchQuerySchema,
        response: {
          200: adminSearchResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getAdminSearch,
  );
}
