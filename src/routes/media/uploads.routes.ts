import { multipartBody } from "../../models/openapi-extensions.js";
import type { FastifyInstance } from "fastify";
import { postLocalUpload } from "../../controllers/media/local-upload.controller.js";
import { LOCAL_UPLOAD_PATH } from "../../lib/storage/local-storage.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The endpoint a LOCAL grant posts to — this instance standing in for a bucket
 * (M60 T60.7, #50).
 *
 * ## Why it is here rather than under `/admin`
 *
 * This is the address a browser posts a signed grant to, and on an instance
 * running direct-to-storage that address is the bucket's. The signed policy is
 * the credential in both shapes, so requiring a session on one of them would
 * make the two disagree about who may upload — which is the one thing the mode
 * flag claims they do not.
 *
 * ## Why it is its own file rather than two more lines in `media.routes.ts`
 *
 * Bundles own route FILES, one lane each: the media proxy belongs to `T30.13`
 * in lane L1 and this belongs to `T30.176` in L5, and `endpoint-bundles.test.ts`
 * refuses a file claimed by two. That is not bookkeeping — the lane letter is
 * what switches the 🔒/💰/🌍 review lenses, and a file in two lanes is a file
 * reviewed under whichever one happens to be read first.
 */
export default function mediaUploadRoutes(fastify: FastifyInstance) {
  fastify.post(
    // Sliced off the shared constant rather than retyped: the driver builds a
    // grant's `url` from the same value, and a route that disagreed with it
    // would mint grants that post to nothing.
    LOCAL_UPLOAD_PATH.replace("/media", ""),
    {
      schema: {
        tags: ["media"],
        summary: "Receive a direct upload on an instance that stores media in-process",
        operationId: "receiveLocalUpload",
        description:
          "The signed grant issued by POST /admin/media/uploads is the credential; there is no " +
          "session. Exists only when MEDIA_STORAGE_MODE=in_process — on any other instance this " +
          "path answers 404, because there it is not an endpoint that refuses but one that does " +
          "not exist.",
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: { name: "file", description: "The object, after every signed field of the grant." },
          anyField: "A signed field of the grant, sent before the file part.",
        }),
        response: {
          204: {},
          400: errorRef,
          403: errorRef,
          404: errorRef,
          // The three the multipart parser answers with, before this handler
          // runs: a body that is not multipart, one over the request ceiling,
          // one it could not parse (#924, #1038).
          413: errorRef,
          415: errorRef,
        },
      },
    },
    postLocalUpload,
  );
}
