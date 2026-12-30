import type { FastifyInstance } from "fastify";
import {
  getAdminDeliveries,
  getAdminDeliveryById,
} from "../../controllers/notifications/admin-notification-delivery.controller.js";
import {
  deliveryParamsSchema,
  deliveryResponseSchema,
  listDeliveriesQuerySchema,
  listDeliveriesResponseSchema,
} from "../../models/notifications/notification-delivery.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { ListDeliveriesQuery } from "../../services/notifications/delivery-admin.service.js";

/**
 * The delivery log (#1470 D2), read only. The instance's outbox, so an operator
 * acting in another organisation is refused (403) unless they hold the
 * permission across organisations. There is no resend: see the list's
 * description.
 */
export default function adminNotificationDeliveryRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("notifications.list", "notifications.list");
  const can_view = fastify.requirePermission("notifications.view", "notifications.view");
  const tag = "admin-notifications";
  const security = [{ cookieAuth: [] }];

  fastify.get<{ Querystring: ListDeliveriesQuery }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        "x-stability": "experimental",
        tags: [tag],
        summary:
          "The delivery log: what was sent, to whom (masked), on which channel, and how it went",
        operationId: "listNotificationDeliveries",
        "x-instance-only": "all_orgs",
        description:
          "Newest first, by event, channel kind, status, account and date. The address is masked " +
          "and the message is not here: the log holds no text, and a sign-in code lives only in " +
          "the queue's job. The log is the instance's, so an operator acting in another " +
          "organisation is refused. A failed delivery cannot be sent again from here: the text " +
          "to send is not kept, and a code must never be.",
        security,
        querystring: listDeliveriesQuerySchema,
        response: {
          200: listDeliveriesResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getAdminDeliveries,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        "x-stability": "experimental",
        tags: [tag],
        summary: "One delivery with each try at it",
        operationId: "getNotificationDelivery",
        "x-instance-only": "all_orgs",
        description:
          "The tries in order (which channel, how each ended, what it cost, whether the gateway " +
          "confirmed it) and the reason it failed, with any address in the reason masked.",
        security,
        params: deliveryParamsSchema,
        response: {
          200: deliveryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getAdminDeliveryById,
  );
}
