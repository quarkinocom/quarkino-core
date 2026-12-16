import type { FastifyInstance } from "fastify";
import {
  deletePushDevice,
  getInbox,
  getInboxUnreadCount,
  getPushDevices,
  postInboxItemRead,
  postInboxReadAll,
  postPushDevice,
} from "../../controllers/account/inbox.controller.js";
import {
  inboxItemParamsSchema,
  inboxListResponseSchema,
  inboxQuerySchema,
  markAllReadResponseSchema,
  pushDeviceCreatedResponseSchema,
  pushDeviceListResponseSchema,
  registerPushDeviceBodySchema,
  unreadCountResponseSchema,
} from "../../models/notifications/inbox.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { requireFeature } from "../../plugins/require-feature.js";
import type {
  InboxQuery,
  PushSubscriptionInput,
} from "../../services/notifications/inbox.service.js";

/**
 * A person's own inbox, and the browsers they push to (M41 T41.3c, T41.1f).
 *
 * The inbox stopped being a case-feature side effect when the inbox became a
 * CHANNEL: these rows are now written by `notify()` like an email is, with a
 * template, a locale and a delivery record behind each one. So the API is a
 * general one rather than the case surface it grew out of.
 *
 * Every read is scoped by the authenticated user in the query itself. There is
 * no route parameter naming a person, deliberately: an endpoint that takes a
 * user id is an endpoint somebody will eventually call with a different one.
 */
export default function inboxRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  const tag = "profile";
  const sec = [{ cookieAuth: [] }];

  fastify.get<{ Querystring: InboxQuery }>(
    "/inbox",
    {
      schema: {
        tags: [tag],
        summary: "List my in-app notifications",
        operationId: "listMyInbox",
        description:
          "Paginated, newest first. `unread=true` narrows it to what has not been read; " +
          "`group` filters by event-key prefix (`order`, `case`, `auth`).",
        security: sec,
        querystring: inboxQuerySchema,
        response: { 200: inboxListResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    getInbox,
  );

  /**
   * The most-polled endpoint the product will have — a bell icon asks on every
   * page — so it is its own route serving one integer from the existing
   * `(userId, readAt, createdAt)` index, rather than a page of rows counted.
   */
  fastify.get(
    "/inbox/unread-count",
    {
      schema: {
        tags: [tag],
        summary: "How many of my notifications are unread",
        operationId: "getMyInboxUnreadCount",
        security: sec,
        response: { 200: unreadCountResponseSchema, 401: errorRef },
      },
    },
    getInboxUnreadCount,
  );

  fastify.post<{ Params: { id: string } }>(
    "/inbox/:id/read",
    {
      schema: {
        tags: [tag],
        summary: "Mark one notification read (idempotent)",
        operationId: "markMyInboxItemRead",
        security: sec,
        params: inboxItemParamsSchema,
        response: { 204: { type: "null" }, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    postInboxItemRead,
  );

  fastify.post(
    "/inbox/read-all",
    {
      schema: {
        tags: [tag],
        summary: "Mark every unread notification read (idempotent)",
        operationId: "markAllMyInboxRead",
        security: sec,
        response: { 200: markAllReadResponseSchema, 401: errorRef },
      },
    },
    postInboxReadAll,
  );

  // --- push devices ---------------------------------------------------------

  fastify.get(
    "/push-devices",
    {
      schema: {
        tags: [tag],
        summary: "The browsers registered to receive my push notifications",
        operationId: "listMyPushDevices",
        description:
          "A label and two dates per device. The endpoint and the browser keys are never " +
          "returned: together they are the ability to push to that device.",
        security: sec,
        response: { 200: pushDeviceListResponseSchema, 401: errorRef },
      },
    },
    getPushDevices,
  );

  fastify.post<{ Body: PushSubscriptionInput }>(
    "/push-devices",
    {
      // Only a new registration is the feature's (M72 T72.9). With it off
      // nothing is pushed, and a browser already registered stays on the list
      // above for its owner to see and remove: it is data held about them.
      onRequest: requireFeature("web_push_notifications"),
      // Rate-limited because registration writes a row per distinct endpoint,
      // and an endpoint is a string the client supplies — without a ceiling, a
      // loop is an unbounded table.
      config: { rateLimit: { max: 20, timeWindow: "1 hour" } },
      schema: {
        tags: [tag],
        summary: "Register this browser for push notifications",
        operationId: "registerMyPushDevice",
        description:
          "Idempotent per endpoint: re-registering the same browser updates it. A subscription " +
          "already registered to another account is refused rather than reassigned.",
        security: sec,
        body: registerPushDeviceBodySchema,
        response: {
          201: pushDeviceCreatedResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postPushDevice,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/push-devices/:id",
    {
      schema: {
        tags: [tag],
        summary: "Stop pushing to this browser",
        operationId: "deleteMyPushDevice",
        security: sec,
        params: inboxItemParamsSchema,
        response: { 204: { type: "null" }, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    deletePushDevice,
  );
}
