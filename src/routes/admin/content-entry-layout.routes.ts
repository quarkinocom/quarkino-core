import type { FastifyInstance } from "fastify";
import { postTemplateApply } from "../../controllers/content/layout-template.controller.js";
import {
  applyTemplateBodySchema,
  appliedTemplateResponseSchema,
} from "../../models/content/layout-template.schemas.js";
import {
  deleteRow,
  getRows,
  patchBlockArrangement,
  patchRow,
  patchRowOrder,
  postRow,
  postRowCopy,
} from "../../controllers/content/layout-admin.controller.js";
import {
  arrangeBlocksBodySchema,
  copyRowBodySchema,
  copyRowResponseSchema,
  layoutRowResponseSchema,
  layoutRowsResponseSchema,
  reorderRowsBodySchema,
  reshapeRowBodySchema,
  rowBodySchema,
  rowDeleteQuerySchema,
  rowParamsSchema,
} from "../../models/content/layout.schemas.js";
import { entryIdParamsSchema } from "../../models/content/content-entry.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The rows a composed page is built from (M46 T46.1a): list, add, reshape and
 * remove. Blocks are placed INTO these rows by the block routes next door;
 * this surface owns the structure and never the content.
 *
 * Every route 400s for a content type that has not turned layout on, which is
 * the opt-in (D46.1) enforced where it is reachable rather than only where it
 * is documented. Mounted under `/admin/entries` beside the entry and block
 * routes; guarded by the entry's own `content.*` grants (as the blocks are), because reshaping a
 * page and adding a block to it are the same editorial right.
 */
export default function adminContentEntryLayoutRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  // The entry's own family of grants, as the block routes next door (F-399): rows and blocks
  // are one page, and a role that may add a block may see the rows it sits in.
  const can_view = fastify.requirePermission("content.*.view", "content.*.view");
  const can_create = fastify.requirePermission("content.*.edit", "content.*.edit");
  const can_edit = fastify.requirePermission("content.*.edit", "content.*.edit");
  const can_destroy = fastify.requirePermission("content.*.destroy", "content.*.destroy");

  fastify.get<{ Params: { id: string } }>(
    "/:id/rows",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "List an entry's layout rows with their columns",
        operationId: "listEntryRows",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: layoutRowsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getRows,
  );

  fastify.post<{ Params: { id: string }; Body: { shape: string; parentBlockId?: string } }>(
    "/:id/rows",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-content"],
        summary: "Append a row of the given shape, at the top level or inside a container block",
        operationId: "addEntryRow",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: rowBodySchema,
        response: {
          201: layoutRowResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postRow,
  );

  // Before `/:id/rows/:rowId`, so `reorder` is not read as a row id.
  fastify.patch<{
    Params: { id: string };
    Body: { rowIds: string[]; parentBlockId?: string | null; expectedVersion: string };
  }>(
    "/:id/rows/reorder",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Reorder one level's rows atomically, against the version read",
        operationId: "reorderEntryRows",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: reorderRowsBodySchema,
        response: {
          200: layoutRowsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchRowOrder,
  );

  // Before `/:id/rows/:rowId`, so `copy` is not read as a row id — the same
  // reason `reorder` sits above it.
  fastify.post<{
    Params: { id: string };
    Body: { sourceRowId: string; version: string; position?: number; targetBlockId?: string };
  }>(
    "/:id/rows/copy",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Copy a row from another page into this one, as an independent deep copy",
        operationId: "copyEntryRow",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: copyRowBodySchema,
        response: {
          201: copyRowResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postRowCopy,
  );

  fastify.post<{
    Params: { id: string };
    Body: { templateId: string; mode?: "append" | "replace" };
  }>(
    "/:id/layout/apply",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Apply a layout template to this entry as a one-time copy",
        operationId: "applyEntryLayoutTemplate",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: applyTemplateBodySchema,
        response: {
          200: appliedTemplateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    postTemplateApply,
  );

  fastify.patch<{
    Params: { id: string };
    Body: { columns: { columnId: string; blockIds: string[] }[]; expectedVersion: string };
  }>(
    "/:id/layout/arrange",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Place blocks into columns, in order — reorder and move, atomically",
        operationId: "arrangeEntryLayout",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: arrangeBlocksBodySchema,
        response: {
          200: layoutRowsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchBlockArrangement,
  );

  fastify.patch<{ Params: { id: string; rowId: string }; Body: { shape: string } }>(
    "/:id/rows/:rowId",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Change a row's shape (refused when it would drop an occupied column)",
        operationId: "updateEntryRow",
        security: [{ cookieAuth: [] }],
        params: rowParamsSchema,
        body: reshapeRowBodySchema,
        response: {
          200: layoutRowResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchRow,
  );

  fastify.delete<{ Params: { id: string; rowId: string }; Querystring: { force?: boolean } }>(
    "/:id/rows/:rowId",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-content"],
        summary: "Remove a row (force to confirm removing the blocks it holds)",
        operationId: "removeEntryRow",
        security: [{ cookieAuth: [] }],
        params: rowParamsSchema,
        querystring: rowDeleteQuerySchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    deleteRow,
  );
}
