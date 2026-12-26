import type { FastifyInstance } from "fastify";
import { withLabelsOnDetail } from "../../models/labels/label.schemas.js";
import {
  deleteFormById,
  getFormById,
  getForms,
  patchForm,
  postForm,
} from "../../controllers/form/form-admin.controller.js";
import { getFormSubmissionsExport } from "../../controllers/form/form-submission.controller.js";
import {
  createFormBodySchema,
  formListResponseSchema,
  formDetailResponseSchema,
  formResponseSchema,
  idParamsSchema,
  updateFormBodySchema,
} from "../../models/form/form.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { inlineExportPendingSchema } from "../../models/export/export.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import type { CreateFormBody, UpdateFormBody } from "../../models/form/form.types.js";
import { formListQuerySchema } from "../../models/list.schemas.js";

/**
 * Admin CRUD for forms. A form picks fields from the shared pool via the
 * `fields` assignment array (fieldId + per-form order/required/label). Every
 * route is admin-guarded.
 */
export default function adminFormRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("forms.list", "forms.list");
  const can_create = fastify.requirePermission("forms.create", "forms.create");
  const can_view = fastify.requirePermission("forms.view", "forms.view");
  const can_edit = fastify.requirePermission("forms.edit", "forms.edit");
  const can_destroy = fastify.requirePermission("forms.destroy", "forms.destroy");
  // What the EXPORTER enforces, now also what the route declares (#848).
  const can_export_submissions = fastify.requirePermission(
    "submissions.export",
    "submissions.export",
  );

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      onRequest: can_list,
      config: {
        listCounts: {
          drafts: { status: "DRAFT" },
          published: { status: "PUBLISHED" },
          disabled: { status: "DISABLED" },
        },
      },
      schema: {
        tags: ["admin"],
        summary: "List all forms (paginated)",
        operationId: "listForms",
        querystring: formListQuerySchema,
        security: [{ cookieAuth: [] }],
        response: { 200: formListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getForms,
  );

  fastify.post<{ Body: CreateFormBody }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin"],
        summary: "Create a form",
        operationId: "createForm",
        description:
          "Creates a form and assigns fields from the shared pool. `slug` must be unique; every " +
          "assigned fieldId must exist and appear once.",
        security: [{ cookieAuth: [] }],
        body: createFormBodySchema,
        response: {
          201: formResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postForm,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin"],
        summary: "Get a form with its fields",
        operationId: "getForm",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: {
          200: withLabelsOnDetail(formDetailResponseSchema),
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getFormById,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateFormBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin"],
        summary: "Update a form",
        operationId: "updateForm",
        description:
          "Updates form settings and, when `fields` is provided, atomically replaces the whole " +
          "field set with the given assignment list.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: updateFormBodySchema,
        response: {
          200: formResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchForm,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin"],
        summary: "Delete a form",
        operationId: "deleteForm",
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
    deleteFormById,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/submissions/export",
    {
      // `submissions.export`, not `forms.view` (#848).
      //
      // The route declared `forms.view` and the EXPORTER enforced
      // `submissions.export` inside `requestExport`, so the route guard passed
      // and a second, undeclared guard refused. `x-permission` — the field the
      // inventory and every QA bundle read — carried the wrong one, which is
      // the exact failure M30 T30.2 added it to prevent: "a matrix that does
      // not name the permission produces a test that grants the wrong thing and
      // passes for the wrong reason".
      //
      // The declaration moves to match the enforcement rather than the other
      // way round: taking a file of somebody's submissions out of the system is
      // an export, and `forms.view` is the right to look at a form's
      // definition.
      onRequest: can_export_submissions,
      schema: {
        tags: ["admin"],
        summary: "Export a form's submissions as CSV",
        operationId: "exportFormSubmissions",
        description:
          "Streams a CSV with the fixed contact columns plus one column per form field. FILE " +
          "fields export the stored asset id. The export runs as a job: when it is not finished " +
          "inside a short wait the answer is 202 with the job to poll at " +
          "`/admin/exports/jobs/:id`. An export that failed answers 500 naming the job, and one " +
          "cancelled answers 409: neither leaves a file to poll for.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        response: {
          // Per-response content, not an operation-level `produces`: the latter
          // applied text/csv to the ERROR responses too, so the document claimed
          // a 401 body was a CSV (#532).
          200: {
            description: "The CSV attachment.",
            content: { "text/csv": { schema: { type: "string" } } },
          },
          // Still running when the inline wait ended (#1143). Undeclared before,
          // so a generated client had no type for the one non-file success.
          202: { description: "The export is still running.", ...inlineExportPendingSchema },
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    getFormSubmissionsExport,
  );
}
