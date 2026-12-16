import type { FastifyInstance } from "fastify";
import {
  explainPermissionDenial,
  getPermissionCatalog,
} from "../../controllers/admin/admin-permissions.controller.js";
import {
  permissionCatalogResponseSchema,
  permissionExplainQuerySchema,
  permissionExplainResponseSchema,
} from "../../models/admin/permission.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The permission catalog, for the panel's matrix (M33 T33.2d).
 *
 * Behind `roles.view`: seeing which permissions exist is part of administering
 * roles, and an operator who may not look at roles has no use for the grid.
 */
export default function adminPermissionRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get(
    "/permissions",
    {
      onRequest: fastify.requirePermission("roles.view", "GET /admin/permissions"),
      schema: {
        tags: ["admin-roles"],
        summary: "The permission catalog, grouped for the panel's matrix",
        operationId: "listPermissions",
        description:
          "Generated from the resource registry plus the content types that exist right now, so a " +
          "type created a moment ago is included. Labels are localised; a missing translation " +
          "degrades to the English baseline. Developer-tier rows are FLAGGED, not omitted — the " +
          "panel decides whether to hide or disable them. Never paginated: a catalog is not a list.",
        security: [{ cookieAuth: [] }],
        response: { 200: permissionCatalogResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getPermissionCatalog,
  );

  fastify.get(
    "/permissions/explain",
    {
      onRequest: fastify.requirePermission("roles.view", "GET /admin/permissions/explain"),
      schema: {
        tags: ["admin-roles"],
        summary: "Why is this permission allowed or denied for this account?",
        operationId: "explainPermission",
        description:
          "Re-runs the decision the route gate makes — same functions, same order — and names " +
          "the FIRST thing that refused, plus the capabilities that would fix it. Answers both " +
          "ways: `granted` is the QA half. Asking about somebody other than yourself also " +
          "requires `users.view`. The subject is named with the closed actor shape and nothing " +
          "else, so an explanation never discloses more than the 403 it explains.",
        security: [{ cookieAuth: [] }],
        querystring: permissionExplainQuerySchema,
        response: {
          200: permissionExplainResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    explainPermissionDenial,
  );
}
