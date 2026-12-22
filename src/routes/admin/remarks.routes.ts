import type { FastifyInstance } from "fastify";
import {
  deleteRemarkById,
  getRemarkThread,
  getRemarks,
  patchRemark,
  postRemark,
} from "../../controllers/admin/admin-remark.controller.js";
import {
  createRemarkBodySchema,
  listRemarksQuerySchema,
  remarkIdParamsSchema,
  remarkListResponseSchema,
  remarkWriteResponseSchema,
  remarkTargetParamsSchema,
  remarkThreadResponseSchema,
  updateRemarkBodySchema,
} from "../../models/remarks/remark.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * Internal remarks (M37 T37.3a).
 *
 * Every route is reached through a TARGET, and the capability required is the
 * target's own — so remarks on a record you may not read are unreachable by
 * construction rather than by a second check that could be forgotten. The
 * customer-facing side of the guarantee is T37.3b's scan, which is where the
 * real risk lives: an internal note leaking into a customer response.
 */
export default function adminRemarkRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Params: { targetType: string; targetId: string }; Querystring: PageRequest }>(
    "/:targetType/:targetId",
    {
      schema: {
        tags: ["admin-remarks"],
        summary: "List a record's internal remarks (pinned first)",
        operationId: "listRemarks",
        security: [{ cookieAuth: [] }],
        params: remarkTargetParamsSchema,
        querystring: listRemarksQuerySchema,
        response: {
          200: remarkListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getRemarks,
  );

  fastify.post<{
    Params: { targetType: string; targetId: string };
    Body: { body: string; parentId?: string; isPinned?: boolean };
  }>(
    "/:targetType/:targetId",
    {
      schema: {
        tags: ["admin-remarks"],
        summary: "Write an internal remark on a record",
        operationId: "createRemark",
        security: [{ cookieAuth: [] }],
        params: remarkTargetParamsSchema,
        body: createRemarkBodySchema,
        response: {
          201: remarkWriteResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postRemark,
  );

  fastify.get<{ Params: { id: string } }>(
    "/threads/:id",
    {
      schema: {
        tags: ["admin-remarks"],
        summary: "Read a whole remark thread",
        operationId: "getRemarkThread",
        description:
          "The whole thread, oldest first, asked with the id of ANY remark in it — a reply's id " +
          "is resolved to its thread's root. One indexed query: the thread root is denormalised " +
          "onto every row of the chain, so this never walks `parentId` recursively.",
        security: [{ cookieAuth: [] }],
        params: remarkIdParamsSchema,
        response: {
          200: remarkThreadResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getRemarkThread,
  );

  fastify.patch<{ Params: { id: string }; Body: { body?: string; isPinned?: boolean } }>(
    "/:id",
    {
      schema: {
        tags: ["admin-remarks"],
        summary: "Edit or pin one's own remark",
        operationId: "updateRemark",
        security: [{ cookieAuth: [] }],
        params: remarkIdParamsSchema,
        body: updateRemarkBodySchema,
        response: {
          200: remarkWriteResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchRemark,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags: ["admin-remarks"],
        summary: "Delete one's own remark, with every answer under it",
        operationId: "deleteRemark",
        security: [{ cookieAuth: [] }],
        params: remarkIdParamsSchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteRemarkById,
  );
}
