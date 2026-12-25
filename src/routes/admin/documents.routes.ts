import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  getTermsDocument,
  getTermsDocuments,
  patchTermsDocument,
  patchTermsVersion,
  postTermsDocument,
  postTermsVersion,
  postTermsVersionPublish,
} from "../../controllers/documents/terms.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  createTermsDocumentBodySchema,
  createTermsVersionBodySchema,
  patchTermsDocumentBodySchema,
  patchTermsVersionBodySchema,
  termsDocumentListResponseSchema,
  termsDocumentResponseSchema,
  termsKeyParamsSchema,
  termsListQuerySchema,
  termsVersionParamsSchema,
  termsVersionResponseSchema,
} from "../../models/documents/terms.schemas.js";
import type { DocumentBodies } from "../../services/documents/terms.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * Documents a person accepts, managed in the panel (M80 T80.15).
 *
 * A document has versions. A version is a draft until it is published, and
 * from then its text and its effective date are fixed: a change is a new
 * version, which asks everybody again from the moment it takes effect. There
 * is no delete, of a document or of a version: an acceptance points at both,
 * and the record of what somebody agreed to outlives the wish to tidy it.
 */
export default function adminDocumentRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("terms_documents.list", "terms_documents.list");
  const can_view = fastify.requirePermission("terms_documents.view", "terms_documents.view");
  const can_create = instanceWrite(fastify, "terms_documents.create", "terms_documents.create");
  const can_edit = instanceWrite(fastify, "terms_documents.edit", "terms_documents.edit");

  const tag = "admin-documents";
  const sec = [{ cookieAuth: [] }];
  type Key = { key: string };
  type Version = { key: string; version: number };
  type VersionBody = { bodies?: DocumentBodies; effectiveAt?: string | null };

  fastify.get<{ Querystring: ListQueryInput }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List the documents people accept",
        operationId: "listTermsDocuments",
        security: sec,
        querystring: termsListQuerySchema,
        response: {
          200: termsDocumentListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getTermsDocuments,
  );

  fastify.post<{ Body: { key: string; title: string; isRequired?: boolean } }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a document",
        operationId: "createTermsDocument",
        description:
          "A document starts with no version, and nobody is asked to accept it until one is " +
          "published and effective. A key that exists is 409.",
        security: sec,
        body: createTermsDocumentBodySchema,
        response: {
          201: termsDocumentResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
        },
      },
    },
    postTermsDocument,
  );

  fastify.get<{ Params: Key }>(
    "/:key",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Get one document with its versions",
        operationId: "getTermsDocument",
        security: sec,
        params: termsKeyParamsSchema,
        response: {
          200: termsDocumentResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getTermsDocument,
  );

  fastify.patch<{ Params: Key; Body: { title?: string; isRequired?: boolean } }>(
    "/:key",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Rename a document, or change whether accepting it is required",
        operationId: "updateTermsDocument",
        description:
          "`isRequired: false` opens every route guarded by this document to everybody, at " +
          "once. The key does not change: routes and clients name the document by it.",
        security: sec,
        params: termsKeyParamsSchema,
        body: patchTermsDocumentBodySchema,
        response: {
          200: termsDocumentResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchTermsDocument,
  );

  fastify.post<{ Params: Key; Body: VersionBody & { bodies: DocumentBodies } }>(
    "/:key/versions",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Add a draft version",
        operationId: "createTermsDocumentVersion",
        description:
          "The next number of the document, as a draft: its text and date can be edited until " +
          "it is published, and it asks nobody anything until then.",
        security: sec,
        params: termsKeyParamsSchema,
        body: createTermsVersionBodySchema,
        response: {
          201: termsVersionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postTermsVersion,
  );

  fastify.patch<{ Params: Version; Body: VersionBody }>(
    "/:key/versions/:version",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Edit a draft version",
        operationId: "updateTermsDocumentVersion",
        description:
          "A draft only. A published version is 409 `documents.version_published`: its text is " +
          "what people accepted, and a change is a new version.",
        security: sec,
        params: termsVersionParamsSchema,
        body: patchTermsVersionBodySchema,
        response: {
          200: termsVersionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchTermsVersion,
  );

  fastify.post<{ Params: Version }>(
    "/:key/versions/:version/publish",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Publish a draft version",
        operationId: "publishTermsDocumentVersion",
        description:
          "Fixes the version's text and effective date. With no date it takes effect now. From " +
          "its effective date it is the current version: a guarded route refuses everybody who " +
          "has not accepted it, including those who accepted the one before. It cannot be undone.",
        security: sec,
        params: termsVersionParamsSchema,
        response: {
          200: termsVersionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postTermsVersionPublish,
  );
}
