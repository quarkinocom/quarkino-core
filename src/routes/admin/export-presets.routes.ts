import type { FastifyInstance } from "fastify";
import {
  createExportPreset,
  deleteExportPreset,
  getExportPreset,
  listExportPresets,
  updateExportPreset,
  type CreateExportPresetBody,
  type UpdateExportPresetBody,
} from "../../controllers/export/export-preset.controller.js";
import {
  createExportPresetBodySchema,
  exportPresetListResponseSchema,
  exportPresetResponseSchema,
  listExportPresetsQuerySchema,
  updateExportPresetBodySchema,
} from "../../models/export/export.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Saved export column sets (M57 T57.7, #376).
 *
 * ## Its own file and its own tag, beside `exports.routes.ts` rather than in it
 *
 * The export routes declare no permission of their own because their gate is
 * PER EXPORTER. These do the same for the same reason — a preset names an
 * exporter, and which exporters an operator may see is decided by the same
 * catalogue check the run path applies, one layer in.
 *
 * They are separated because they are a different work unit with a different
 * scenario class: the export surface is about DISCLOSURE, and this one is about
 * PRIVATE OWNERSHIP. Sharing a route file would give one bundle a claim on
 * both, which is the mistake `T30.125` names about `/admin/reports`.
 *
 * ## No route parameter names an owner, on any of the five
 *
 * The owner is the authenticated session and it reaches the query rather than
 * a check after it, so there is nothing to forget. A preset belonging to
 * somebody else answers 404, indistinguishable from one that never existed —
 * its existence is not a thing this surface will confirm.
 */
export default function adminExportPresetRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const secured = { cookieAuth: [] };
  const tags = ["admin-export-presets"];

  fastify.get<{ Querystring: { exporterKey?: string } }>(
    "/",
    {
      schema: {
        tags,
        summary: "This operator's own saved column sets",
        operationId: "listExportPresets",
        description:
          "Only their own — a preset is private, and a shared one would be a way to extract " +
          "rather than a way to look. Filter by `exporterKey` to get the ones that apply to a " +
          "particular export. Unpaginated: the ceiling is what one person chose to save.",
        security: [secured],
        querystring: listExportPresetsQuerySchema,
        response: {
          200: exportPresetListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    listExportPresets,
  );

  fastify.post<{ Body: CreateExportPresetBody }>(
    "/",
    {
      schema: {
        tags,
        summary: "Save a column set",
        operationId: "createExportPreset",
        description:
          "The columns are checked against the exporter's own definition, so a typo is refused " +
          "here rather than discovered the first time the preset is used. An exporter whose " +
          "columns depend on the filters is the exception — those cannot be known until a run, " +
          "and are checked then. A PERSONAL column may be saved by anybody: saving is not " +
          "taking, and the capability is asked at every citation instead (D57.7).",
        security: [secured],
        body: createExportPresetBodySchema,
        response: {
          201: exportPresetResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    createExportPreset,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags,
        summary: "One saved column set",
        operationId: "getExportPreset",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", maxLength: 64 } },
        },
        response: {
          200: exportPresetResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getExportPreset,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateExportPresetBody }>(
    "/:id",
    {
      schema: {
        tags,
        summary: "Rename a column set, or change what is in it",
        operationId: "updateExportPreset",
        description:
          "No `exporterKey`: a preset's whole content is a claim about ONE exporter's columns, " +
          "so moving it to another is a different act from editing it. Delete and create.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", maxLength: 64 } },
        },
        body: updateExportPresetBodySchema,
        response: {
          200: exportPresetResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    updateExportPreset,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags,
        summary: "Forget a column set",
        operationId: "deleteExportPreset",
        description:
          "A job that already cited it is unaffected: `columnKeys` on the job holds the RESOLVED " +
          "list, never the preset id, so the file stays explainable after the preset is gone.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", maxLength: 64 } },
        },
        response: {
          204: { type: "null", description: "Deleted." },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteExportPreset,
  );
}
