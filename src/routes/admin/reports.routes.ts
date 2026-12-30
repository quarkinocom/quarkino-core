import type { FastifyInstance } from "fastify";
import {
  createAnnotation,
  deleteAnnotation,
  drillThroughEndpoint,
  exportReport,
  getReportRun,
  listReports,
  runReportEndpoint,
  updateAnnotation,
  type CreateAnnotationBody,
  type DrillThroughQuery,
  type ReportExportBody,
  type RunReportQuery,
} from "../../controllers/reports/report.controller.js";
import {
  createReportAnnotationBodySchema,
  drillThroughQuerySchema,
  drillThroughResponseSchema,
  reportAnnotationResponseSchema,
  updateReportAnnotationBodySchema,
  reportCatalogResponseSchema,
  reportExportBodySchema,
  reportExportResponseSchema,
  reportRunHandleSchema,
  reportRunStatusResponseSchema,
  runReportQuerySchema,
  runReportResponseSchema,
} from "../../models/reports/report.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The generic report endpoints (M43 T43.1b).
 *
 * ## Why the route declares no permission of its own
 *
 * It cannot. The gate is PER REPORT — `orders.report` for the sales figures,
 * `users.report` for customer value, `inventory.report` for stock — and a
 * route-level guard can only name one. Gating the file on `orders.report`, as
 * the two bespoke routes it replaces effectively did, would mean an operator
 * who may read the stock report must first be given the right to read the
 * shop's revenue.
 *
 * So the enforcement moved one layer in, to the same `permissionGranted` a
 * guard would have used: the list contains exactly what this actor may run,
 * and running one they may not is a 403 rather than an empty result. That is
 * the `timeline.confirm` precedent — a registry maps the thing to its
 * permission and the service checks it — applied to a registry of reports.
 */
