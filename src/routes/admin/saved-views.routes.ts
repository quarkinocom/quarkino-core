import type { FastifyInstance } from "fastify";
import type { SavedViewScope } from "../../generated/prisma/enums.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import {
  createSavedViewBodySchema,
  listSavedViewsQuerySchema,
  savedViewIdParamsSchema,
  savedViewListResponseSchema,
  savedViewResponseSchema,
  updateSavedViewBodySchema,
} from "../../models/admin/saved-view.schemas.js";
import {
  deleteSavedViewById,
  getSavedViews,
  patchSavedView,
  postSavedView,
  postSavedViewDefault,
} from "../../controllers/admin/admin-saved-view.controller.js";

/**
 * Per-admin saved views (M21 T21.4). Any authenticated admin may call these; the
 * service gates each request on the target resource's capability and restricts
 * mutations to the view's owner.
 */
export default function adminSavedViewRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Querystring: { resource: string } & PageRequest }>(
    "/",
    {
      schema: {
        tags: ["admin-saved-views"],
        summary: "List the saved views visible to the admin for a resource",
        operationId: "listSavedViews",
        description:
          "The views of the list `users` are for an operator who speaks for the instance, as that " +
          "list is: anyone else is 403 `user.instance_only`.",
        security: [{ cookieAuth: [] }],
        querystring: listSavedViewsQuerySchema,
        response: { 200: savedViewListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getSavedViews,
  );

  fastify.post<{
    Body: {
      resource: string;
      name: string;
      query: unknown;
      scope?: SavedViewScope;
      isDefault?: boolean;
    };
  }>(
    "/",
    {
      schema: {
        tags: ["admin-saved-views"],
        summary: "Create a saved view",
        operationId: "createSavedView",
        description:
          "The views of the list `users` are for an operator who speaks for the instance, as that " +
          "list is: anyone else is 403 `user.instance_only`.",
        security: [{ cookieAuth: [] }],
        body: createSavedViewBodySchema,
        response: {
          201: savedViewResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          // A report favourite naming a report the caller cannot run (#406).
          422: errorRef,
        },
      },
    },
    postSavedView,
  );

  fastify.patch<{
    Params: { id: string };
    Body: { name?: string; query?: unknown; scope?: SavedViewScope };
  }>(
    "/:id",
    {
      schema: {
        tags: ["admin-saved-views"],
        summary: "Update a saved view (owner only)",
        operationId: "updateSavedView",
        security: [{ cookieAuth: [] }],
        params: savedViewIdParamsSchema,
        body: updateSavedViewBodySchema,
        response: {
          200: savedViewResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          // A report favourite re-pointed at a report the caller cannot run (#406).
          422: errorRef,
        },
      },
    },
    patchSavedView,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags: ["admin-saved-views"],
        summary: "Delete a saved view (owner only)",
        operationId: "deleteSavedView",
        security: [{ cookieAuth: [] }],
        params: savedViewIdParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteSavedViewById,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/default",
    {
      schema: {
        tags: ["admin-saved-views"],
        summary: "Make a saved view the default for its audience (owner only)",
        operationId: "makeSavedViewDefault",
        security: [{ cookieAuth: [] }],
        params: savedViewIdParamsSchema,
        response: {
          200: savedViewResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postSavedViewDefault,
  );
}
