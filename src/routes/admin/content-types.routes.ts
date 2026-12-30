import { instanceOnly } from "../../plugins/instance-guard.js";
import { TYPES_ARE_THE_INSTANCES } from "../../services/content/content-type-admin.service.js";
import type { FastifyInstance } from "fastify";
import {
  deleteTypeField,
  patchTypeField,
  getContentTypeById,
  getContentTypes,
  patchContentType,
  patchTypeFieldOrder,
  postContentType,
  postTypeField,
} from "../../controllers/content/content-admin.controller.js";
import {
  attachFieldBodySchema,
  updateAttachedFieldBodySchema,
  contentTypeListResponseSchema,
  listContentTypesQuerySchema,
  contentTypeResponseSchema,
  detachFieldResponseSchema,
  createContentTypeBodySchema,
  idParamsSchema,
  reorderFieldsBodySchema,
  typeFieldParamsSchema,
  updateContentTypeBodySchema,
} from "../../models/content/content-admin.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { ContentTypeKind } from "../../generated/prisma/enums.js";
import type {
  AttachFieldBody,
  UpdateAttachedFieldBody,
  CreateContentTypeBody,
  ReorderFieldsBody,
  UpdateContentTypeBody,
} from "../../models/content/content-admin.types.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * Admin CRUD for content types and their field assignments. `key` and `kind`
 * are set at create time and immutable afterwards. Every route is admin-guarded.
 */
export default function adminContentTypeRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("content_types.list", "content_types.list");
  const can_create = fastify.requirePermission("content_types.create", "content_types.create");
  const can_view = fastify.requirePermission("content_types.view", "content_types.view");
  const can_edit = fastify.requirePermission("content_types.edit", "content_types.edit");
  const can_destroy = fastify.requirePermission("content_types.destroy", "content_types.destroy");

  fastify.get<{ Querystring: { kind?: ContentTypeKind } & PageRequest }>(
    "/",
    {
      onRequest: can_list,
      config: { listCounts: { active: { isActive: true }, inactive: { isActive: false } } },
      schema: {
        tags: ["admin-content"],
        summary: "List content types (optionally filtered by kind, paginated)",
        operationId: "listContentTypes",
        security: [{ cookieAuth: [] }],
        querystring: listContentTypesQuerySchema,
        response: {
          200: contentTypeListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getContentTypes,
  );

  fastify.post<{ Body: CreateContentTypeBody }>(
    "/",
    {
      onRequest: [can_create, instanceOnly("content_types.create", TYPES_ARE_THE_INSTANCES)],
      schema: {
        tags: ["admin-content"],
        summary: "Create a content type",
        operationId: "createContentType",
        description: "`key` and `kind` are immutable after creation. `key` must be unique.",
        security: [{ cookieAuth: [] }],
        body: createContentTypeBodySchema,
        response: {
          201: contentTypeResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          // Nothing here answers an unprocessable entity: the body has no
          // `config` (AJV refuses one with a 400), and nothing else on the path
          // validates a value. #1099 declared one on the belief that create
          // reached the PATCH's normaliser. It does not, and a comment beside
          // another function hid that from `declared-status-reach` (M71 T71.8).
          409: errorRef,
        },
      },
    },
    postContentType,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "Get a content type with its ordered fields",
        operationId: "getContentType",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: { 200: contentTypeResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getContentTypeById,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateContentTypeBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Update a content type (name/description/routable/active — never key or kind)",
        operationId: "updateContentType",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: updateContentTypeBodySchema,
        response: {
          200: contentTypeResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchContentType,
  );

  // `.edit` for the same reason as the deactivate route (#865): the row this
  // changes is the CONTENT TYPE — it is what the response returns — and
  // composing an existing type is the maintenance verb, not the creation one.
  // It matches `PATCH /:id/fields/reorder`, which is the same kind of change to
  // the same field set.
  //
  // The detach below deliberately stays `.destroy`. Removing a field from a
  // live type is the one operation here that cannot be undone by repeating the
  // opposite one — the entry data keyed on it does not come back — so it keeps
  // the stronger declaration rather than being swept into `.edit` for symmetry.
  fastify.post<{ Params: { id: string }; Body: AttachFieldBody }>(
    "/:id/fields",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Attach a field to a content type",
        operationId: "attachContentTypeField",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: attachFieldBodySchema,
        response: {
          200: contentTypeResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postTypeField,
  );

  fastify.patch<{ Params: { id: string }; Body: ReorderFieldsBody }>(
    "/:id/fields/reorder",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Reorder a content type's fields",
        operationId: "reorderContentTypeFields",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: reorderFieldsBodySchema,
        response: {
          200: contentTypeResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchTypeFieldOrder,
  );

  fastify.patch<{ Params: { id: string; fieldId: string }; Body: UpdateAttachedFieldBody }>(
    "/:id/fields/:fieldId",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Change a field where it is attached",
        operationId: "updateContentTypeField",
        "x-instance-only": "all_orgs",
        description:
          "Whether it is required, its label here, its group, its condition and its two " +
          "permissions, without detaching it, so also when another field's condition, a " +
          "computation or a relation names it. What is left out stays as it is and `null` clears. " +
          "Entries already saved are not judged again: one that lacks a field made required is " +
          "refused at its next save. The computation and the position are not changed here " +
          "(`reorder` places the fields). A field that is not attached is a 404.",
        security: [{ cookieAuth: [] }],
        params: typeFieldParamsSchema,
        body: updateAttachedFieldBodySchema,
        response: {
          200: contentTypeResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchTypeField,
  );

  fastify.delete<{ Params: { id: string; fieldId: string } }>(
    "/:id/fields/:fieldId",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-content"],
        summary: "Detach a field from a content type",
        operationId: "detachContentTypeField",
        "x-instance-only": "all_orgs",
        description:
          "The values stay. Detaching a field leaves this type's entries holding whatever was " +
          "stored at its key, unreferenced rather than destroyed, and a re-attach reaches them " +
          "again — so `orphanedValues` reports how many of THIS type's entries are in that state. " +
          "The operator asked for the removal, so it is reported rather than refused; the count is " +
          "what makes the consequence visible at the moment it happens. Scoped to this type: a " +
          "field definition is shared, and detaching it here changes nothing for any other type " +
          "that uses it. A field that is not attached is a 404, not a successful no-op.",
        security: [{ cookieAuth: [] }],
        params: typeFieldParamsSchema,
        response: {
          200: detachFieldResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteTypeField,
  );
}
