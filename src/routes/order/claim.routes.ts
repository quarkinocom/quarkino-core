import { multipartBody } from "../../models/openapi-extensions.js";
import type { FastifyInstance } from "fastify";
import {
  getClaimReasons,
  getMyClaim,
  getMyOrderClaims,
  postCancelMyClaim,
  postClaimEvidence,
  postRaiseClaim,
} from "../../controllers/claim/claim.controller.js";
import {
  cancelClaimBodySchema,
  claimEvidenceResponseSchema,
  claimIdParamsSchema,
  claimListResponseSchema,
  claimReasonListResponseSchema,
  claimResponseSchema,
  raiseClaimBodySchema,
} from "../../models/claim/claim.schemas.js";
import { orderIdParamsSchema } from "../../models/order/order.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * A signed-in customer's own returns (M40 T40.1c).
 *
 * Every route is scoped to the caller, and another customer's order or claim is
 * a 404 — never a 403, which would confirm it exists.
 */
export function myClaimRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  const tag = "returns";
  const sec = [{ cookieAuth: [] }];

  fastify.get(
    "/reasons",
    {
      schema: {
        tags: [tag],
        summary: "The reasons a return may be raised under",
        operationId: "listMyReturnReasons",
        description:
          "Each carries its own rules: a deadline in days or none at all, and whether evidence " +
          "is required. An owner adds one without a deploy.",
        security: sec,
        response: { 200: claimReasonListResponseSchema, 401: errorRef },
      },
    },
    getClaimReasons,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags: [tag],
        summary: "One of my returns",
        operationId: "getMyReturn",
        security: sec,
        params: claimIdParamsSchema,
        response: { 200: claimResponseSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    getMyClaim,
  );

  fastify.post<{ Params: { id: string }; Body: { confirm: boolean; note?: string } }>(
    "/:id/cancel",
    {
      schema: {
        tags: [tag],
        summary: "Withdraw a return I raised",
        operationId: "cancelMyReturn",
        description:
          "Only while it is still in the raised state. Once the goods are with us, finishing the " +
          "decision is ours and the refusal says so.",
        security: sec,
        params: claimIdParamsSchema,
        body: cancelClaimBodySchema,
        response: {
          200: claimResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postCancelMyClaim,
  );
}

/** Raising and listing returns against one of the caller's orders. */
export function myOrderClaimRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  const tag = "returns";
  const sec = [{ cookieAuth: [] }];

  fastify.post<{
    Params: { id: string };
    Body: {
      reasonKey: string;
      items: { orderLineId: string; quantity: number; reason?: string | null }[];
      note?: string | null;
      evidenceAssetIds?: string[];
    };
  }>(
    "/:id/claims",
    {
      schema: {
        tags: [tag],
        summary: "Raise a return against specific lines of an order",
        operationId: "raiseMyOrderClaim",
        description:
          "The reason decides the window and whether evidence is required. Everything is checked " +
          "before anything is written — a claim half-created because the fourth line failed is " +
          "worse than a refusal.",
        security: sec,
        params: orderIdParamsSchema,
        body: raiseClaimBodySchema,
        response: {
          201: claimResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postRaiseClaim,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/claims/evidence",
    {
      schema: {
        tags: [tag],
        summary: "Upload one evidence file against an order, to cite when raising a return",
        operationId: "uploadMyOrderClaimEvidence",
        description:
          "Multipart, field `file`; images and PDFs up to 10 MB. Answers `{ assetId }` to put in " +
          "`evidenceAssetIds` when the return is raised. Stored PRIVATELY — it is never served by " +
          "the public media proxy. The id is single-use and only this order's returns may cite it.",
        security: sec,
        params: orderIdParamsSchema,
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: { name: "file", description: "The evidence: an image or a PDF, up to 10 MB." },
        }),
        response: {
          201: claimEvidenceResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          415: errorRef,
          413: errorRef,
          422: errorRef,
          409: errorRef,
        },
      },
      config: {
        // The same shape the form upload carries: bounded per caller, generous
        // enough for a return that needs several photographs.
        rateLimit: { max: 20, timeWindow: "10 minutes" },
      },
    },
    postClaimEvidence,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/claims",
    {
      schema: {
        tags: [tag],
        summary: "The returns I raised against this order",
        operationId: "listMyOrderClaims",
        security: sec,
        params: orderIdParamsSchema,
        response: { 200: claimListResponseSchema, 401: errorRef, 404: errorRef },
      },
    },
    getMyOrderClaims,
  );
}
