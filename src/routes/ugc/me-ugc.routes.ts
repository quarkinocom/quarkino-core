import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import {
  editUgcBodySchema,
  myUgcListSchema,
  myUgcQuerySchema,
  ownUgcPostSchema,
  ugcIdParamsSchema,
} from "../../models/ugc/ugc.schemas.js";
import { deleteMyUgc, getMyUgc, patchMyUgc } from "../../controllers/ugc/ugc.controller.js";

/**
 * The signed-in customer's own UGC (M24 T24.3), mounted under `/me/ugc`. Every
 * route is scoped to the caller — another user's post reads as 404. A post is
 * editable only while PENDING and within the type's edit window.
 */
export default function meUgcRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/",
    {
      schema: {
        tags: ["ugc"],
        summary: "List my reviews & comments (any status)",
        operationId: "listMyUgcPosts",
        security: [{ cookieAuth: [] }],
        querystring: myUgcQuerySchema,
        response: { 200: myUgcListSchema, 400: errorRef, 401: errorRef },
      },
    },
    getMyUgc,
  );

  fastify.patch<{ Params: { id: string }; Body: { bodySource: string } }>(
    "/:id",
    {
      schema: {
        tags: ["ugc"],
        summary: "Edit my post (only while pending + within the edit window)",
        operationId: "updateMyUgcPost",
        security: [{ cookieAuth: [] }],
        params: ugcIdParamsSchema,
        body: editUgcBodySchema,
        response: {
          200: ownUgcPostSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchMyUgc,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags: ["ugc"],
        summary: "Delete my post",
        operationId: "deleteMyUgcPost",
        security: [{ cookieAuth: [] }],
        params: ugcIdParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 404: errorRef },
      },
    },
    deleteMyUgc,
  );
}
