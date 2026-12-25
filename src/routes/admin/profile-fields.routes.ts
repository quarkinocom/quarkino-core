import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  deactivateProfileFieldById,
  deleteProfileFieldById,
  getProfileFieldById,
  getProfileFields,
  patchProfileField,
  postProfileField,
} from "../../controllers/user/profile-field.controller.js";
import {
  createProfileFieldBodySchema,
  listProfileFieldsQuerySchema,
  profileFieldIdParamsSchema,
  profileFieldListResponseSchema,
  profileFieldResponseSchema,
  updateProfileFieldBodySchema,
} from "../../models/user/profile-field.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  CreateProfileFieldBody,
  UpdateProfileFieldBody,
} from "../../models/user/profile-field.types.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * What an instance asks its people (M35 T34.5a).
 *
 * Gated on `profile_fields.*`, its own resource — administering a person's
 * record and administering the shape of every person's record are different
 * rights, the same reason `order_workflow` is not a verb on `orders`.
 */
export default function adminProfileFieldRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("profile_fields.list", "profile_fields.list");
  const can_view = fastify.requirePermission("profile_fields.view", "profile_fields.view");
  const can_create = instanceWrite(fastify, "profile_fields.create", "profile_fields.create");
  const can_edit = instanceWrite(fastify, "profile_fields.edit", "profile_fields.edit");
  const can_destroy = instanceWrite(fastify, "profile_fields.destroy", "profile_fields.destroy");

  fastify.get<{ Querystring: { includeInactive?: boolean } & PageRequest }>(
    "/",
    {
      onRequest: can_list,
      config: { listCounts: { active: { isActive: true }, inactive: { isActive: false } } },
      schema: {
        tags: ["admin-profile-fields"],
        summary: "List profile field definitions (paginated)",
        operationId: "listProfileFields",
        security: [{ cookieAuth: [] }],
        querystring: listProfileFieldsQuerySchema,
        response: {
          200: profileFieldListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getProfileFields,
  );

  fastify.post<{ Body: CreateProfileFieldBody }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-profile-fields"],
        summary: "Declare a profile field",
        operationId: "createProfileField",
        description:
          "`type` is a field-registry key the `profile` surface accepts. `key` is the address of " +
          "the value inside the account's metadata and cannot be changed afterwards. Declaring a " +
          "field `unique` builds a database constraint, and is refused if existing answers " +
          "collide. Every answer is returned to the person it is about, whichever surface wrote it: on `GET /me/profile` and in their data export, because a person may read what is held about them (GDPR Art. 15). Do not declare a field whose answer they must not see (#1126).",
        security: [{ cookieAuth: [] }],
        body: createProfileFieldBodySchema,
        response: {
          201: profileFieldResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postProfileField,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-profile-fields"],
        summary: "Read one profile field definition",
        operationId: "getProfileField",
        security: [{ cookieAuth: [] }],
        params: profileFieldIdParamsSchema,
        response: {
          200: profileFieldResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getProfileFieldById,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateProfileFieldBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-profile-fields"],
        summary: "Update a profile field definition",
        operationId: "updateProfileField",
        description:
          "`key` is not updatable — it addresses every answer already stored. Every answer is returned to the person it is about, whichever surface wrote it: on `GET /me/profile` and in their data export, because a person may read what is held about them (GDPR Art. 15). Do not declare a field whose answer they must not see (#1126).",
        security: [{ cookieAuth: [] }],
        params: profileFieldIdParamsSchema,
        body: updateProfileFieldBodySchema,
        response: {
          200: profileFieldResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchProfileField,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/deactivate",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-profile-fields"],
        summary: "Retire a profile field, keeping the answers",
        operationId: "deactivateProfileField",
        security: [{ cookieAuth: [] }],
        params: profileFieldIdParamsSchema,
        response: {
          200: profileFieldResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deactivateProfileFieldById,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-profile-fields"],
        summary: "Delete a profile field definition",
        operationId: "deleteProfileField",
        description:
          "Refused while any account still answers it — deactivate instead, which retires the " +
          "question and keeps the answers.",
        security: [{ cookieAuth: [] }],
        params: profileFieldIdParamsSchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteProfileFieldById,
  );
}
