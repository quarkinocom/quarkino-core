import type { FastifyInstance } from "fastify";
import {
  deleteFieldSet,
  getFieldSet,
  getFieldSets,
  patchFieldSet,
  postFieldSet,
} from "../../controllers/content/field-set.controller.js";
import {
  createFieldSetBodySchema,
  fieldSetErrors,
  fieldSetReadErrors,
  fieldSetIdParamsSchema,
  fieldSetListResponseSchema,
  fieldSetResponseSchema,
  listFieldSetsQuerySchema,
  updateFieldSetBodySchema,
} from "../../models/content/field-set.schemas.js";
import type { FieldSetInput } from "../../services/content/field-set.service.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Named, reusable field shapes (M58 T58.4, #193).
 *
 * Gated on `content_types.*`, the same resource the field VOCABULARY is gated
 * on: a set is a composition of that vocabulary, and somebody who may define
 * what a field is may define what an address is. A separate resource would be a
 * permission nobody grants — which is #691, and T58.3 already pays for it once.
 */
export default function adminFieldSetRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("content_types.list", "content_types.list");
  const can_view = fastify.requirePermission("content_types.view", "content_types.view");
  const can_create = fastify.requirePermission("content_types.create", "content_types.create");
  const can_edit = fastify.requirePermission("content_types.edit", "content_types.edit");
  const can_destroy = fastify.requirePermission("content_types.destroy", "content_types.destroy");

  fastify.get<{ Querystring: { includeInactive?: boolean } }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-field-sets"],
        summary: "List field sets",
        operationId: "listFieldSets",
        security: [{ cookieAuth: [] }],
        querystring: listFieldSetsQuerySchema,
        response: { 200: fieldSetListResponseSchema, ...fieldSetReadErrors },
      },
    },
    getFieldSets,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-field-sets"],
        summary: "One field set, with its members and how many definitions applied it",
        operationId: "getFieldSet",
        security: [{ cookieAuth: [] }],
        params: fieldSetIdParamsSchema,
        response: { 200: fieldSetResponseSchema, ...fieldSetReadErrors },
      },
    },
    getFieldSet,
  );

  fastify.post<{ Body: FieldSetInput & { key: string; name: string } }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-field-sets"],
        summary: "Create a field set",
        operationId: "createFieldSet",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        body: createFieldSetBodySchema,
        response: { 201: fieldSetResponseSchema, ...fieldSetErrors },
      },
    },
    postFieldSet,
  );

  fastify.patch<{ Params: { id: string }; Body: FieldSetInput & { force?: boolean } }>(
    "/:id",
    {
      onRequest: can_edit,
      // Tighter than the global tier: one edit re-applies the set to every
      // definition that named it and counts the stored values behind each
      // removed member, so the cost is proportional to the instance rather than
      // to the request.
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        tags: ["admin-field-sets"],
        summary: "Change a field set and re-apply it everywhere it is used",
        operationId: "updateFieldSet",
        "x-instance-only": "all_orgs",
        description:
          "A member that gains: applied, and existing values stay valid. A member that is " +
          "REMOVED while entries still answer it: refused unless `force`, and the stored values " +
          "are retained-and-unreachable rather than deleted. A member whose TYPE changes: " +
          "refused outright, with no force path — a stored value reinterpreted as another type " +
          "is a silent change of meaning.",
        security: [{ cookieAuth: [] }],
        params: fieldSetIdParamsSchema,
        body: updateFieldSetBodySchema,
        response: { 200: fieldSetResponseSchema, ...fieldSetErrors },
      },
    },
    patchFieldSet,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-field-sets"],
        summary: "Delete a field set no definition applies",
        operationId: "deleteFieldSet",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        params: fieldSetIdParamsSchema,
        response: { 204: { type: "null" }, ...fieldSetReadErrors, 409: errorRef },
      },
    },
    deleteFieldSet,
  );
}
