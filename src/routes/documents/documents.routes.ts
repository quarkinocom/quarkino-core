import type { FastifyInstance } from "fastify";
import { getCurrentTermsDocument } from "../../controllers/documents/terms.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import {
  currentTermsDocumentResponseSchema,
  termsKeyParamsSchema,
} from "../../models/documents/terms.schemas.js";

/**
 * The text people are asked to accept, readable by anybody (M80 T80.15): a
 * sign-up screen shows it before there is a session to ask with.
 */
export default function documentRoutes(fastify: FastifyInstance) {
  fastify.get<{ Params: { key: string } }>(
    "/:key",
    {
      schema: {
        tags: ["documents"],
        summary: "Read the current version of a document",
        operationId: "getCurrentDocument",
        description:
          "The version in force now, in the reader's language where it has one " +
          "(`Accept-Language`), else the instance's fallback. A document with nothing " +
          "published and effective is 404, like one that does not exist: a draft is not public.",
        params: termsKeyParamsSchema,
        response: { 200: currentTermsDocumentResponseSchema, 400: errorRef, 404: errorRef },
      },
    },
    getCurrentTermsDocument,
  );
}
