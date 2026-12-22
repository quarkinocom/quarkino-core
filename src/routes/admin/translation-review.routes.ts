import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  getReviewDetail,
  getReviewQueue,
  postReviewApprove,
  postReviewReject,
} from "../../controllers/content/translation-review.controller.js";
import {
  reviewApproveBodySchema,
  reviewApproveResponseSchema,
  reviewDetailResponseSchema,
  reviewQueueQuerySchema,
  reviewQueueResponseSchema,
  reviewRejectBodySchema,
  reviewRejectResponseSchema,
} from "../../models/content/translation-review.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Human review of machine translations (M61 T61.7).
 *
 * The reads are content reading; the two VERBS carry
 * `translation_review.process` — the supervisory grant AC 6 separates from
 * `content.*.create`, which is what REQUESTS (and pays for) a translation.
 * The person who spends is not automatically the person who approves, and no
 * `content.*` wildcard can reach this permission (`grantCovers` is
 * segment-wise — the `orders.reopen` precedent).
 */
/**
 * Both verbs take an optional body (F-335, F-336), and they were bodiless: a
 * caller that sends none must keep working, so an absent body is an empty one
 * before the schema reads it.
 */
const emptyBodyWhenAbsent = (request: FastifyRequest, _reply: unknown, done: () => void) => {
  if (request.body === undefined || request.body === null) request.body = {};
  done();
};

export default function adminTranslationReviewRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_view = fastify.requirePermission("content.*.view", "content.*.view");
  const can_review = fastify.requirePermission(
    "translation_review.process",
    "translation_review.process",
  );

  fastify.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-translation-review"],
        "x-stability": "experimental",
        summary: "The drafts a machine wrote into, awaiting a person",
        operationId: "listTranslationReviews",
        description:
          "DERIVED from what D45.3 already records — a DRAFT carrying machine-origin rows IS the " +
          "review state (AC 1). There is no status field to get out of sync with the truth below.",
        security: [{ cookieAuth: [] }],
        querystring: reviewQueueQuerySchema,
        response: { 200: reviewQueueResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getReviewQueue,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-translation-review"],
        "x-stability": "experimental",
        summary: "One entry's review sheet — source, machine output, staleness",
        operationId: "getTranslationReview",
        description:
          "What a reviewer needs to judge (AC 5): the source each field was made from and the " +
          "machine's output as it currently stands. Their own edit goes through the ordinary " +
          "entry update; nothing on this read is stored.",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        response: { 200: reviewDetailResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getReviewDetail,
  );

  fastify.post<{ Params: { id: string }; Body: { version?: string } }>(
    "/:id/approve",
    {
      onRequest: can_review,
      preValidation: emptyBodyWhenAbsent,
      schema: {
        tags: ["admin-translation-review"],
        "x-stability": "experimental",
        summary: "Approve — verdict on the paying call, lesson to the memory, release to publish",
        operationId: "approveTranslationReview",
        description:
          "The body is optional: `version` is the sheet's, and an approval of a draft rewritten " +
          "since is refused 409 `common.changed_since_read` (F-335). The T61.4 verdict is DERIVED from what survived untouched, never claimed " +
          "(AC 2). Surviving fields whose source still matches are taught to the memory as " +
          "`review`-approved units (T61.1 AC 5); the origin rows then clear, which is what lets " +
          "the entry publish (AC 3).",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        body: reviewApproveBodySchema,
        response: {
          200: reviewApproveResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postReviewApprove,
  );

  fastify.post<{ Params: { id: string }; Body: { reason?: string } }>(
    "/:id/reject",
    {
      onRequest: can_review,
      preValidation: emptyBodyWhenAbsent,
      schema: {
        tags: ["admin-translation-review"],
        "x-stability": "experimental",
        summary: "Reject — the machine text was looked at and refused",
        operationId: "rejectTranslationReview",
        description:
          "Records the discarded verdict on the paying call and clears nothing: the draft stays " +
          "marked and stays unpublishable. An optional `reason` is kept, and the queue and the " +
          "sheet show the rejection until a fresh machine write replaces the text (F-336). A later re-run or a human rewrite takes it from there.",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        body: reviewRejectBodySchema,
        response: {
          200: reviewRejectResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postReviewReject,
  );
}
