import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import {
  navPreferencesBodySchema,
  navigationQuerySchema,
  navigationResponseSchema,
} from "../../models/admin/admin-nav.schemas.js";
import {
  getNavigation,
  putNavPreferences,
} from "../../controllers/admin/admin-navigation.controller.js";

/**
 * The admin sidebar (M21 T21.1). Any authenticated admin may open it; the tree
 * is self-filtered to their capabilities, so no per-route capability guard is
 * needed (like `/admin/me` and `/admin/dashboard`).
 */
export default function adminNavigationRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Querystring: { badges?: boolean } }>(
    "/",
    {
      schema: {
        tags: ["admin-navigation"],
        summary: "The admin's capability-filtered sidebar with live badges",
        operationId: "getNavigation",
        security: [{ cookieAuth: [] }],
        querystring: navigationQuerySchema,
        response: {
          200: navigationResponseSchema,
          304: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getNavigation,
  );

  fastify.put<{
    Body: { pinned?: string[]; hidden?: string[]; order?: Record<string, string[]> };
  }>(
    "/preferences",
    {
      schema: {
        tags: ["admin-navigation"],
        summary: "Save the admin's sidebar preferences (pin / hide / reorder)",
        operationId: "saveNavigationPreferences",
        security: [{ cookieAuth: [] }],
        body: navPreferencesBodySchema,
        response: {
          200: navigationResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    putNavPreferences,
  );
}
