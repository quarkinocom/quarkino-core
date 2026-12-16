import type { FastifyInstance } from "fastify";
import { postNotificationWebhook } from "../../controllers/webhooks/notification-webhook.controller.js";
import {
  webhookAcceptedSchema,
  webhookErrorSchema,
} from "../../models/webhooks/webhook.schemas.js";

/**
 * A notification provider's delivery callback (M51 T51.4b, #342).
 *
 * The raw body is kept, exactly as the Stripe and carrier webhooks keep theirs,
 * so the signature is verified over the bytes that were sent rather than over a
 * re-serialisation of them. A body that has been through a parser is a
 * different body, and verifying the second one proves nothing about the first.
 */
export default function notificationWebhookRoutes(fastify: FastifyInstance) {
  fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) =>
    done(null, body),
  );

  fastify.post<{ Params: { providerKey: string } }>(
    "/notifications/:providerKey",
    {
      schema: {
        tags: ["webhooks"],
        summary: "Notification delivery receipt callback (signature-verified)",
        operationId: "receiveNotificationWebhook",
        description:
          "Answers 202 for every verified callback — known attempt, unknown attempt, duplicate " +
          "or unreadable payload alike. The response must not reveal whether a message was sent.",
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
    postNotificationWebhook,
  );
}
