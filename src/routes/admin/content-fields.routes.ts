import type { FastifyInstance } from "fastify";
import {
  deactivateContentFieldById,
  deleteContentFieldById,
  getContentFieldById,
  getContentFields,
  patchContentField,
  postContentField,
} from "../../controllers/content/content-admin.controller.js";
import {
  contentFieldListResponseSchema,
  listContentFieldsQuerySchema,
  contentFieldResponseSchema,
  createContentFieldBodySchema,
  idParamsSchema,
  updateContentFieldBodySchema,
} from "../../models/content/content-admin.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  CreateContentFieldBody,
  UpdateContentFieldBody,
} from "../../models/content/content-admin.types.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * Admin CRUD for the reusable content-field pool. Every route is admin-guarded.
 * `GET /` is the field picker the content-type builder reads from.
 */
export default function adminContentFieldRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("content_types.list", "content_types.list");
  const can_create = fastify.requirePermission("content_types.create", "content_types.create");
  const can_view = fastify.requirePermission("content_types.view", "content_types.view");
  const can_edit = fastify.requirePermission("content_types.edit", "content_types.edit");
  const can_destroy = fastify.requirePermission("content_types.destroy", "content_types.destroy");

  fastify.get<{ Querystring: { includeInactive?: boolean } & PageRequest }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-content"],
        summary: "List content field definitions, the content-type field picker (paginated)",
        operationId: "listContentFields",
        security: [{ cookieAuth: [] }],
        querystring: listContentFieldsQuerySchema,
        response: {
          200: contentFieldListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getContentFields,
  );

  fastify.post<{ Body: CreateContentFieldBody }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-content"],
        summary: "Create a content field definition",
        operationId: "createContentField",
        "x-instance-only": "all_orgs",
        description:
          "SELECT/MULTISELECT require options, or `optionsFrom` naming a list an enabled module " +
          "offers and no options of their own; REFERENCE requires refContentTypeKey; GROUP requires " +
          "sub-fields (nesting up to 2 levels). `key` must be unique.",
        security: [{ cookieAuth: [] }],
        body: createContentFieldBodySchema,
        response: {
          201: contentFieldResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postContentField,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "Get a content field definition",
        operationId: "getContentField",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: { 200: contentFieldResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getContentFieldById,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateContentFieldBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Update a content field definition",
        operationId: "updateContentField",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: updateContentFieldBodySchema,
        response: {
          200: contentFieldResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchContentField,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-content"],
        summary: "Delete a content field (blocked if attached to any content type)",
        operationId: "deleteContentField",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: {
          204: { type: "null" },
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteContentFieldById,
  );

  // `.edit`, not `.create` (#865). Deactivating changes a field that already
  // exists — the same kind of change `PATCH /:id` makes to the same row — and
  // the verb is the one a role would be granted in order to MAINTAIN the
  // catalogue rather than extend it. Unobservable today, because all five
  // `content_types` actions expand from the single `content:manage`; it becomes
  // a live boundary the day the fine permissions are grantable, which is the
  // stated direction in `legacy-aliases.ts`.
  fastify.post<{ Params: { id: string } }>(
    "/:id/deactivate",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Deactivate a content field (keeps it out of the picker, preserves history)",
        operationId: "deactivateContentField",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: { 200: contentFieldResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deactivateContentFieldById,
  );
}
