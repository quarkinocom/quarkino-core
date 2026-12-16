import type { FastifyInstance } from "fastify";
import {
  getMyTermsDocuments,
  postAcceptTermsDocument,
} from "../../controllers/documents/terms.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  acceptTermsBodySchema,
  acceptTermsResponseSchema,
  myTermsDocumentsResponseSchema,
  termsKeyParamsSchema,
} from "../../models/documents/terms.schemas.js";

/**
 * Where a person stands on each document, and their acceptance (M80 T80.15).
 *
 * There is no route to accept for somebody else, for an operator or for a
 * support visit: an acceptance is evidence only as the person's own act.
 */
export default function meDocumentRoutes(fastify: FastifyInstance) {
  const secured = [{ cookieAuth: [] }];

  fastify.get(
    "/documents",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["documents"],
        summary: "List each document, its current version, and the version I accepted",
        operationId: "listMyDocuments",
        description:
          "Every document with a version in force. `acceptanceRequired` is true where the " +
          "document is required and its current version is not accepted: a route guarded by it " +
          "answers 403 `documents.acceptance_required` until it is.",
        security: secured,
        response: { 200: myTermsDocumentsResponseSchema, 401: errorRef },
      },
    },
    getMyTermsDocuments,
  );

  fastify.post<{ Params: { key: string }; Body: { version: number } }>(
    "/documents/:key/accept",
    {
      onRequest: fastify.authenticate,
      config: { rateLimit: { max: 30, timeWindow: "10 minutes" } },
      schema: {
        tags: ["documents"],
        summary: "Accept the current version of a document",
        operationId: "acceptMyDocument",
        description:
          "Records who, which version, when, and the address and device the request came from. " +
          "`version` is the one the person was shown and must be the current one: another is " +
          "409 `documents.version_not_current`. Accepting twice is accepting once. A support " +
          "session acting as the person is refused: the act is theirs alone.",
        security: secured,
        params: termsKeyParamsSchema,
        body: acceptTermsBodySchema,
        response: {
          200: acceptTermsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          429: errorRef,
        },
      },
    },
    postAcceptTermsDocument,
  );
}
