import type { FastifyInstance } from "fastify";
import {
  deleteWebhookSubscriptionById,
  getWebhookDeliveries,
  getWebhookEvents,
  getWebhookSubscriptionById,
  getWebhookSubscriptions,
  patchWebhookSubscription,
  postWebhookDeliveryResend,
  postWebhookSecretRotation,
  postWebhookSubscription,
  postWebhookTest,
} from "../../controllers/admin/webhook.controller.js";
import {
  createdWebhookSubscriptionResponseSchema,
  createWebhookSubscriptionBodySchema,
  rotatedWebhookSecretResponseSchema,
  rotateWebhookSecretBodySchema,
  updateWebhookSubscriptionBodySchema,
  webhookDeliveryListQuerySchema,
  webhookDeliveryListResponseSchema,
  webhookDeliveryParamsSchema,
  webhookDeliveryResponseSchema,
  webhookEventCatalogueResponseSchema,
  webhookSubscriptionIdParamsSchema,
  webhookSubscriptionListQuerySchema,
  webhookSubscriptionListResponseSchema,
  webhookSubscriptionResponseSchema,
} from "../../models/admin/webhook.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";
import type {
  CreateWebhookSubscriptionInput,
  UpdateWebhookSubscriptionInput,
  WebhookDeliveryListQuery,
} from "../../services/webhooks/subscriptions.js";
import type { ListQueryInput } from "../../utils/list-query.js";

const tag = "admin-webhooks";
const sec = [{ cookieAuth: [] }];

const STABILITY = "experimental";

/** Said of every route: who may, and on whose behalf. */
const INSTANCE_ONLY =
  "Only an operator acting for the instance, in the root organisation or holding the " +
  "permission across organisations, is served (403 `webhook.subscriptions_are_the_instances`): " +
  "a subscription receives every organisation's events.";

/**
 * Outbound webhooks at the desk (#1246 T5–T7, `docs/milestones/1246-outbound-webhooks.md`).
 *
 * Behind the `webhooks` feature (404 while it is off) and `webhooks:manage`,
 * which the developer and the super-admin hold and no operational role does.
 * Every WRITE also asks for a fresh step-up, whatever the instance's 2FA
 * policy says: a subscription is a channel out of the instance, and an
 * unattended browser must not be able to open one.
 */
