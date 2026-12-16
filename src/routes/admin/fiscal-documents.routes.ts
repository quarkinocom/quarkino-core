import type { FastifyInstance } from "fastify";
import {
  getAdminFiscalDocumentById,
  getAdminFiscalDocumentPdf,
  getAdminFiscalDocuments,
  postAdminFiscalDocumentRender,
} from "../../controllers/invoice/admin-document.controller.js";
import {
  fiscalDocumentParamsSchema,
  fiscalDocumentPdfQuerySchema,
  fiscalDocumentRenderBodySchema,
  fiscalDocumentRenderResponseSchema,
  fiscalDocumentResponseSchema,
  listFiscalDocumentsQuerySchema,
  listFiscalDocumentsResponseSchema,
} from "../../models/invoice/fiscal-document.schemas.js";
import { errorRef, fileResponse } from "../../models/common.schemas.js";
import type { ListFiscalDocumentsQuery } from "../../services/invoice/admin-document.service.js";

/**
 * Invoices and credit notes across orders (#1470 D1).
 *
 * Guarded by the ORDER's permissions rather than a resource of its own: a
 * document is an order's fiscal record, whoever may read the order may read
 * it, and a new resource would be a grant every role has to be given by a
 * migration before anybody could see an invoice. Reading is `orders.list` and
 * `orders.view`; asking for a page to be (re)rendered is `orders.edit`.
 */
export default function adminFiscalDocumentRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const list = fastify.requirePermission("orders.list", "GET /admin/fiscal-documents");
  const view = fastify.requirePermission("orders.view", "GET /admin/fiscal-documents/:id");
  const edit = fastify.requirePermission("orders.edit", "POST /admin/fiscal-documents/:id/render");
  const tag = "admin-fiscal-documents";
  const security = [{ cookieAuth: [] }];

  fastify.get<{ Querystring: ListFiscalDocumentsQuery }>(
    "/",
    {
      onRequest: list,
      schema: {
        "x-stability": "experimental",
        tags: [tag],
        summary: "List invoices and credit notes, by kind, order, date and number",
        operationId: "listFiscalDocuments",
        description:
          "The fiscal documents of the organisation you act in, newest first. `q` matches the " +
          "document's number or its order's number. `issuedFrom` and `issuedTo` bound the " +
          "issue date, `effectiveFrom` and `effectiveTo` the date the document counts for.",
        security,
        querystring: listFiscalDocumentsQuerySchema,
        response: {
          200: listFiscalDocumentsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getAdminFiscalDocuments,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: view,
      schema: {
        "x-stability": "experimental",
        tags: [tag],
        summary: "One invoice or credit note, with its lines and its rendered pages",
        operationId: "getFiscalDocument",
        description:
          "What was issued, as it was issued: the seller and the buyer as values, the money " +
          "in minor units, the credit notes that correct it, and the state of each rendered " +
          "page. Another organisation's document is the 404 an unknown id is.",
        security,
        params: fiscalDocumentParamsSchema,
        response: {
          200: fiscalDocumentResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getAdminFiscalDocumentById,
  );

  fastify.get<{ Params: { id: string }; Querystring: { locale?: string } }>(
    "/:id/pdf",
    {
      onRequest: view,
      // Each first download renders a page (queued CPU work); repeats are a
      // cached read. The ceiling the customer's download has.
      config: { rateLimit: { max: 30, timeWindow: "10 minutes" } },
      schema: {
        "x-stability": "experimental",
        tags: [tag],
        summary: "Download an invoice or credit note as a PDF",
        operationId: "downloadFiscalDocumentPdf",
        description:
          "The branded page, rendered in the background in the language asked for (default " +
          "the request's) and the instance's calendar. Answers with the file when it is ready " +
          "in time, otherwise 202 with the state to ask again on. There is no URL to the file: " +
          "it is read out of private storage and sent through here.",
        security,
        params: fiscalDocumentParamsSchema,
        querystring: fiscalDocumentPdfQuerySchema,
        response: {
          200: fileResponse("application/pdf", "The document, as a PDF attachment."),
          202: fiscalDocumentRenderResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          429: errorRef,
        },
      },
    },
    getAdminFiscalDocumentPdf,
  );

  fastify.post<{ Params: { id: string }; Body: { locale?: string } | undefined }>(
    "/:id/render",
    {
      onRequest: edit,
      config: { rateLimit: { max: 30, timeWindow: "10 minutes" } },
      schema: {
        "x-stability": "experimental",
        tags: [tag],
        summary: "Render a page of the document, or try a failed one again",
        operationId: "renderFiscalDocument",
        description:
          "Asks for the page in one language, without waiting for it. A page that is READY or " +
          "RUNNING is answered as it is (200 if ready); one that FAILED is put back to PENDING " +
          "and queued once (202), and the request is recorded in the audit log. The document " +
          "itself never changes, so there is nothing to re-issue and no e-mail is sent: the " +
          "delivery of a document to a customer is not a feature of this server.",
        security,
        params: fiscalDocumentParamsSchema,
        body: fiscalDocumentRenderBodySchema,
        response: {
          200: fiscalDocumentRenderResponseSchema,
          202: fiscalDocumentRenderResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          429: errorRef,
        },
      },
    },
    postAdminFiscalDocumentRender,
  );
}
