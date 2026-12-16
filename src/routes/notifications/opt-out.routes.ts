import type { FastifyInstance } from "fastify";
import { optOut } from "../../controllers/notifications/opt-out.controller.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The one-click way out of marketing for an account (#1330).
 *
 * Public and unauthenticated by necessity: it is opened from an email, by
 * somebody who may not be signed in. The token is signed and names an account;
 * what it can do is switch that account's marketing off, which the account's
 * owner can switch back on. It answers with a redirect, like the newsletter's
 * unsubscribe link, so it declares its 302 with a media type rather than a
 * JSON body.
 */
export default function notificationOptOutRoutes(fastify: FastifyInstance) {
  fastify.get<{ Params: { token: string } }>(
    "/opt-out/:token",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: {
        tags: ["notifications"],
        summary: "One-click opt-out of marketing messages (redirects to the storefront)",
        operationId: "optOutOfMarketingNotifications",
        description:
          "Opened from the link in a marketing message sent to a previous customer who never " +
          "subscribed. Switches marketing off for the account the token names, on every " +
          "channel (idempotently), and 302-redirects to " +
          "`{PUBLIC_WEB_URL}/notifications/opted-out?status=opted_out|invalid`.",
        params: {
          type: "object",
          required: ["token"],
          properties: { token: { type: "string", maxLength: 512 } },
        },
        response: {
          302: {
            description: "A redirect to the storefront page that says what happened.",
            content: { "text/plain": { schema: { type: "string" } } },
          },
          400: errorRef,
        },
      },
    },
    optOut,
  );
}
