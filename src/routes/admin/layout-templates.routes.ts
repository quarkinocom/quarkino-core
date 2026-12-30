import { instanceOnly } from "../../plugins/instance-guard.js";
import { LAYOUT_TEMPLATES_ARE_THE_INSTANCES } from "../../services/content/layout/layout-template.service.js";
import type { FastifyInstance } from "fastify";
import {
  deleteTemplate,
  getTemplateById,
  getTemplates,
  patchTemplate,
  postTemplate,
  postTemplateCapture,
} from "../../controllers/content/layout-template.controller.js";
import {
  captureTemplateBodySchema,
  createTemplateBodySchema,
  layoutTemplateListQuerySchema,
  layoutTemplateListResponseSchema,
  layoutTemplateResponseSchema,
  templateIdParamsSchema,
  updateTemplateBodySchema,
} from "../../models/content/layout-template.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { TemplateFilters } from "../../repositories/content/layout-template.repository.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * Reusable page structures (M46 T46.2a, T46.2b).
 *
 * Its own resource rather than a verb on `content_types`, on the
 * `order_workflow` precedent: composing a page is an editorial right, and
 * deciding which SHAPES the instance offers is configuration. Collapsing the
 * two would mean anyone who may edit a landing page can also redraw every
 * layout the instance starts from.
 *
 * Applying a template lives on the ENTRY, next to the rest of the composition
 * surface, because applying one is a write to a page rather than to a template.
 */
export default function adminLayoutTemplateRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_view = fastify.requirePermission("layout_templates.view", "layout_templates.view");
  const can_create = fastify.requirePermission(
    "layout_templates.create",
    "layout_templates.create",
  );
  const can_edit = fastify.requirePermission("layout_templates.edit", "layout_templates.edit");
  const can_destroy = fastify.requirePermission(
    "layout_templates.destroy",
    "layout_templates.destroy",
  );

  fastify.get<{ Querystring: ListQueryInput & TemplateFilters }>(
    "/",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "List the layout templates",
        operationId: "listLayoutTemplates",
        security: [{ cookieAuth: [] }],
        querystring: layoutTemplateListQuerySchema,
        response: {
          200: layoutTemplateListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getTemplates,
  );

  // Before `/:id`, so `capture` is not read as a template id.
  fastify.post<{
    Body: {
      entryId: string;
      key: string;
      name: string;
      description?: string | null;
    };
  }>(
    "/capture",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-content"],
        summary: "Capture a page's layout as a template (structure only by default)",
        operationId: "captureLayoutTemplate",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        body: captureTemplateBodySchema,
        response: {
          201: layoutTemplateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // The capture goes through `createLayoutTemplate`, so it loses at the
          // same key check the plain create does (#977).
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postTemplateCapture,
  );

  fastify.post<{
    Body: {
      key: string;
      name: string;
      description?: string | null;
      contentTypeId?: string | null;
      rows?: { shape: string; columns?: { blocks?: { blockTypeId: string }[] }[] }[];
    };
  }>(
    "/",
    {
      onRequest: [
        can_create,
        instanceOnly("layout_templates.create", LAYOUT_TEMPLATES_ARE_THE_INSTANCES),
      ],
      schema: {
        tags: ["admin-content"],
        summary: "Create a layout template",
        operationId: "createLayoutTemplate",
        security: [{ cookieAuth: [] }],
        body: createTemplateBodySchema,
        response: {
          201: layoutTemplateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          // #977 — a key already taken is a 409, the answer the sibling
          // content-type create has always given. It was undeclared, so the
          // generated document said a key collision could not happen here.
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postTemplate,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "Read a layout template and its structure",
        operationId: "getLayoutTemplate",
        security: [{ cookieAuth: [] }],
        params: templateIdParamsSchema,
        response: {
          200: layoutTemplateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getTemplateById,
  );

  fastify.patch<{
    Params: { id: string };
    Body: { name?: string; description?: string | null; contentTypeId?: string | null };
  }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Rename a template or change what it applies to",
        operationId: "updateLayoutTemplate",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        params: templateIdParamsSchema,
        body: updateTemplateBodySchema,
        response: {
          200: layoutTemplateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // A `contentTypeId` naming a type that does not exist (#932).
          422: errorRef,
        },
      },
    },
    patchTemplate,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-content"],
        summary: "Delete a layout template (pages built from it are untouched)",
        operationId: "deleteLayoutTemplate",
        "x-instance-only": "all_orgs",
        security: [{ cookieAuth: [] }],
        params: templateIdParamsSchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteTemplate,
  );
}
