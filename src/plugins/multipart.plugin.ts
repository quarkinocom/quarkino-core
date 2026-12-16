import fastifyMultipart from "@fastify/multipart";
import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { MAX_VIDEO_BYTES } from "../services/media/video.js";

/**
 * The most file parts one request may carry.
 *
 * Exported because the refusal has to name it: `@fastify/multipart` aborts with
 * `FST_FILES_LIMIT` and its own English string, and the error handler turns that
 * into the contract envelope with this number in the message (#924, #1038).
 */
export const MULTIPART_FILE_LIMIT = 1;

/**
 * The byte ceiling the PARSER aborts at, before any policy is consulted.
 *
 * Instance-wide and constant — the video cap, the largest thing we accept. The
 * per-kind caps are much smaller and are enforced in the media service after
 * the content sniff, because which kind arrived is not knowable until then. A
 * caller who exceeds THIS one is refused before their bytes are buffered, which
 * is the whole point of the limit and is why the refusal cannot name a policy.
 */
export const MULTIPART_REQUEST_CEILING_BYTES = MAX_VIDEO_BYTES;

/**
 * The ceiling that actually applied to THIS request.
 *
 * 🔴 The admin media upload narrows the parser's limit per request —
 * `request.file({ limits: { fileSize: streamCeilingFor(policy) } })` — so the
 * number a refusal must name is the policy's, not the plugin's. The error
 * handler cannot compute it: the abort arrives with nothing but a code. So the
 * caller that narrows the limit records what it narrowed it TO, and a refusal
 * that names 200 MB on a policy capped at 8 is impossible rather than unlikely.
 */
declare module "fastify" {
  interface FastifyRequest {
    uploadCeilingBytes?: number;
  }
}

/**
 * Enables `multipart/form-data` uploads (media, form file fields). The hard
 * ceiling is the video cap — the largest thing we accept; per-kind limits
 * (images are much smaller) are enforced in the media service. One file per
 * request keeps upload handlers simple.
 */
export default fp(async function multipartPlugin(fastify: FastifyInstance) {
  fastify.decorateRequest("uploadCeilingBytes", undefined);
  await fastify.register(fastifyMultipart, {
    limits: {
      fileSize: MULTIPART_REQUEST_CEILING_BYTES,
      files: MULTIPART_FILE_LIMIT,
    },
  });
});
