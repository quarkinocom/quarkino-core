import { multipartBody } from "../../models/openapi-extensions.js";
import type { FastifyInstance } from "fastify";
import { ANY_MEDIA, errorRef, fileResponse } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import { listQuerySchema } from "../../models/list.schemas.js";
import {
  caseDetailSchema,
  caseDocumentListSchema,
  caseDocumentSchema,
  caseDocumentDownloadQuerySchema,
  caseDocumentUploadQuerySchema,
  caseDownloadTokenSchema,
  caseIdParamsSchema,
  caseListSchema,
  caseSummarySchema,
  createCaseBodySchema,
  updateCaseBodySchema,
} from "../../models/case/case.schemas.js";
import {
  getCaseById,
  getCases,
  patchCaseData,
  postCase,
  postSubmitCase,
} from "../../controllers/case/case.controller.js";
import {
  deleteCaseDocument,
  getCaseDocumentDownload,
  getCaseDocuments,
  postCaseDocument,
  postCaseDocumentToken,
} from "../../controllers/case/case-document.controller.js";

/**
 * The signed-in customer's cases (M22 T22.3). Every route is scoped to the
 * caller — a case belonging to another user reads as 404.
 */
export default function meCasesRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      schema: {
        tags: ["cases"],
        summary: "List my cases",
        operationId: "listMyCases",
        security: [{ cookieAuth: [] }],
        querystring: listQuerySchema,
        response: { 200: caseListSchema, 400: errorRef, 401: errorRef },
      },
    },
    getCases,
  );

  fastify.post<{ Body: { type: string; slug: string; data?: unknown; locale?: string } }>(
    "/",
    {
      schema: {
        tags: ["cases"],
        summary: "Open a case for a case-enabled entry",
        operationId: "openMyCase",
        security: [{ cookieAuth: [] }],
        body: createCaseBodySchema,
        response: {
          201: caseSummarySchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          // The type names a form that is no longer public (#926) — a case
          // whose form was unpublished mid-flight cannot be started.
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postCase,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags: ["cases"],
        summary: "Get one of my cases (with timeline + document summary)",
        operationId: "getMyCase",
        security: [{ cookieAuth: [] }],
        params: caseIdParamsSchema,
        response: { 200: caseDetailSchema, 401: errorRef, 404: errorRef },
      },
    },
    getCaseById,
  );

  fastify.patch<{ Params: { id: string }; Body: { data: unknown } }>(
    "/:id",
    {
      schema: {
        tags: ["cases"],
        summary: "Edit a not-yet-submitted case's data",
        operationId: "updateMyCase",
        security: [{ cookieAuth: [] }],
        params: caseIdParamsSchema,
        body: updateCaseBodySchema,
        response: {
          200: caseSummarySchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchCaseData,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/submit",
    {
      schema: {
        tags: ["cases"],
        summary: "Submit a case",
        operationId: "submitMyCase",
        security: [{ cookieAuth: [] }],
        params: caseIdParamsSchema,
        response: {
          200: caseSummarySchema,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postSubmitCase,
  );

  // --- Documents (M22 T22.4) -----------------------------------------------
  fastify.get<{ Params: { id: string } }>(
    "/:id/documents",
    {
      schema: {
        tags: ["cases"],
        summary: "List my case's documents + the required-doc checklist",
        operationId: "listMyCaseDocuments",
        security: [{ cookieAuth: [] }],
        params: caseIdParamsSchema,
        response: {
          200: caseDocumentListSchema,
          401: errorRef,
          404: errorRef,
        },
      },
    },
    getCaseDocuments,
  );

  fastify.post<{ Params: { id: string }; Querystring: { type?: string } }>(
    "/:id/documents",
    {
      schema: {
        tags: ["cases"],
        summary: "Upload a document to my case (multipart; ?type=identity|…)",
        operationId: "uploadMyCaseDocument",
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: { name: "file", description: "The document: an image or a PDF." },
        }),
        security: [{ cookieAuth: [] }],
        params: caseIdParamsSchema,
        querystring: caseDocumentUploadQuerySchema,
        response: {
          201: caseDocumentSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          413: errorRef,
          415: errorRef,
          422: errorRef,
          409: errorRef,
        },
      },
    },
    postCaseDocument,
  );

  fastify.delete<{ Params: { id: string; docId: string } }>(
    "/:id/documents/:docId",
    {
      schema: {
        tags: ["cases"],
        summary: "Delete an own, still-pending document",
        operationId: "deleteMyCaseDocument",
        security: [{ cookieAuth: [] }],
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteCaseDocument,
  );

  fastify.post<{ Params: { id: string; docId: string } }>(
    "/:id/documents/:docId/download-token",
    {
      schema: {
        tags: ["cases"],
        summary: "Mint a short-lived, single-use, IP-bound download token",
        operationId: "createMyCaseDocumentDownloadToken",
        security: [{ cookieAuth: [] }],
        response: {
          201: caseDownloadTokenSchema,
          401: errorRef,
          404: errorRef,
        },
      },
    },
    postCaseDocumentToken,
  );

  fastify.get<{
    Params: { id: string; docId: string };
    Querystring: { token?: string };
  }>(
    "/:id/documents/:docId/download",
    {
      schema: {
        tags: ["cases"],
        summary: "Download a case document by redeeming a single-use token (forced-attachment)",
        operationId: "downloadMyCaseDocument",
        security: [{ cookieAuth: [] }],
        querystring: caseDocumentDownloadQuerySchema,
        response: {
          200: fileResponse(ANY_MEDIA, "The document, as an attachment under its own type."),
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          410: errorRef,
        },
      },
    },
    getCaseDocumentDownload,
  );
}
