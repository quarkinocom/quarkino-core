import type { FastifyInstance } from "fastify";
import {
  getBulkTranslateRun,
  postBulkTranslateEstimate,
  postBulkTranslateStart,
} from "../../controllers/content/bulk-translate.controller.js";
import {
  bulkEstimateResponseSchema,
  bulkRunResponseSchema,
  bulkStartResponseSchema,
  bulkTranslateBodySchema,
  bulkTranslateStartBodySchema,
} from "../../models/content/bulk-translate.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Bulk translation (M61 T61.6): the first single act in this product that can
 * spend real money in one click — which is why the surface is estimate, then
 * start, then read, and only the START is metered: the estimate causes no
 * provider call and refusing it would push operators into starting blind.
 *
 * The start body is the estimate body, verbatim: what was estimated is what
 * runs, and the confirmed figures are frozen on the run row.
 */
export default function adminBulkTranslateRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_view = fastify.requirePermission("content.*.view", "content.*.view");
  // `create`, on the single translate's own precedent: a translation MAKES entries.
  const can_create = fastify.requirePermission("content.*.create", "content.*.create");

  fastify.post<{ Body: { entryIds: string[]; targetLocales?: string[]; force?: boolean } }>(
    "/estimate",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-bulk-translate"],
        "x-stability": "experimental",
        summary: "What translating this selection would cost — before anything is spent",
        operationId: "estimateBulkTranslation",
        description:
          "Writes nothing and calls no provider. Counts with the job's own arithmetic: the same " +
          "field collection, the same sister skip, the same memory split — so the figure shown is " +
          "the figure the run would spend (🔴 AC 2), with the memory's share priced apart (AC 3).",
        security: [{ cookieAuth: [] }],
        body: bulkTranslateBodySchema,
        response: {
          200: bulkEstimateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    postBulkTranslateEstimate,
  );

  fastify.post<{
    Body: {
      entryIds: string[];
      targetLocales?: string[];
      force?: boolean;
      quotedCostMinor?: number;
      quotedUnits?: number;
    };
  }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-bulk-translate"],
        "x-stability": "experimental",
        summary: "Start the confirmed bulk translation — one run, one job per entry",
        operationId: "startBulkTranslation",
        description:
          "Re-computes the estimate server-side and FREEZES it on the run, refuses when every " +
          "provider's breaker is open (one 400 instead of sixty queued failures, AC 7), and " +
          "makes an ordinary translation job per entry so one failing never rolls back another " +
          "(AC 4). Entries already translated get no job and are recorded as skipped (AC 5). " +
          "Selection size is bounded by the `bulk_translate_max_entries` setting (AC 6).\n\n" +
          "🔴 Send `quotedCostMinor` and `quotedUnits` from the estimate you showed the " +
          "operator (#967). The recomputation is what gets charged, and if it disagrees with " +
          "the quote the run is refused with 409 naming both figures rather than started at a " +
          "price nobody confirmed. Both are optional — omit them and the run starts unchecked, " +
          "which is recorded on the run as `quotedCostMinor: null`.",
        security: [{ cookieAuth: [] }],
        body: bulkTranslateStartBodySchema,
        response: {
          202: bulkStartResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    postBulkTranslateStart,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-bulk-translate"],
        "x-stability": "experimental",
        summary: "A bulk run's progress, derived from its per-entry jobs",
        operationId: "getBulkTranslation",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: {
          200: bulkRunResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getBulkTranslateRun,
  );
}
