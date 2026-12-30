import type { FastifyInstance } from "fastify";
import {
  deleteFieldById,
  getFieldById,
  getFieldForms,
  getFields,
  patchField,
  postField,
} from "../../controllers/form/form-admin.controller.js";
import {
  createFieldBodySchema,
  fieldListResponseSchema,
  fieldResponseSchema,
  fieldUsageResponseSchema,
  idParamsSchema,
  listFieldsQuerySchema,
  updateFieldBodySchema,
} from "../../models/form/form.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  CreateFieldBody,
  ListFieldsQuery,
  UpdateFieldBody,
} from "../../models/form/form.types.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * Admin CRUD for the shared pool of reusable field definitions. Every route is
 * admin-guarded. `GET /` is the field picker the form builder reads from.
 */
export default function adminFormFieldRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("forms.list", "forms.list");
  const can_create = fastify.requirePermission("forms.create", "forms.create");
  const can_view = fastify.requirePermission("forms.view", "forms.view");
  const can_edit = fastify.requirePermission("forms.edit", "forms.edit");
  const can_destroy = fastify.requirePermission("forms.destroy", "forms.destroy");

  fastify.get<{ Querystring: ListFieldsQuery & PageRequest }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin"],
        summary: "List field definitions, the form-builder field picker (paginated)",
        operationId: "listFormFields",
        description:
          "The reusable field vocabulary, instance-wide. `isActive` omitted returns both active " +
          "and retired definitions — retiring a field is a flag, and this is the screen that " +
          "brings one back.",
        security: [{ cookieAuth: [] }],
        querystring: listFieldsQuerySchema,
        response: { 200: fieldListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getFields,
  );

  fastify.post<{ Body: CreateFieldBody }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin"],
        summary: "Create a field definition",
        operationId: "createFormField",
        "x-instance-only": "all_orgs",
        description:
          "Creates a reusable field. Choice types (SELECT/MULTISELECT/RADIO) require at least one " +
          "option; `key` must be unique.",
        security: [{ cookieAuth: [] }],
        body: createFieldBodySchema,
        response: {
          201: fieldResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postField,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin"],
        summary: "Get a field definition",
        operationId: "getFormField",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: { 200: fieldResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getFieldById,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/forms",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin"],
        summary: "Which forms use this question",
        operationId: "listFormFieldForms",
        description:
          "Asked before a question is changed or deleted: the forms of the caller's organisation " +
          "that carry it, with each form's status and whether it makes the question required. " +
          "`total` is the real number; `forms` is bounded at 200. The question is the " +
          "instance's and the forms are an organisation's, so a company's operator reads only " +
          "its own.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: { 200: fieldUsageResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getFieldForms,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateFieldBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin"],
        summary: "Update a field definition",
        operationId: "updateFormField",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: updateFieldBodySchema,
        response: {
          200: fieldResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchField,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin"],
        summary: "Delete a field definition",
        operationId: "deleteFormField",
        "x-instance-only": "all_orgs",
        description: "Fails with 409 if the field is still assigned to any form.",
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
    deleteFieldById,
  );
}
