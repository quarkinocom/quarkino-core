import { rateLimitAddress } from "../../services/security/rate-limit-address.js";
import { multipartBody } from "../../models/openapi-extensions.js";
import type { FastifyInstance } from "fastify";
import {
  applyImportJob,
  cancelImportJob,
  createImportJob,
  downloadImportFailures,
  downloadImportTemplate,
  listImporters,
  listJobTouchedRecords,
  previewImportJob,
} from "../../controllers/import/import.controller.js";
import {
  applyImportBodySchema,
  applyImportResponseSchema,
  cancelImportResponseSchema,
  createImportResponseSchema,
  importerCatalogResponseSchema,
  listTouchedRecordsQuerySchema,
  listTouchedRecordsResponseSchema,
  previewImportResponseSchema,
  backgroundApplyResponseSchema,
  backgroundPreviewResponseSchema,
  importApplyQuerySchema,
  importBackgroundQuerySchema,
} from "../../models/import/import.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * The import endpoints (M42 T42.2e).
 *
 * ## Why this file declares no permission of its own
 *
 * The same reason `exports.routes.ts` does not: the gate is PER IMPORTER —
 * `content_types.edit` for prices, and a write permission rather than the
 * exporter's read one, because being allowed to take a file of prices out is
 * not being allowed to put one back. A route-level guard can only name one
 * permission, so gating the file on any of them would mean an operator who may
 * import orders must first be given the right to import customers.
 *
 * The enforcement is one layer in, on the job the route is asked about.
 */
/**
 * Rate-limit key: the OPERATOR, not the address (T42.2f AC6).
 *
 * The app-wide limiter keys on the client IP, which is the right default and
 * the wrong unit here. Several operators in one office share an address, so an
 * IP-keyed limit on this route means one person uploading a batch of
 * spreadsheets locks out their colleagues — and an attacker with a session does
 * not need to share anybody's address anyway. AC6 asks for per operator, so the
 * key is the account. The IP ceiling still applies underneath, unchanged.
 */
function perOperator(request: { adminUser?: { id: string } | null; ip: string }): string {
  return request.adminUser?.id ?? rateLimitAddress(request.ip);
}

