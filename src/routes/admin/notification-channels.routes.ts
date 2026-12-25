import type { FastifyInstance } from "fastify";
import { instanceRead, instanceWrite } from "../../plugins/instance-guard.js";
import {
  deleteChannelHandler,
  deleteChannelPattern,
  getChannelPatterns,
  putChannelPattern,
  getChannel,
  getChannels,
  patchChannel,
  postChannel,
  testChannelHandler,
  verifyChannelHandler,
} from "../../controllers/notifications/admin-notification-channel.controller.js";
import {
  bindChannelPatternBodySchema,
  bindChannelPatternResponseSchema,
  channelListResponseSchema,
  channelPatternListResponseSchema,
  channelPatternParamsSchema,
  channelResponseSchema,
  createChannelBodySchema,
  idParamsSchema,
  testResultSchema,
  updateChannelBodySchema,
} from "../../models/notifications/notification.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  CreateChannelInput,
  UpdateChannelInput,
} from "../../services/notifications/channel-admin.service.js";
import type { BindPatternInput } from "../../services/notifications/patterns/pattern-admin.service.js";

/**
 * Admin notification provider configs (channels). Secrets are encrypted on
 * write and masked on read; a connection test and a test-send help an admin
 * confirm a config works. Guarded by `notifications:manage` and audited.
 */
export default function adminNotificationChannelRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = instanceRead(fastify, "notifications.list", "notifications.list");
  const can_view = instanceRead(fastify, "notifications.view", "notifications.view");
  const can_create = instanceWrite(fastify, "notifications.create", "notifications.create");
  const can_edit = instanceWrite(fastify, "notifications.edit", "notifications.edit");
  const can_destroy = instanceWrite(fastify, "notifications.destroy", "notifications.destroy");
  const can_process = instanceWrite(fastify, "notifications.process", "notifications.process");

  const tag = "admin-notifications";
  const sec = [{ cookieAuth: [] }];

  fastify.get(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List notification channels (secrets masked)",
        operationId: "listNotificationChannels",
        security: sec,
        response: { 200: channelListResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getChannels,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Get one notification channel (secret masked)",
        operationId: "getNotificationChannel",
        security: sec,
        params: idParamsSchema,
        response: { 200: channelResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getChannel,
  );

  fastify.post<{ Body: CreateChannelInput }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a notification channel (SMTP password stored encrypted)",
        operationId: "createNotificationChannel",
        security: sec,
        body: createChannelBodySchema,
        response: {
          201: channelResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postChannel,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateChannelInput }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a channel (omit config.pass to keep the stored password)",
        operationId: "updateNotificationChannel",
        security: sec,
        params: idParamsSchema,
        body: updateChannelBodySchema,
        response: {
          200: channelResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchChannel,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a channel (blocked while it is the only route of an event)",
        operationId: "deleteNotificationChannel",
        security: sec,
        params: idParamsSchema,
        response: {
          204: { type: "null" },
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteChannelHandler,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/verify",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Test the channel connection (no message sent)",
        operationId: "verifyNotificationChannel",
        security: sec,
        params: idParamsSchema,
        response: { 200: testResultSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    verifyChannelHandler,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/test",
    {
      onRequest: can_process,
      schema: {
        tags: [tag],
        summary: "Send a test notification through this channel to yourself",
        operationId: "testNotificationChannel",
        security: sec,
        params: idParamsSchema,
        response: { 200: testResultSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    testChannelHandler,
  );

  // ── The gateway's approved patterns, bound to events on this channel (M80 T80.10) ──

  fastify.get<{ Params: { id: string } }>(
    "/:id/patterns",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "List the approved patterns bound on a channel",
        operationId: "listNotificationChannelPatterns",
        description:
          "Every pattern this channel sends, by event, audience and language, with how its gateway " +
          "takes a pattern's values. 409 `notification.channel_sends_no_patterns` for a channel " +
          "whose gateway has no such thing.",
        security: sec,
        params: idParamsSchema,
        response: {
          200: channelPatternListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    getChannelPatterns,
  );

  fastify.put<{ Params: { id: string }; Body: BindPatternInput }>(
    "/:id/patterns",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Bind an approved pattern to an event on a channel",
        operationId: "bindNotificationChannelPattern",
        description:
          "Says which of the gateway's patterns this channel sends for one event, audience and " +
          "language, and which event variable feeds each of the pattern's parameters. The pattern " +
          "itself is written and approved in the gateway's own panel. Binding the same event, " +
          "audience and language again replaces what was bound. Where the gateway can be asked, " +
          "it is: a code it does not know and parameters that are not the pattern's are refused " +
          "(422), and `check` says whether the pattern is approved.",
        security: sec,
        params: idParamsSchema,
        body: bindChannelPatternBodySchema,
        response: {
          200: bindChannelPatternResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    putChannelPattern,
  );

  fastify.delete<{ Params: { id: string; patternId: string } }>(
    "/:id/patterns/:patternId",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Remove a pattern bound on a channel",
        operationId: "unbindNotificationChannelPattern",
        security: sec,
        params: channelPatternParamsSchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteChannelPattern,
  );
}
