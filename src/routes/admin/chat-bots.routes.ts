import type { FastifyInstance } from "fastify";
import {
  getChatBotUpdates,
  postChatBotUpdateRetry,
  postChatBotUpdateSettle,
  postChatBotWebhook,
} from "../../controllers/chat-bots/chat-bot-admin.controller.js";
import {
  chatBotChannelParamsSchema,
  chatBotUpdateActionResponseSchema,
  chatBotUpdateParamsSchema,
  chatBotUpdateListQuerySchema,
  chatBotUpdateListResponseSchema,
  chatBotWebhookResponseSchema,
} from "../../models/chat-bots/chat-bot-admin.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { ChatBotUpdateListQuery } from "../../services/chat-bots/chat-bot-admin.service.js";

/**
 * The bots at the desk (D11 of #1470). A bot itself is a notification channel
 * and is edited there; this is what only the module knows of it.
 */
export default function adminChatBotRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const common = {
    tags: ["admin-chat-bots"],
    "x-stability": "experimental",
    security: [{ cookieAuth: [] }],
  } as const;
  const errors = { 400: errorRef, 401: errorRef, 403: errorRef };

  fastify.get<{ Querystring: ChatBotUpdateListQuery }>(
    "/updates",
    {
      onRequest: fastify.requirePermission("notifications.list", "GET /admin/chat-bots/updates"),
      schema: {
        ...common,
        summary: "What a messenger posted to the bots, and what became of it",
        operationId: "listChatBotUpdates",
        "x-instance-only": "all_orgs",
        description:
          "Newest first, kept for thirty days. `status=KEPT` is what an operator looks for: a " +
          "payment notice that settled nothing is there with its amount and its references. " +
          "What a person wrote, and the chat it was written in, are never in the answer.",
        querystring: chatBotUpdateListQuerySchema,
        response: { 200: chatBotUpdateListResponseSchema, ...errors },
      },
    },
    getChatBotUpdates,
  );

  fastify.post<{ Params: { channelId: string } }>(
    "/channels/:channelId/webhook",
    {
      onRequest: fastify.requirePermission(
        "notifications.edit",
        "POST /admin/chat-bots/channels/:channelId/webhook",
      ),
      schema: {
        ...common,
        summary: "Tell the messenger where to post a bot's updates",
        operationId: "registerChatBotWebhook",
        "x-instance-only": "all_orgs",
        description:
          "What `quarkino chat:webhook:set` does: a new secret is made, the messenger is told, " +
          "and the channel keeps it boxed. The address is the instance's own (`PUBLIC_APP_URL`) " +
          "and the secret is never in the answer. Done again, it rotates the secret. 404 where " +
          "the channel is not a bot's, 409 where it has no token, 502 `chat_bots.webhook.refused` " +
          "where the messenger refused; the channel is then as it was. 502 " +
          "`chat_bots.webhook.unanswered` where its answer was lost: the old secret and the new " +
          "are both accepted until this is done again and answered.",
        params: chatBotChannelParamsSchema,
        response: {
          200: chatBotWebhookResponseSchema,
          ...errors,
          404: errorRef,
          409: errorRef,
          502: errorRef,
        },
      },
    },
    postChatBotWebhook,
  );

  fastify.post<{ Params: { id: string } }>(
    "/updates/:id/retry",
    {
      onRequest: fastify.requirePermission(
        "notifications.edit",
        "POST /admin/chat-bots/updates/:id/retry",
      ),
      schema: {
        ...common,
        summary: "Give a failed or kept update another go",
        operationId: "retryChatBotUpdate",
        "x-instance-only": "all_orgs",
        description:
          "A `FAILED` or `KEPT` update goes back to `PENDING` with no attempts, and its chat's " +
          "turn is asked for: it is handled again, in the chat's order. 409 for any other " +
          "status (so asked twice, it is queued once). Audited.",
        params: chatBotUpdateParamsSchema,
        response: {
          200: chatBotUpdateActionResponseSchema,
          ...errors,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postChatBotUpdateRetry,
  );

  fastify.post<{ Params: { id: string } }>(
    "/updates/:id/settle",
    {
      onRequest: fastify.requirePermission(
        "notifications.edit",
        "POST /admin/chat-bots/updates/:id/settle",
      ),
      schema: {
        ...common,
        summary: "Close a failed or kept update as looked at",
        operationId: "settleChatBotUpdate",
        "x-instance-only": "all_orgs",
        description:
          "A `FAILED` or `KEPT` update becomes `SETTLED`, so the next operator does not look at " +
          "it again. The row stays for thirty days like any other. 409 for any other status. " +
          "Audited.",
        params: chatBotUpdateParamsSchema,
        response: {
          200: chatBotUpdateActionResponseSchema,
          ...errors,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postChatBotUpdateSettle,
  );
}
