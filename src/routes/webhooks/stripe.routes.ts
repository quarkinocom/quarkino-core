import type { FastifyInstance } from "fastify";
import { postStripeWebhook } from "../../controllers/webhooks/stripe-webhook.controller.js";
import { webhookAckSchema } from "../../models/webhooks/webhook.schemas.js";

/**
 * The Stripe webhook lives in its own encapsulation so it can keep the **raw
 * request body** (needed for signature verification) — the content-type parser
 * added here overrides the app's JSON parser for this scope only.
 */
export default function stripeWebhookRoutes(fastify: FastifyInstance) {
  fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) =>
    done(null, body),
  );

  fastify.post(
    "/stripe",
    {
      // The webhook is machine-facing — verified by signature, not a session —
      // so it declares no security scheme. Its responses are Stripe's contract,
      // not this API's envelope (#532).
      schema: {
        tags: ["webhooks"],
        summary: "Stripe payment webhook (signature-verified, idempotent)",
        operationId: "receiveStripeWebhook",
        description:
          "400 for a signature this endpoint checked and could not verify, which is Stripe's own " +
          "contract. **503 when `STRIPE_WEBHOOK_SECRET` is not set** (#883): an unarmed " +
          "deployment is not a bad request, and the three sibling webhook surfaces already " +
          "distinguish the two. Stripe retries any non-2xx, so a 503 costs nothing but tells an " +
          "operator that no order can settle here until the secret lands.",
        response: { 200: webhookAckSchema, 400: webhookAckSchema, 503: webhookAckSchema },
      },
    },
    postStripeWebhook,
  );
}