export default function adminWebhookRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const freshStepUp = buildFreshStepUpGuard(fastify);

  fastify.get<{ Querystring: ListQueryInput }>(
    "/",
    {
      onRequest: fastify.requirePermission("webhooks.list", "GET /admin/webhooks"),
      config: {
        listCounts: {
          on: { enabled: true },
          off: { enabled: false },
          failing: { state: "failing" },
        },
      },
      schema: {
        tags: [tag],
        summary: "List webhook subscriptions (paginated)",
        operationId: "listWebhookSubscriptions",
        "x-instance-only": "all_orgs",
        description:
          "The URLs subscribed to domain events, with whether each is on, why the system " +
          "switched one off, and since when it fails. No secret is in this response. " +
          INSTANCE_ONLY,
        "x-stability": STABILITY,
        security: sec,
        querystring: webhookSubscriptionListQuerySchema,
        response: {
          200: webhookSubscriptionListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getWebhookSubscriptions,
  );

  fastify.post<{ Body: CreateWebhookSubscriptionInput }>(
    "/",
    {
      onRequest: [
        fastify.requirePermission("webhooks.create", "POST /admin/webhooks"),
        freshStepUp,
      ],
      schema: {
        tags: [tag],
        summary: "Subscribe a URL to domain events (its secret answered once)",
        operationId: "createWebhookSubscription",
        "x-instance-only": "all_orgs",
        description:
          "Answers the subscription and its signing secret, and **this response is the only " +
          "place the secret appears**. The URL is `https:` with a public host (422 " +
          "`webhook.url_invalid`, `webhook.url_not_https`, `webhook.url_private`); each event is " +
          "one composed here (422 `webhook.event_unknown`). Sent with `Cache-Control: no-store`. " +
          "Requires a FRESH step-up. " +
          INSTANCE_ONLY,
        "x-stability": STABILITY,
        security: sec,
        body: createWebhookSubscriptionBodySchema,
        response: {
          201: createdWebhookSubscriptionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    postWebhookSubscription,
  );

  fastify.get(
    "/events",
    {
      onRequest: fastify.requirePermission("webhooks.view", "GET /admin/webhooks/events"),
      schema: {
        tags: [tag],
        summary: "List the events a webhook can be sent",
        operationId: "listWebhookEvents",
        "x-instance-only": "all_orgs",
        description:
          "Every domain event composed on this instance, by key, with what it states, the " +
          "version that promises its payload, its stability and the JSON Schema of its payload " +
          "(the envelope's `data`), and `webhook.test`, which nobody subscribes to. The same " +
          "list is this document's `webhooks`, where `spec:diff` holds each payload as it holds " +
          "a response. " +
          INSTANCE_ONLY,
        "x-stability": STABILITY,
        security: sec,
        response: {
          200: webhookEventCatalogueResponseSchema,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getWebhookEvents,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: fastify.requirePermission("webhooks.view", "GET /admin/webhooks/:id"),
      schema: {
        tags: [tag],
        summary: "Read a webhook subscription",
        operationId: "getWebhookSubscription",
        "x-instance-only": "all_orgs",
        description:
          "The subscription as it stands. No secret is in this response. " + INSTANCE_ONLY,
        "x-stability": STABILITY,
        security: sec,
        params: webhookSubscriptionIdParamsSchema,
        response: {
          200: webhookSubscriptionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getWebhookSubscriptionById,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateWebhookSubscriptionInput }>(
    "/:id",
    {
      onRequest: [
        fastify.requirePermission("webhooks.edit", "PATCH /admin/webhooks/:id"),
        freshStepUp,
      ],
      schema: {
        tags: [tag],
        summary: "Change a webhook subscription",
        operationId: "updateWebhookSubscription",
        "x-instance-only": "all_orgs",
        description:
          "Its URL, events, description, and whether it is on. `enabled: true` switches on a " +
          "subscription an operator or the system switched off, and forgets since when it " +
          "failed. The same refusals as creating one. Requires a FRESH step-up. " +
          INSTANCE_ONLY,
        "x-stability": STABILITY,
        security: sec,
        params: webhookSubscriptionIdParamsSchema,
        body: updateWebhookSubscriptionBodySchema,
        response: {
          200: webhookSubscriptionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchWebhookSubscription,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: [
        fastify.requirePermission("webhooks.destroy", "DELETE /admin/webhooks/:id"),
        freshStepUp,
      ],
      schema: {
        tags: [tag],
        summary: "Delete a webhook subscription",
        operationId: "deleteWebhookSubscription",
        "x-instance-only": "all_orgs",
        description:
          "The subscription and the log of what was sent to it. A delivery still to be tried " +
          "is not sent. Requires a FRESH step-up. " +
          INSTANCE_ONLY,
        "x-stability": STABILITY,
        security: sec,
        params: webhookSubscriptionIdParamsSchema,
        response: {
          204: { type: "null", description: "Deleted." },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteWebhookSubscriptionById,
  );

  fastify.get<{ Params: { id: string }; Querystring: WebhookDeliveryListQuery }>(
    "/:id/deliveries",
    {
      onRequest: fastify.requirePermission("webhooks.view", "GET /admin/webhooks/:id/deliveries"),
      schema: {
        tags: [tag],
        summary: "List what was sent to a webhook subscription (paginated)",
        operationId: "listWebhookDeliveries",
        "x-instance-only": "all_orgs",
        description:
          "Each event sent to the subscription, newest first: its status, how many attempts, " +
          "when the next is, and what the last was answered (a status code and the first line " +
          "of an error, never the receiver's body). The payload is not in this response. " +
          "Kept 30 days. " +
          INSTANCE_ONLY,
        "x-stability": STABILITY,
        security: sec,
        params: webhookSubscriptionIdParamsSchema,
        querystring: webhookDeliveryListQuerySchema,
        response: {
          200: webhookDeliveryListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getWebhookDeliveries,
  );

  fastify.post<{ Params: { id: string; deliveryId: string } }>(
    "/:id/deliveries/:deliveryId/resend",
    {
      onRequest: [
        fastify.requirePermission(
          "webhooks.edit",
          "POST /admin/webhooks/:id/deliveries/:deliveryId/resend",
        ),
        freshStepUp,
      ],
      schema: {
        tags: [tag],
        summary: "Send a delivery again",
        operationId: "resendWebhookDelivery",
        "x-instance-only": "all_orgs",
        description:
          "Puts a delivered or failed delivery back on its way: the same event and the same " +
          "`webhook-id`, so a receiver that had it dedupes, and a new round of ten attempts. " +
          "Answers 202 with the delivery as it now stands, pending. 409 " +
          "`webhook.delivery_pending` while it is still to be tried; 409 " +
          "`webhook.subscription_disabled` while the subscription is off. Requires a FRESH " +
          "step-up. " +
          INSTANCE_ONLY,
        "x-stability": STABILITY,
        security: sec,
        params: webhookDeliveryParamsSchema,
        response: {
          202: webhookDeliveryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postWebhookDeliveryResend,
  );

  fastify.post<{ Params: { id: string }; Body: { expirePrevious?: boolean } | undefined }>(
    "/:id/rotate-secret",
    {
      onRequest: [
        fastify.requirePermission("webhooks.edit", "POST /admin/webhooks/:id/rotate-secret"),
        freshStepUp,
      ],
      schema: {
        tags: [tag],
        summary: "Rotate a webhook subscription's secret (the new one answered once)",
        operationId: "rotateWebhookSecret",
        "x-instance-only": "all_orgs",
        description:
          "Answers a new signing secret, and **this response is the only place it appears**. " +
          "The current one keeps signing beside it for 24 hours (two signatures on each " +
          "request, until `previousSecretExpiresAt`), unless `expirePrevious` stops it at once. " +
          "The body is an object, `{}` for the defaults. 409 `webhook.secret_rotated_meanwhile` " +
          "when another rotation landed first. Sent with " +
          "`Cache-Control: no-store`. Requires a FRESH step-up. " +
          INSTANCE_ONLY,
        "x-stability": STABILITY,
        security: sec,
        params: webhookSubscriptionIdParamsSchema,
        body: rotateWebhookSecretBodySchema,
        response: {
          200: rotatedWebhookSecretResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postWebhookSecretRotation,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/test",
    {
      onRequest: [
        fastify.requirePermission("webhooks.edit", "POST /admin/webhooks/:id/test"),
        freshStepUp,
      ],
      schema: {
        tags: [tag],
        summary: "Send a webhook subscription a test event",
        operationId: "sendTestWebhook",
        "x-instance-only": "all_orgs",
        description:
          "Sends the event `webhook.test`, whose data is `{ subscriptionId }`, signed as any " +
          "other, with a `webhook-id` of its own. It is a delivery like any other: in the " +
          "subscription's log, and tried again on failure. Answers 202 with it, pending. 409 " +
          "`webhook.subscription_disabled` while the subscription is off. Requires a FRESH " +
          "step-up. " +
          INSTANCE_ONLY,
        "x-stability": STABILITY,
        security: sec,
        params: webhookSubscriptionIdParamsSchema,
        response: {
          202: webhookDeliveryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postWebhookTest,
  );
}
