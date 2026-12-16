import type { FastifyInstance } from "fastify";
import { trackClick, trackOpen } from "../../controllers/notifications/tracking.controller.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Open and click tracking (M51 T51.4c, bundle T30.136).
 *
 * Public and unauthenticated by necessity — they are fetched by a mail client,
 * which carries no session — so they take the `public-unauthenticated`
 * rate-limit tier and answer identically for a known and an unknown token.
 *
 * Neither returns JSON: one is an image and the other is a 302. Each therefore
 * declares its 200 as `content` with its real media type, the way the export
 * downloads do (#532) — a success code with no declared content documents
 * nothing and validates nothing, and the conformance sweep says so. Per
 * response and never an operation-level `produces`, which would claim the error
 * bodies are images too.
 *
 * `list-pagination-contract` and the JSON error envelope do not apply, which is
 * why they are declared here rather than folded into an existing bundle of JSON
 * endpoints.
 */
export default function notificationTrackingRoutes(fastify: FastifyInstance) {
  const tag = "notifications";

  fastify.get<{ Params: { token: string } }>(
    "/track/open/:token",
    {
      config: { rateLimit: { max: 100, timeWindow: "1 minute" } },
      schema: {
        tags: [tag],
        summary: "Open-tracking pixel (returns a 1×1 GIF for any token)",
        operationId: "trackNotificationOpen",
        description:
          "Records that a message was opened, once per delivery. A forged or unknown token " +
          "returns the same image with the same headers — the endpoint must never reveal " +
          "whether a message exists.",
        params: {
          type: "object",
          required: ["token"],
          properties: { token: { type: "string", maxLength: 512 } },
        },
        response: {
          200: {
            description: "A 1×1 transparent GIF, for a known and an unknown token alike.",
            content: { "image/gif": { schema: { type: "string", format: "binary" } } },
          },
          400: errorRef,
        },
      },
    },
    trackOpen,
  );

  fastify.get<{ Params: { token: string } }>(
    "/track/click/:token",
    {
      config: { rateLimit: { max: 100, timeWindow: "1 minute" } },
      schema: {
        tags: [tag],
        summary: "Click redirector (resolves only to the destination stored with the message)",
        operationId: "trackNotificationClick",
        description:
          "The token names a delivery and a link INDEX; the destination is read from the array " +
          "written when the message was sent. There is no caller-supplied target to refuse. An " +
          "unknown token redirects to the instance's own base URL rather than answering 404.",
        params: {
          type: "object",
          required: ["token"],
          properties: { token: { type: "string", maxLength: 512 } },
        },
        response: {
          302: {
            description:
              "A redirect to the destination stored with the message, or to the instance's " +
              "own base URL when the token names nothing.",
            content: { "text/plain": { schema: { type: "string" } } },
          },
          400: errorRef,
        },
      },
    },
    trackClick,
  );
}
