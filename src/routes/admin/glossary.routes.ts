import type { FastifyInstance } from "fastify";
import {
  deleteGlossaryTermById,
  getGlossaryTerms,
  patchGlossaryTerm,
  postGlossaryImport,
  postGlossaryTerm,
} from "../../controllers/content/glossary.controller.js";
import {
  glossaryImportBodySchema,
  glossaryImportResponseSchema,
  glossaryListQuerySchema,
  glossaryListResponseSchema,
  glossaryPatchBodySchema,
  glossaryTermResponseSchema,
  glossaryWriteBodySchema,
} from "../../models/content/glossary.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The glossary (M61 T61.2, #452): the terms that must survive machine
 * translation, per organisation (AC 6).
 *
 * Reads take `content.*.view`; writes take `content.*.edit` — the glossary
 * shapes what machine translation writes into entries, which is an editorial
 * power, not a platform one. Nothing here is metered: a glossary write causes
 * no provider call, it only changes what the next translation protects (and
 * bumps the revision that makes older memory units stale — T61.2 AC 5).
 */
export default function adminGlossaryRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_read = fastify.requirePermission("content.*.view", "content.*.view");
  const can_edit = fastify.requirePermission("content.*.edit", "content.*.edit");

  fastify.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/",
    {
      onRequest: can_read,
      schema: {
        tags: ["admin-glossary"],
        summary: "The organisation's glossary, alphabetically",
        operationId: "listGlossaryTerms",
        security: [{ cookieAuth: [] }],
        querystring: glossaryListQuerySchema,
        response: { 200: glossaryListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getGlossaryTerms,
  );

  fastify.post<{ Body: { term: string; targets?: Record<string, string> } }>(
    "/",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-glossary"],
        summary: "Add a term that must survive translation",
        operationId: "createGlossaryTerm",
        description:
          "Without `targets`, the term is kept unchanged in every locale; with them, the named " +
          "locales get exactly that string. Any glossary write advances the glossary revision, " +
          "which makes memory units approved under the old glossary stale.",
        security: [{ cookieAuth: [] }],
        body: glossaryWriteBodySchema,
        response: {
          201: glossaryTermResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postGlossaryTerm,
  );

  fastify.patch<{
    Params: { id: string };
    Body: { term?: string; targets?: Record<string, string> };
  }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-glossary"],
        summary: "Change a glossary term or its fixed targets",
        operationId: "updateGlossaryTerm",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", minLength: 1 } },
        },
        body: glossaryPatchBodySchema,
        response: {
          200: glossaryTermResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchGlossaryTerm,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-glossary"],
        summary: "Remove a glossary term",
        operationId: "deleteGlossaryTerm",
        description:
          "A delete is a glossary CHANGE: it advances the revision, so memory units approved " +
          "while the term stood stop being served as if it still did.",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", minLength: 1 } },
        },
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteGlossaryTermById,
  );

  fastify.post<{ Body: { rows: { term: string; targets?: Record<string, string> }[] } }>(
    "/import",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-glossary"],
        summary: "Import glossary rows, upserting by term",
        operationId: "importGlossaryTerms",
        description:
          "The parsed rows of a file, bounded at 500. Within one import the last row for a term " +
          "wins; across imports the newest import wins. ONE revision advance for the whole " +
          "import — invalidation is per change somebody made, not per row a file contained.",
        security: [{ cookieAuth: [] }],
        body: glossaryImportBodySchema,
        response: {
          200: glossaryImportResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    postGlossaryImport,
  );
}
