import type { FastifyInstance } from "fastify";
import { getConfirm, getUnsubscribe, postSubscribe } from "../controllers/newsletter.controller.js";
import {
  confirmParamsSchema,
  newsletterStatusResponseSchema,
  subscribeBodySchema,
} from "../schemas/newsletter.schemas.js";
import { errorRef } from "../../../../models/common.schemas.js";
import type { SubscribeBody } from "../schemas/newsletter.types.js";

/**
 * Newsletter opt-in (double opt-in for new emails). No auth: anyone can
 * subscribe from the storefront footer. Subscribe is rate-limited so it can't
 * be abused to spam confirmation emails at a victim's inbox.
 */
export default function newsletterRoutes(fastify: FastifyInstance) {
  fastify.post<{ Body: SubscribeBody }>(
    "/subscribe",
    {
      // Optional, never required: the storefront footer has no session. A valid
      // token lets the ADDRESS'S OWNER skip the double opt-in; anything else —
      // no token, an expired one, a deactivated account — is a guest, and a
      // guest is asked to confirm by email (#909).
      onRequest: fastify.authenticateOptional,
      config: {
        rateLimit: { max: 5, timeWindow: "10 minutes" },
      },
      schema: {
        tags: ["newsletter"],
        summary: "Subscribe an email to the newsletter (double opt-in for new emails)",
        operationId: "subscribeNewsletter",
        description:
          "An existing account is subscribed immediately (status `subscribed`); a new email gets a " +
          "confirmation email and returns status `pending`. Rate-limited to prevent inbox abuse.",
        body: subscribeBodySchema,
        response: { 200: newsletterStatusResponseSchema, 400: errorRef, 429: errorRef },
      },
    },
    postSubscribe,
  );

  fastify.get<{ Params: { token: string } }>(
    "/confirm/:token",
    {
      schema: {
        tags: ["newsletter"],
        summary: "Confirm a double-opt-in subscription (redirects to the storefront)",
        operationId: "confirmNewsletterSubscription",
        description:
          "Opened from the emailed link. Processes the single-use token and 302-redirects to " +
          "`{PUBLIC_WEB_URL}/newsletter/confirmed?status=subscribed|invalid|expired`.",
        params: confirmParamsSchema,
      },
    },
    getConfirm,
  );

  fastify.get<{ Params: { token: string } }>(
    "/unsubscribe/:token",
    {
      schema: {
        tags: ["newsletter"],
        summary: "One-click unsubscribe (GDPR); redirects to the storefront",
        operationId: "unsubscribeNewsletter",
        description:
          "Opened from the unsubscribe link in an email. Marks the subscriber UNSUBSCRIBED " +
          "(idempotently) and 302-redirects to `{PUBLIC_WEB_URL}/newsletter/unsubscribed?status=" +
          "unsubscribed|invalid`.",
        params: confirmParamsSchema,
      },
    },
    getUnsubscribe,
  );
}
