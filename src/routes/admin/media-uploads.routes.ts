import type { FastifyInstance } from "fastify";
import {
  postUploadConfirm,
  postUploadGrant,
} from "../../controllers/media/upload-grant.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import { assetResponseSchema } from "../../models/media/media.schemas.js";
import {
  createUploadGrantBodySchema,
  uploadGrantIdParamsSchema,
  uploadGrantResponseSchema,
} from "../../models/media/upload-grant.schemas.js";
import type { IssueGrantInput } from "../../services/media/upload-grant.service.js";

/**
 * Direct-to-storage uploads (M60, #202/#203).
 *
 * Its own file under the same `/media` prefix rather than three more routes in
 * `media.routes.ts`, because it is a different KIND of surface. The media
 * library's endpoints move bytes through this server and return a resource;
 * these mint and redeem a short-lived capability, and the file never touches
 * the server at all. They fail differently, they are attacked differently, and
 * they earn their own QA bundle rather than four more acceptance criteria on a
 * bundle about multipart and image processing.
 */
export default function adminMediaUploadRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  // The same grant the in-process upload needs. Uploading a file is one right
  // however the bytes travel, and a second permission would let an operator be
  // refused at the library and admitted at the bucket.
  const can_create = fastify.requirePermission("media.create", "media.create");

  fastify.post<{ Body: IssueGrantInput }>(
    "/uploads",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-media"],
        summary: "Mint a grant for a direct-to-storage upload",
        operationId: "mintMediaUploadGrant",
        description:
          "Returns a short-lived signed POST to send the file to, plus the grant id to name at " +
          "confirm. The policy decides the size range and the accepted types and storage enforces " +
          "them before it accepts a byte; the client never chooses the key. Confirm the upload " +
          "afterwards, or the object is swept and nothing is kept.",
        security: [{ cookieAuth: [] }],
        body: createUploadGrantBodySchema,
        response: {
          201: uploadGrantResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          415: errorRef,
          413: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    postUploadGrant,
  );

  /**
   * Redeem the grant (M60 T60.4, #203).
   *
   * `media.create`, the same right as minting — and not a second permission,
   * because minting and confirming are two halves of one act. An operator who
   * could mint but not confirm would fill the bucket with objects nobody could
   * turn into assets, which is the worst of both.
   *
   * Not metered. The spend already happened at the mint; throttling the confirm
   * would leave paid-for objects unclaimed in the bucket and push callers into
   * abandoning uploads they have already made.
   */
  fastify.post<{ Params: { id: string } }>(
    "/uploads/:id/confirm",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-media"],
        summary: "Confirm a direct upload and create its asset",
        operationId: "confirmMediaUpload",
        description:
          "Verifies the object exists, sniffs the bytes, applies the policy recorded on the grant " +
          "— never one named in this request — and creates the asset the in-process upload would " +
          "have created for the same file. Idempotent: confirming twice returns the same asset.",
        security: [{ cookieAuth: [] }],
        params: uploadGrantIdParamsSchema,
        response: {
          200: assetResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          410: errorRef,
          // 422, not 413/415: the confirm reads an object already in storage, so
          // the multipart parser is not in this path at all, and the media
          // service's own caps answer 422. The two it used to declare came from
          // a table that read `MediaTooLargeError` as a 413 from its NAME.
          422: errorRef,
        },
      },
    },
    postUploadConfirm,
  );
}
