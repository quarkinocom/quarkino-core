import type { FastifyInstance } from "fastify";
import {
  cancelExportJob,
  createExport,
  downloadExport,
  downloadExportJob,
  getExportJob,
  getExportQuota,
  listExportJobs,
  listExporters,
  type CreateExportBody,
  type ExportQuotaQuery,
  type ListJobsQuery,
} from "../../controllers/export/export.controller.js";
import {
  cancelExportResponseSchema,
  createExportBodySchema,
  createExportResponseSchema,
  exportJobResponseSchema,
  exporterCatalogResponseSchema,
  exportQuotaQuerySchema,
  exportQuotaResponseSchema,
  listExportJobsQuerySchema,
  listExportJobsResponseSchema,
} from "../../models/export/export.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The file, in each media type an export is written in: shared by both ways of
 * collecting one, so the two cannot come to disagree about what a file is.
 */
const fileResponse = {
  description: "The generated file, as an attachment.",
  content: {
    "text/csv": { schema: { type: "string" } },
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
      schema: { type: "string" },
    },
    // T57.6. Listed because the media type is what a caller branches
    // on to decide how to read the body, and a document that omits
    // two of the four says the other two cannot happen.
    "application/x-ndjson": { schema: { type: "string" } },
    "application/json": { schema: { type: "array", items: { type: "object" } } },
  },
} as const;

/**
 * The export endpoints (M42 T42.1c, T42.1e).
 *
 * ## Why the file declares no permission of its own
 *
 * It cannot. The gate is PER EXPORTER — `users.export` for the customers,
 * `orders.export` for the orders, `content_types.export` for the prices — and
 * a route-level guard can only name one. Gating the file on any of them would
 * mean an operator who may export orders must first be given the right to
 * export customers, which is the reverse of what D42.4's split is for.
 *
 * So the enforcement moved one layer in, to the same `permissionGranted` a
 * guard would have used: the catalog lists exactly what this actor may run, and
 * running one they may not is a 403 rather than an empty result. That is the
 * `admin/reports` precedent, and it exists for the same reason.
 */
