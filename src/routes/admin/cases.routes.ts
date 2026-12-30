import type { FastifyInstance } from "fastify";
import { withLabelsOnDetail } from "../../models/labels/label.schemas.js";
import { ANY_MEDIA, errorRef, fileResponse } from "../../models/common.schemas.js";
import {
  adminCaseDetailSchema,
  adminCaseListQuerySchema,
  adminCaseListSchema,
  adminCaseSummarySchema,
  caseAssigneeListQuerySchema,
  caseAssigneeListSchema,
  caseDocumentSchema,
  caseDocumentDownloadQuerySchema,
  caseDownloadTokenSchema,
  pendingCaseDocumentListSchema,
  pendingCaseDocumentQuerySchema,
} from "../../models/case/case.schemas.js";
import type { AdminCaseListQuery } from "../../controllers/case/admin-case.controller.js";
import {
  getAdminCase,
  getAdminCaseAssignees,
  getAdminCaseDocumentDownload,
  getAdminCases,
  getPendingCaseDocuments,
  patchAdminCaseStatus,
  patchCaseDocumentReview,
  postAdminCaseAssign,
  postAdminCaseDocumentToken,
} from "../../controllers/case/admin-case.controller.js";

/**
 * Admin case management (M22). All routes require `cases:manage`. T22.4 landed the
 * document review + document access; T22.6 adds the case CRM
 * (list / detail / status / assign).
 */
export default function adminCaseRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("cases.list", "cases.list");
  const can_view = fastify.requirePermission("cases.view", "cases.view");
  const can_process = fastify.requirePermission("cases.process", "cases.process");
  const can_edit = fastify.requirePermission("cases.edit", "cases.edit");

  // --- Case CRM (T22.6) -----------------------------------------------------
  fastify.get<{ Querystring: AdminCaseListQuery }>(
    "/",
    {
      onRequest: can_list,
      // #560 — naming somebody other than yourself in `?ownerId=` needs the
      // supervisory permission. A preHandler, so it reads the validated query.
      preHandler: fastify.requireSupervisionToNameAnother("GET /admin/cases"),
      config: { listCounts: { waiting: { waiting: true } } },
      schema: {
        tags: ["admin-cases"],
        summary: "List cases (filter by status / type / assignee / owner)",
        operationId: "listCases",
        security: [{ cookieAuth: [] }],
        // Declared in `src/models` rather than inline, so #530's strictness
        // rule can see it: two querystrings escaped that rule by being written
        // in their route file, and this was a third.
        querystring: adminCaseListQuerySchema,
        response: {
          200: adminCaseListSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getAdminCases,
  );

  // The documents waiting for review (F-246). Behind `cases.list`, the permission
  // of the menu item and badge it serves: a GET may not name the write the review
  // asks (`cases.edit`), and the rows say no more than the case list beside it.
  // A static path, so `/:id` below never sees `documents`.
  fastify.get<{
    Querystring: {
      page?: number;
      pageSize?: number;
      label?: string;
      status?: "pending" | "approved" | "rejected" | "any";
    };
  }>(
    "/documents",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-cases"],
        summary: "List the case documents across cases, by review status",
        operationId: "listPendingCaseDocuments",
        "x-stability": "experimental",
        security: [{ cookieAuth: [] }],
        querystring: pendingCaseDocumentQuerySchema,
        response: {
          200: pendingCaseDocumentListSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getPendingCaseDocuments,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-cases"],
        summary: "Case detail (data + documents + timeline)",
        operationId: "getCase",
        security: [{ cookieAuth: [] }],
        response: {
          200: withLabelsOnDetail(adminCaseDetailSchema),
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getAdminCase,
  );

  fastify.patch<{ Params: { id: string }; Body: { status: string; note?: string } }>(
    "/:id/status",
    {
      onRequest: can_process,
      schema: {
        tags: ["admin-cases"],
        summary: "Change a case status (config-guarded → timeline + notify)",
        operationId: "updateCaseStatus",
        security: [{ cookieAuth: [] }],
        body: {
          type: "object",
          required: ["status"],
          properties: { status: { type: "string" }, note: { type: "string" } },
          additionalProperties: false,
        },
        response: {
          200: adminCaseSummarySchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchAdminCaseStatus,
  );

  fastify.get<{ Params: { id: string }; Querystring: { page: number; pageSize: number } }>(
    "/:id/assignees",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-cases"],
        summary: "Who this case may be given to",
        operationId: "listCaseAssignees",
        description:
          "The operators `POST …/assign` accepts for this case: active, and holding " +
          "`cases.process` in the case's organisation or for every organisation. Asks " +
          "`cases.view` and `cases.process` (403 without it). Ordered by name; paged.",
        security: [{ cookieAuth: [] }],
        querystring: caseAssigneeListQuerySchema,
        response: {
          200: caseAssigneeListSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getAdminCaseAssignees,
  );

  fastify.post<{ Params: { id: string }; Body: { assigneeId: string | null } }>(
    "/:id/assign",
    {
      onRequest: can_process,
      schema: {
        tags: ["admin-cases"],
        summary: "Assign / unassign a case to a case-managing admin",
        operationId: "assignCase",
        security: [{ cookieAuth: [] }],
        body: {
          type: "object",
          required: ["assigneeId"],
          properties: { assigneeId: { type: ["string", "null"] } },
          additionalProperties: false,
        },
        response: {
          200: adminCaseSummarySchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postAdminCaseAssign,
  );

  // --- Document review + hardened access (T22.4) ----------------------------
  fastify.patch<{
    Params: { id: string; docId: string };
    Body: { status: "approved" | "rejected"; note?: string };
  }>(
    "/:id/documents/:docId/review",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-cases"],
        summary: "Review a case document (approve / reject + note)",
        operationId: "reviewCaseDocument",
        security: [{ cookieAuth: [] }],
        body: {
          type: "object",
          required: ["status"],
          properties: {
            status: { type: "string", enum: ["approved", "rejected"] },
            note: { type: "string" },
          },
          additionalProperties: false,
        },
        response: {
          200: caseDocumentSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchCaseDocumentReview,
  );

  fastify.post<{ Params: { id: string; docId: string } }>(
    "/:id/documents/:docId/download-token",
    {
      // F-563: opening a document is `cases.edit`, the permission that DECIDES
      // on it. It was `cases.process`, which `cases:author` does not hold, so an
      // author could approve or reject a document they were not allowed to open.
      // `process` stays the supervisor's half of the two-person rule (status
      // moves, assignment, attesting a timeline), which is what its name says.
      onRequest: can_edit,
      schema: {
        tags: ["admin-cases"],
        summary: "Mint a single-use download token for a case document",
        operationId: "mintCaseDocumentDownloadToken",
        security: [{ cookieAuth: [] }],
        response: {
          201: caseDownloadTokenSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postAdminCaseDocumentToken,
  );

  fastify.get<{ Params: { id: string; docId: string }; Querystring: { token?: string } }>(
    "/:id/documents/:docId/download",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-cases"],
        summary: "Download a case document by redeeming a single-use token (forced-attachment)",
        operationId: "downloadCaseDocument",
        description:
          "Audited. When that record cannot be written, 503 and none of the document; the token is " +
          "spent, so a new one is asked for.",
        security: [{ cookieAuth: [] }],
        querystring: caseDocumentDownloadQuerySchema,
        response: {
          200: fileResponse(ANY_MEDIA, "The document, as an attachment under its own type."),
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          410: errorRef,
          503: errorRef,
        },
      },
    },
    getAdminCaseDocumentDownload,
  );
}
