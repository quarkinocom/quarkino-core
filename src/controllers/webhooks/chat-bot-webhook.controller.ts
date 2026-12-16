import type { FastifyReply, FastifyRequest } from "fastify";
import { findBotChannel } from "../../repositories/chat-bots/chat-bot-update.repository.js";
import { CHAT_BOT_API_TYPE } from "../../services/chat-bots/provider.js";
import { receiveUpdate } from "../../services/chat-bots/updates.js";
import { webhookProofHolds } from "../../services/chat-bots/webhook-proof.js";

/**
 * A messenger posting an update to one of the instance's bots (M81 T81.16).
 *
 * 🔒 The proof is checked BEFORE the body is read as anything: who is
 * speaking decides whether there is an update at all. A channel that does not
 * exist, is not a bot's, is switched off, has no webhook set, or was shown the
 * wrong proof are one answer, 401, so the route says nothing about which
 * channels there are.
 *
 * Then the update is recorded and its chat's turn is asked for, and the
 * answer is 200 at once: the handler runs in the worker. A body that is not an
 * update is also 200. The messenger cannot mend it, and an error would only
 * be delivered again.
 */
export async function postChatBotUpdate(
  request: FastifyRequest<{ Params: { channelId: string; proof?: string } }>,
  reply: FastifyReply,
) {
  const found = await findBotChannel(request.params.channelId);
  const channel = found && found.type === CHAT_BOT_API_TYPE && found.isActive ? found : null;
  const proved = webhookProofHolds(channel?.config ?? null, {
    header: (name) => {
      const value = request.headers[name];
      return typeof value === "string" ? value : undefined;
    },
    segment: request.params.proof,
  });
  if (!channel || !proved) return reply.code(401).send({ error: "unauthorised" });

  let update: unknown;
  try {
    update = JSON.parse(typeof request.body === "string" ? request.body : "");
  } catch {
    request.log.warn({ channelId: channel.id }, "chat-bots: a delivery was not JSON; ignored");
    return reply.code(200).send({ ok: true });
  }
  const received = await receiveUpdate({ id: channel.id, config: channel.config }, update);
  if (received === "not_an_update") {
    request.log.warn({ channelId: channel.id }, "chat-bots: a delivery was not an update; ignored");
  }
  return reply.code(200).send({ ok: true });
}
