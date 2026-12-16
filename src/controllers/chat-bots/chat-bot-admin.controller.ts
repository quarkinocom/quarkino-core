import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import {
  listChatBotUpdates,
  registerChatBotWebhook,
  type ChatBotUpdateListQuery,
} from "../../services/chat-bots/chat-bot-admin.service.js";

export async function getChatBotUpdates(
  request: FastifyRequest<{ Querystring: ChatBotUpdateListQuery }>,
  reply: FastifyReply,
) {
  return reply.send(
    await listChatBotUpdates(request.query, adminAccess(request.adminUser!, "notifications.list")),
  );
}

export async function postChatBotWebhook(
  request: FastifyRequest<{ Params: { channelId: string } }>,
  reply: FastifyReply,
) {
  const set = await registerChatBotWebhook(
    request.params.channelId,
    adminAccess(request.adminUser!, "notifications.edit"),
  );
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.NotificationChannelUpdate,
      targetType: AuditTargetType.NotificationChannel,
      targetId: set.channelId,
      metadata: { webhook: "registered", url: set.url },
    },
    request.log,
  );
  return reply.send(set);
}
