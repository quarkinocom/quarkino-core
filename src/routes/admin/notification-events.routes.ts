import type { SmsForm } from "../../services/notifications/render/contracts.js";
import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import type { NotificationAudience } from "../../generated/prisma/enums.js";
import {
  deleteRouteStep,
  getEvent,
  getEvents,
  patchEvent,
  patchEventChannel,
  postRouteStep,
  putRouteOrder,
  testEvent,
} from "../../controllers/notifications/admin-notification-event.controller.js";
import {
  addRouteStepBodySchema,
  eventChannelParamsSchema,
  eventKeyParamsSchema,
  eventListResponseSchema,
  eventResponseSchema,
  reorderRouteBodySchema,
  routeStepParamsSchema,
  setEventChannelBodySchema,
  testResultSchema,
  toggleEventBodySchema,
} from "../../models/notifications/notification.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import type {
  EventTestTarget,
  SetEventChannelInput,
} from "../../services/notifications/event-admin.service.js";
import {
  notificationEventListQuerySchema,
  testEventBodySchema,
} from "../../models/notifications/notification.schemas.js";

/**
 * Admin notification events + routing. List every registered event, toggle it
 * on/off, bind each channel/audience route to a provider config, and send a
 * test to yourself. Guarded by `notifications:manage` and audited.
 */
export default function adminNotificationEventRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("notifications.list", "notifications.list");
  const can_view = fastify.requirePermission("notifications.view", "notifications.view");
  const can_edit = instanceWrite(fastify, "notifications.edit", "notifications.edit");
  const can_create = instanceWrite(fastify, "notifications.create", "notifications.create");

  const tag = "admin-notifications";
  const sec = [{ cookieAuth: [] }];

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List notification events with routing + declared variables (paginated)",
        operationId: "listNotificationEvents",
        querystring: notificationEventListQuerySchema,
        security: sec,
        response: { 200: eventListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getEvents,
  );

  fastify.get<{ Params: { key: string } }>(
    "/:key",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Get one notification event",
        operationId: "getNotificationEvent",
        security: sec,
        params: eventKeyParamsSchema,
        response: { 200: eventResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getEvent,
  );

  fastify.patch<{ Params: { key: string }; Body: { isEnabled?: boolean; smsForm?: SmsForm } }>(
    "/:key",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Enable or disable an event, or set the form its text messages take",
        operationId: "updateNotificationEvent",
        security: sec,
        params: eventKeyParamsSchema,
        body: toggleEventBodySchema,
        response: {
          200: eventResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchEvent,
  );

  fastify.patch<{ Params: { key: string; channelKind: string }; Body: SetEventChannelInput }>(
    "/:key/channels/:channelKind",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Toggle a channel route and bind it to a provider config",
        operationId: "updateNotificationEventChannel",
        security: sec,
        params: eventChannelParamsSchema,
        body: setEventChannelBodySchema,
        response: {
          200: eventResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchEventChannel,
  );

  // --- Route ordering (M41 T41.2a) ------------------------------------------
  //
  // A route is a LIST — a primary and its fallbacks — so it needs an append, a
  // remove and a reorder. All three are audited: the next message uses the new
  // order without a restart, so there is no deploy record to read instead.

  fastify.post<{
    Params: { key: string; channelKind: string };
    Body: { audience: NotificationAudience; channelId: string };
  }>(
    "/:key/channels/:channelKind/steps",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Append a fallback channel to this event's route",
        operationId: "addNotificationRouteStep",
        security: sec,
        params: eventChannelParamsSchema,
        body: addRouteStepBodySchema,
        response: {
          200: eventResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postRouteStep,
  );

  fastify.delete<{ Params: { key: string; stepId: string } }>(
    "/:key/route-steps/:stepId",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Remove a fallback step (the primary is not removable)",
        operationId: "removeNotificationRouteStep",
        security: sec,
        params: routeStepParamsSchema,
        response: {
          200: eventResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteRouteStep,
  );

  fastify.put<{
    Params: { key: string; channelKind: string };
    Body: { audience: NotificationAudience; stepIds: string[] };
  }>(
    "/:key/channels/:channelKind/order",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Reorder this event's route (the whole list, primary first)",
        operationId: "setNotificationRouteOrder",
        security: sec,
        params: eventChannelParamsSchema,
        body: reorderRouteBodySchema,
        response: {
          200: eventResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putRouteOrder,
  );

  fastify.post<{ Params: { key: string }; Body: EventTestTarget | null }>(
    "/:key/test",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Send a test of this event to yourself via its current routing",
        operationId: "testNotificationEvent",
        description:
          "Tries one route of the event: with no body, the first that is on, a user's before an " +
          "administrator's. `channelKind` and `audience` name another. 400 where that kind cannot " +
          "reach the caller, such as an SMS with no verified phone.",
        security: sec,
        params: eventKeyParamsSchema,
        body: testEventBodySchema,
        response: {
          200: testResultSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    testEvent,
  );
}