export default function adminReportRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const secured = { cookieAuth: [] };
  const tags = ["admin-reports"];

  fastify.get(
    "/",
    {
      schema: {
        tags,
        summary: "The reports this administrator may run",
        operationId: "listReports",
        description:
          "Every registered report the caller's permissions allow, with the filter schema each " +
          "declares so the panel can render its form without per-report code.",
        security: [secured],
        response: { 200: reportCatalogResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    listReports,
  );

  fastify.get<{ Params: { id: string } }>(
    "/runs/:id",
    {
      schema: {
        tags,
        summary: "A heavy report run's status, and its result once ready",
        operationId: "getReportRun",
        description:
          "Polled after a run returned 202. The result is served from the same cache an inline " +
          "run reads, so a completed heavy report costs nothing to fetch again.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: {
          200: reportRunStatusResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // A window whose `from` is after `to` (#134).
          422: errorRef,
        },
      },
    },
    getReportRun,
  );

  fastify.post<{ Params: { key: string }; Body: CreateAnnotationBody }>(
    "/:key/annotations",
    {
      schema: {
        tags,
        summary: "Write a note against one period of a report",
        operationId: "createReportAnnotation",
        description:
          "The cheapest institutional memory there is: \u201cthis spike was the press " +
          "feature\u201d, written once and found by whoever reads the same month next year.\n\n" +
          "The note is against the PERIOD, not against a run \u2014 so it survives a re-run, a " +
          "cache flush and a change to the report\u2019s definition, which is the whole reason " +
          "next year\u2019s reader finds it. It is stored as a `Remark`, so the attribution, the " +
          "pinning and the threading are the ones every other note in the back office uses.\n\n" +
          "Reading and writing need the report\u2019s own permission: a note says what a number " +
          "meant, which is not less sensitive than the number.",
        security: [secured],
        params: {
          type: "object",
          required: ["key"],
          properties: { key: { type: "string" } },
        },
        body: createReportAnnotationBodySchema,
        response: {
          201: reportAnnotationResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    createAnnotation,
  );

  fastify.patch<{ Params: { id: string }; Body: { body?: string; isPinned?: boolean } }>(
    "/annotations/:id",
    {
      schema: {
        tags,
        summary: "Correct or pin one of your own report annotations",
        operationId: "updateReportAnnotation",
        description:
          "The author\u2019s, and nobody else\u2019s \u2014 `Remark`\u2019s own rule, unchanged. " +
          "Pinning sorts a note first regardless of age, for the one somebody should read before " +
          "they act on the figures.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        body: updateReportAnnotationBodySchema,
        response: {
          200: reportAnnotationResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    updateAnnotation,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/annotations/:id",
    {
      schema: {
        tags,
        summary: "Remove one of your own report annotations",
        operationId: "deleteReportAnnotation",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteAnnotation,
  );

  fastify.get<{ Params: { key: string }; Querystring: DrillThroughQuery }>(
    "/:key/drill-through",
    {
      schema: {
        tags,
        summary: "The records behind one cell of a report",
        operationId: "drillThroughReport",
        description:
          "Re-runs the report\u2019s own underlying query with the cell\u2019s grouping keys applied " +
          "as filters, and returns the records \u2014 paginated, with a tiebreaker. The cell is sent " +
          "as `cell.<key>=<value>` for each key the report declares in `drillThrough.keys`, and " +
          "`measure` names which of its `drillThrough.measures` was opened.\n\n" +
          "`at` is REQUIRED and is the `cache.cachedAt` the run response carried. The records are " +
          "bound to that moment: the engine reads the exact cached answer the figure came from, " +
          "takes the cell out of it, and serves the records only when they recompute to the same " +
          "number. When they cannot \u2014 the cached answer has expired or been invalidated, or the " +
          "data moved in between \u2014 the reply is a 200 carrying `reconstructed: false` and a " +
          "`reason`, with no records. That is a supported outcome and the panel should say so " +
          "(\u201cthis figure is from 09:14 and the records behind it can no longer be reconstructed " +
          "for that moment\u201d), because a fresh list under an older number is the one answer this " +
          "endpoint must never give.\n\n" +
          "Reading the records needs a permission of its own, separate from the one that ran the " +
          "report: an aggregate is not a licence to read its inputs. A report that declares no " +
          "drill-through answers 404.",
        security: [secured],
        params: {
          type: "object",
          required: ["key"],
          properties: { key: { type: "string" } },
        },
        querystring: drillThroughQuerySchema,
        response: {
          200: drillThroughResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // A window whose `from` is after `to` (#134).
          422: errorRef,
        },
      },
    },
    drillThroughEndpoint,
  );

  fastify.get<{ Params: { key: string }; Querystring: RunReportQuery }>(
    "/:key",
    {
      schema: {
        tags,
        summary: "Run a report",
        operationId: "runReport",
        description:
          "Runs the registered report by key. The window is bounded in the instance's reporting " +
          "timezone and the periods are grouped in its calendar (`?calendar=` overrides). Filters " +
          "come from the report's own declared schema — one it does not declare is refused, not " +
          "ignored. `format=csv` streams every row as an attachment; `refresh=hard` bypasses the " +
          "cache; `compare=` returns the same report over a comparison window with the delta. A " +
          "heavy report answers 202 with a handle. `format=csv` runs the report through the " +
          "export engine (M42) and returns the file when it is ready inside a short window, " +
          "otherwise 202 with the export job to poll at `/admin/exports/jobs/:id` — there is no " +
          "report-specific renderer, and the file carries the columns\u2019 labels as headers." +
          " An export that failed answers 500 naming the job, and one cancelled answers 409: " +
          "neither leaves a file to poll for. `format=csv` is counted as the file it is: 30 an " +
          "hour per operator, then 429 with `Retry-After`; the JSON read is not counted.",
        security: [secured],
        params: {
          type: "object",
          required: ["key"],
          properties: { key: { type: "string" } },
        },
        querystring: runReportQuerySchema,
        produces: ["application/json", "text/csv"],
        response: {
          200: runReportResponseSchema,
          202: reportRunHandleSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          // A `from` after `to` (#134).
          422: errorRef,
          429: errorRef,
          503: errorRef,
        },
      },
    },
    runReportEndpoint,
  );

  fastify.post<{ Params: { key: string }; Body: ReportExportBody }>(
    "/:key/export",
    {
      schema: {
        tags,
        summary: "Export a report through the export engine",
        operationId: "exportReport",
        description:
          "Queues the report as an M42 export and answers 202 with the job. The window, the " +
          "granularity, the calendar and the filters are the run endpoint\u2019s own vocabulary, " +
          "validated against the report\u2019s declaration. Omitting `columns` means the columns " +
          "this caller may see; naming one that identifies a person without the report\u2019s " +
          "personal-column permission is refused rather than quietly dropped, and taking one " +
          "requires a `reason` that is recorded in its own audit entry. The job is polled, " +
          "cancelled and collected through `/admin/exports/*` \u2014 a report export is an " +
          "export, and there is one export mechanism.",
        security: [secured],
        params: {
          type: "object",
          additionalProperties: false,
          required: ["key"],
          properties: { key: { type: "string" } },
        },
        body: reportExportBodySchema,
        response: {
          202: reportExportResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // A window whose `from` is after `to` (#134).
          422: errorRef,
        },
      },
    },
    exportReport,
  );
}
