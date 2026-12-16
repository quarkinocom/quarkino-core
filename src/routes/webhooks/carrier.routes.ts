import type { FastifyInstance } from "fastify";
import { postCarrierWebhook } from "../../controllers/webhooks/carrier-webhook.controller.js";
import {
  webhookAcceptedSchema,
  webhookErrorSchema,
} from "../../models/webhooks/webhook.schemas.js";

/**
 * The carrier tracking-callback route (M29 T29.23). Like the Stripe webhook it
 * keeps the **raw body** so a provider's signature can be verified before the
 * payload is trusted. No provider consumes it yet — the surface is declared, not
 * implemented (DoD).
 */
export default function carrierWebhookRoutes(fastify: FastifyInstance) {
  fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) =>
    done(null, body),
  );

  fastify.post<{ Params: { providerKey: string } }>(
    "/carrier/:providerKey",
    {
      schema: {
        tags: ["webhooks"],
        "x-stability": "experimental",
        summary: "Carrier tracking callback (signature-verified; no provider wired yet)",
        operationId: "receiveCarrierWebhook",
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
          503: webhookErrorSchema,
        },
      },
    },
    postCarrierWebhook,
  );
}
