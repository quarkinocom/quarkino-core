import type { FastifyInstance } from "fastify";
import { postPaymentWebhook } from "../../controllers/webhooks/payment-webhook.controller.js";
import {
  webhookAcceptedSchema,
  webhookErrorSchema,
} from "../../models/webhooks/webhook.schemas.js";

/**
 * The generic payment callback route (M29 T29.25c). Like the Stripe and carrier
 * webhooks it keeps the **raw body** so a provider's signature can be verified
 * before the payload is trusted. It confirms/fails a `PaymentTransaction` by its
 * `providerRef`; no built-in provider posts here yet (Stripe has its own), so the
 * surface is declared ahead of the first redirect/async gateway.
 */
export default function paymentWebhookRoutes(fastify: FastifyInstance) {
  fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) =>
    done(null, body),
  );

  fastify.post<{ Params: { providerKey: string } }>(
    "/payment/:providerKey",
    {
      schema: {
        tags: ["webhooks"],
        summary: "Generic payment callback (signature-verified; confirms a transaction by ref)",
        operationId: "receivePaymentWebhook",
        params: {
          type: "object",
          required: ["providerKey"],
          properties: { providerKey: { type: "string" } },
        },
        // The provider reads these, not our own clients (#532).
        response: {
          202: webhookAcceptedSchema,
          401: webhookErrorSchema,
          404: webhookErrorSchema,
          // The provider's own shape, like the statuses above it — this surface
          // does not serve our clients (#532), so it does not serve `errorRef`.
          409: webhookErrorSchema,
          422: webhookErrorSchema,
          503: webhookErrorSchema,
        },
      },
    },
    postPaymentWebhook,
  );
}