export default function adminExportRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const secured = { cookieAuth: [] };
  const tags = ["admin-exports"];

  fastify.get(
    "/",
    {
      schema: {
        tags,
        summary: "The exports this administrator may run",
        operationId: "listExporters",
        description:
          "Every registered exporter the caller's permissions allow, with its columns, its " +
          "declared filter schema so the panel can render the form without per-entity code, and " +
          "whether this caller may include the columns that identify a person.",
        security: [secured],
        response: { 200: exporterCatalogResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    listExporters,
  );

  fastify.post<{ Body: CreateExportBody }>(
    "/",
    {
      schema: {
        tags,
        summary: "Request an export",
        operationId: "requestExport",
        description:
          "Queues the export and answers 202 with the job. Every export is a job, including a " +
          "small one — the synchronous path this replaces had no bound and stopped working " +
          "silently once a dataset outgrew the request timeout. Omitting `columns` means the " +
          "columns this caller may take; naming a column that identifies a person without the " +
          "additional permission is refused rather than quietly dropped, and taking one requires " +
          "a `reason`, which is recorded in the audit entry.",
        security: [secured],
        body: createExportBodySchema,
        response: {
          202: createExportResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    createExport,
  );

  fastify.get<{ Querystring: ListJobsQuery }>(
    "/jobs",
    {
      schema: {
        tags,
        summary: "This administrator's own export jobs",
        operationId: "listExportJobs",
        description:
          "Newest first. A job is the requester's own — reading somebody else's export history " +
          "would be reading what that person has taken out of the system.",
        security: [secured],
        querystring: listExportJobsQuerySchema,
        response: {
          200: listExportJobsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    listExportJobs,
  );

  /**
   * The quota read (M56 T56.5, #379).
   *
   * Declared before `/jobs/:id` for no routing reason — they do not collide —
   * but beside the job list it belongs with: both answer "what has been taken
   * out", one job at a time and one operator at a time.
   *
   * 🔒 Gated by the SHARED supervision hook rather than a check of its own.
   * Reading one's own figure needs nothing extra, because "show me what I did"
   * is not supervision; naming anybody else is a power over colleagues and
   * needs `supervision.list`.
   */
  fastify.get<{ Querystring: ExportQuotaQuery }>(
    "/quota",
    {
      onRequest: fastify.requireSupervisionToNameAnother("GET /admin/exports/quota"),
      schema: {
        tags,
        summary: "How many rows an operator has exported in the rolling period",
        operationId: "getExportQuota",
        description:
          "The cumulative figure the ops alert is measured against, readable without waiting " +
          "for the alert. Crossing the threshold does NOT refuse an export — the ceiling is " +
          "soft, deliberately, and this number plus the audit entry are the control. Omitting " +
          "`ownerId` means the caller's own figure; naming another operator requires the " +
          "supervision permission, and the organisation reach still applies underneath it.",
        security: [secured],
        querystring: exportQuotaQuerySchema,
        response: { 200: exportQuotaResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getExportQuota,
  );

  fastify.get<{ Params: { id: string } }>(
    "/jobs/:id",
    {
      schema: {
        tags,
        summary: "One export job's status and progress",
        operationId: "getExportJob",
        description:
          "Polled while the job runs. A failed job carries `errorKey`, which the client " +
          "localizes; the detail kept for operations is deliberately not returned.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: { 200: exportJobResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getExportJob,
  );

  fastify.post<{ Params: { id: string } }>(
    "/jobs/:id/cancel",
    {
      schema: {
        tags,
        summary: "Stop a running export",
        operationId: "cancelExportJob",
        description:
          "The runner checks between batches, which is the only safe point, and removes any " +
          "partial output. Cancelling a job that has already finished answers 200 with " +
          "`cancelled: false` rather than an error — the operator asked for a state the system " +
          "is already in.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: { 200: cancelExportResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    cancelExportJob,
  );

  fastify.get<{ Params: { token: string } }>(
    "/download/:token",
    {
      schema: {
        tags,
        summary: "Collect a finished export",
        operationId: "downloadExport",
        description:
          "The link is short-lived and BOUND to the operator who requested it: forwarding it " +
          "does not work for anybody else. The file is served as an attachment and is deleted " +
          "seven days after it was generated, whether it was collected or not — after which the " +
          "refusal says it expired rather than that it never existed.",
        security: [secured],
        params: {
          type: "object",
          required: ["token"],
          properties: { token: { type: "string", minLength: 16, maxLength: 128 } },
        },
        response: {
          // Per-response `content`, never an operation-level `produces` (#532).
          // The latter applies its media types to the ERROR responses too, so
          // the document claims a 401 body is a spreadsheet — and the
          // conformance sweep reads that as the error envelope having been
          // re-declared locally, which it treats as a real defect because a
          // locally re-declared shape silently drops `details` keys.
          200: fileResponse,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          503: errorRef,
        },
      },
    },
    downloadExport,
  );

  fastify.get<{ Params: { id: string } }>(
    "/jobs/:id/download",
    {
      schema: {
        tags,
        summary: "Collect a finished export by its job",
        operationId: "downloadExportJob",
        description:
          "The way the panel collects the file the worker built: the link's token reaches only " +
          "the runner that built the file, and a queued export's runner has nobody to hand it " +
          "to. Only the operator who requested the export may collect it; another operator's " +
          "job answers 404, as an unknown id does. A job that is not finished is 403 " +
          "`transfer.download_refused`, and a file past its seven days is 404 " +
          "`transfer.download_expired`. Each collection is audited; a file with personal " +
          "columns is 503 `transfer.download_not_recorded` when that cannot be written.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: {
          200: fileResponse,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          503: errorRef,
        },
      },
    },
    downloadExportJob,
  );
}