export default function adminImportRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const secured = { cookieAuth: [] };
  const tags = ["admin-imports"];

  fastify.get(
    "/",
    {
      schema: {
        tags,
        summary: "The imports this administrator may run",
        operationId: "listImporters",
        description:
          "Every registered importer the caller's WRITE permission allows, with the columns its " +
          "file must carry and the columns that identify an existing record. Being allowed to " +
          "take a file of prices out is not being allowed to put one back, so this list is " +
          "narrower than the export catalogue rather than the same one.",
        security: [secured],
        response: { 200: importerCatalogResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    listImporters,
  );

  fastify.get<{ Params: { key: string }; Querystring: { format?: string; params?: string } }>(
    "/:key/template",
    {
      schema: {
        tags,
        summary: "A blank file with the right columns and one example row",
        operationId: "downloadImportTemplate",
        description:
          "Generated from the importer's own definition, so a new importer has one the day it is " +
          "registered. The header is the importer's column labels in file order, and the single " +
          "example row shows the SHAPE each cell must take — minor units rather than a " +
          "formatted decimal, an ISO date rather than a locale's guess. The example values are " +
          "meant to be replaced and are not expected to pass the importer's own row validation. " +
          "An importer this caller may not run is a 404 rather than a 403, so this route agrees " +
          "with the catalogue rather than confirming what the catalogue omitted. " +
          "`format` accepts `csv`, `xlsx` and `jsonl`. It does NOT accept `json`, and asking " +
          "for it is a 400: a JSON array has to be held whole to be parsed, so the import half " +
          "reads JSONL only, and a template in a format that cannot be uploaded back would be " +
          "the one file here it is worth nobody's while to produce.",
        security: [secured],
        params: {
          type: "object",
          required: ["key"],
          properties: { key: { type: "string", maxLength: 128 } },
        },
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            // `json` is deliberately absent: D57.6 makes JSONL the only
            // importable JSON format, so a JSON-array template would be a
            // file this system cannot read back.
            format: { type: "string", enum: ["csv", "xlsx", "jsonl"] },
            // One declared envelope holding a JSON object, because the set of
            // valid KEYS is per importer and no route schema can express that
            // — the same reasoning `export.schemas.ts` writes for its
            // `filters`. What may be in it is decided by the importer's own
            // narrowed schema, and `GET /admin/imports/` publishes which keys
            // those are and which are required.
            params: { type: "string", maxLength: 2048 },
          },
        },
        response: {
          // Per-response `content`, never an operation-level `produces` (#532)
          // — see the note on the export download route.
          200: {
            description: "The template, as an attachment.",
            content: {
              "text/csv": { schema: { type: "string" } },
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                schema: { type: "string" },
              },
              "application/x-ndjson": { schema: { type: "string" } },
            },
          },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    downloadImportTemplate,
  );

  fastify.post<{ Params: { key: string } }>(
    "/:key",
    {
      // 🔒 AC6. The tightest limit on this surface, and deliberately so: this is
      // the one endpoint that accepts a file from a human and writes to
      // production data. The number is per operator, and it is generous for
      // anybody working and hostile to anybody scripting — an operator does not
      // upload six spreadsheets a minute, and a parser being fed malformed
      // archives in a loop is the shape of the attack this bounds.
      config: { rateLimit: { max: 6, timeWindow: "1 minute", keyGenerator: perOperator } },
      schema: {
        tags,
        summary: "Upload a spreadsheet to import (multipart/form-data, fields: file, params)",
        operationId: "uploadImport",
        description:
          "The file is bounded by the `import_file` upload policy BEFORE anything parses it, and " +
          "nothing is stored until the operator, the importer and the file have all been " +
          "accepted — a rejection writes no object anywhere. The job is created but does not " +
          "apply: preview it, then confirm. An importer whose columns depend on data — a " +
          "content type's fields — takes them from an optional `params` field carrying a JSON " +
          "object; `GET /admin/imports/` names the keys each importer accepts and which of " +
          "them are required.",
        security: [secured],
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: {
            name: "file",
            description:
              "The spreadsheet (CSV or XLSX), bounded by the `import_file` upload policy.",
          },
          fields: {
            params: {
              description:
                "A JSON object: the values a data-dependent importer asks for (`GET /admin/imports/` names them). Sent before the file.",
            },
          },
        }),
        params: {
          type: "object",
          required: ["key"],
          properties: { key: { type: "string" } },
        },
        response: {
          201: createImportResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          413: errorRef,
          415: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    createImportJob,
  );

  fastify.post<{ Params: { id: string }; Querystring: { background?: boolean } }>(
    "/jobs/:id/preview",
    {
      schema: {
        tags,
        summary: "What this file would do, without doing any of it",
        operationId: "previewImportJob",
        description:
          "Runs the whole decision — match, scope, per-row validation — inside a transaction that " +
          "is ALWAYS rolled back, so a preview cannot write even if a definition's own code " +
          "would. Returns counts, a bounded sample of each category, and a one-time token that " +
          "confirms the apply. The token is returned once and only its hash is kept. With " +
          "`background=true` the preview runs in the worker: 202 with the token, the job RUNNING " +
          "with its progress until it is PREVIEWED, and the summary on " +
          "`GET /admin/exports/jobs/{id}` as `importPreview`. For a file of many thousand rows.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        querystring: importBackgroundQuerySchema,
        response: {
          200: previewImportResponseSchema,
          202: backgroundPreviewResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // F-079: a job that is running or has finished cannot be previewed.
          409: errorRef,
        },
      },
    },
    previewImportJob,
  );

  fastify.post<{
    Params: { id: string };
    Querystring: { background?: boolean; acknowledgeBlocking?: boolean };
    Body: { previewToken: string; mode?: "all_or_nothing" | "best_effort" };
  }>(
    "/jobs/:id/apply",
    {
      // Writes production data a row at a time. Looser than the upload because
      // it cannot be used to feed the parser, and tighter than an ordinary read.
      config: { rateLimit: { max: 12, timeWindow: "1 minute", keyGenerator: perOperator } },
      schema: {
        tags,
        summary: "Apply the file that was previewed",
        operationId: "applyImportJob",
        description:
          "The token names the job and the job names its own upload, so the file applied is the " +
          "file previewed by construction. Omitting `mode` gives all-or-nothing: one bad row " +
          "undoes the whole run, which is what an operator who did not think about it should " +
          "get. `best_effort` applies each row in its own transaction and reports the rest. With " +
          "`background=true` the apply runs in the worker: 202, the job RUNNING with its " +
          "progress, and what it did on `GET /admin/exports/jobs/{id}` as `importResult`. " +
          "All-or-nothing takes up to 50,000 rows there, 20,000 in the request. An importer whose " +
          "all-or-nothing apply makes other people's writes wait (places, past 2,000 rows: edits " +
          "to places, and address saves in a place it renames or keys) answers 409 unless " +
          "`acknowledgeBlocking=true`; the preview is kept, to apply again in best-effort mode.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        querystring: importApplyQuerySchema,
        body: applyImportBodySchema,
        response: {
          200: applyImportResponseSchema,
          202: backgroundApplyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          429: errorRef,
        },
      },
    },
    applyImportJob,
  );

  fastify.post<{ Params: { id: string } }>(
    "/jobs/:id/cancel",
    {
      schema: {
        tags,
        summary: "Stop a running import",
        operationId: "cancelImportJob",
        description:
          "The run looks for this every 200 rows. A preview goes back to QUEUED, to be previewed " +
          "again. An all-or-nothing apply rolls back: nothing is written, the job is FAILED with " +
          "`errorKey` `transfer.import.cancelled`, and its token stays spent. A best-effort apply " +
          "keeps the rows it had applied: the job is READY and its `importResult` has " +
          "`cancelled: true`. The answer says `cancelled: true` when the run was asked to stop, " +
          "which one past its last look no longer does, so read the job; and `cancelled: false`, " +
          "with 200, when nothing of it is running.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: { 200: cancelImportResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    cancelImportJob,
  );

  fastify.get<{ Params: { id: string }; Querystring: PageRequest }>(
    "/jobs/:id/records",
    {
      schema: {
        tags,
        summary: "The records one import created or changed",
        operationId: "listImportJobRecords",
        description:
          "The touched-record ledger: every record the job actually wrote, with whether it was " +
          "created or updated and which line of the file caused it. Rows the import SKIPPED — " +
          "matched a record already holding the same values — are absent, because recording one " +
          "would record an intent to change rather than a change.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        querystring: listTouchedRecordsQuerySchema,
        response: {
          200: listTouchedRecordsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    listJobTouchedRecords,
  );

  fastify.get<{ Params: { id: string } }>(
    "/jobs/:id/failures",
    {
      schema: {
        tags,
        summary: "The rows one import refused, as a file to correct and upload again",
        operationId: "downloadImportFailures",
        description:
          "The operator's own upload, in its own header, with one column added that says why " +
          "each row was refused. Only the failed rows are in it, so correcting them and " +
          "uploading the file again imports what was refused. A spreadsheet upload comes back " +
          "as XLSX and any other as CSV. Past the stored bound a first line says the report is " +
          "incomplete. The caller's own job only, and only while they may still run its " +
          "importer; a job with no failed rows is a 404.",
        security: [secured],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: {
          200: {
            description: "The failure report, as an attachment.",
            content: {
              "text/csv": { schema: { type: "string" } },
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                schema: { type: "string" },
              },
            },
          },
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    downloadImportFailures,
  );
}
