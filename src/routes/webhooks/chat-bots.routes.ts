import type { FastifyInstance } from "fastify";
import { postChatBotUpdate } from "../../controllers/webhooks/chat-bot-webhook.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import { webhookErrorSchema } from "../../models/webhooks/webhook.schemas.js";

/**
 * Where a messenger posts a bot's updates (M81 T81.16, D81.8).
 *
 * One handler behind two paths, because the two messengers prove themselves
 * two ways: `POST /webhooks/chat/{channelId}` for one that returns the
 * webhook's secret in a header, and `POST /webhooks/chat/{channelId}/{proof}`
 * for one that was given no secret to return, where the secret is the path's
 * last segment. A channel is served on the path its dialect uses and refused
 * on the other (`services/chat-bots/webhook-proof.ts`).
 *
 * The body is kept as text and parsed after the proof holds, as the other
 * webhooks keep theirs. The reader of the answer is the messenger: `{ ok }`,
 * and a flat `{ error }`, not this API's envelope (#532).
 */
const ackSchema = {
  type: "object",
  additionalProperties: false,
  properties: { ok: { type: "boolean" } },
  description: "The delivery was received. The update is handled afterwards, in the worker.",
} as const;

/** An update is small; a megabyte is far past the largest either messenger posts. */
const BODY_LIMIT = 1024 * 1024;

export default function chatBotWebhookRoutes(fastify: FastifyInstance) {
  fastify.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) =>
    done(null, body),
  );

  fastify.post<{ Params: { channelId: string } }>(
    "/chat/:channelId",
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        tags: ["webhooks"],
        summary: "A messenger's update for a bot channel (secret in a header)",
        description:
          "Posted by a messenger whose webhook returns its secret in a header (Telegram: " +
          "`X-Telegram-Bot-Api-Secret-Token`). 401 for anything that does not prove itself, " +
          "whatever the reason. The update is recorded once by its id and handled in the worker, " +
          "in its chat's order.",
        operationId: "receiveChatBotUpdate",
        "x-stability": "experimental",
        params: {
          type: "object",
          additionalProperties: false,
          required: ["channelId"],
          properties: { channelId: { type: "string", minLength: 1, maxLength: 64 } },
        },
        // The messenger reads these, not our own clients (#532). A path that
        // is not a channel's id or a proof's length never reaches the handler:
        // that 400 is the validator's, in this API's own envelope.
        response: { 200: ackSchema, 400: errorRef, 401: webhookErrorSchema },
      },
    },
    postChatBotUpdate,
  );

  fastify.post<{ Params: { channelId: string; proof: string } }>(
    "/chat/:channelId/:proof",
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        tags: ["webhooks"],
        summary: "A messenger's update for a bot channel (secret in the path)",
        description:
          "Posted by a messenger whose `setWebhook` takes no secret (Bale): the secret is the " +
          "path's last segment, and the request log redacts it. A channel whose messenger sends " +
          "a header is refused here. Otherwise as `POST /webhooks/chat/{channelId}`.",
        operationId: "receiveChatBotUpdateByPathSecret",
        "x-stability": "experimental",
        params: {
          type: "object",
          additionalProperties: false,
          required: ["channelId", "proof"],
          properties: {
            channelId: { type: "string", minLength: 1, maxLength: 64 },
            proof: { type: "string", minLength: 1, maxLength: 256 },
          },
        },
        // The messenger reads these, not our own clients (#532). A path that
        // is not a channel's id or a proof's length never reaches the handler:
        // that 400 is the validator's, in this API's own envelope.
        response: { 200: ackSchema, 400: errorRef, 401: webhookErrorSchema },
      },
    },
    postChatBotUpdate,
  );
}
