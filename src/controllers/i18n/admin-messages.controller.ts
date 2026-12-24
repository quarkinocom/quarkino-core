import type { FastifyReply, FastifyRequest } from "fastify";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { assertSpeaksForTheInstance } from "../../services/authz/org-reach.js";
import {
  getMessageForAdmin,
  listMessagesForAdmin,
  messageOverrideTargetId,
  removeMessageOverride,
  setMessageOverride,
  type ListMessagesQuery,
} from "../../services/i18n/message-admin.service.js";

/**
 * The catalogue's sentences, overridden (#20 D14, ADR D-012 C).
 * `messages:manage` is asked by the route; here, that the caller speaks for
 * the instance: an override is in front of every organisation's customers.
 */
function forTheInstance(request: FastifyRequest): void {
  assertSpeaksForTheInstance(
    adminAccess(request.adminUser!, "messages:manage"),
    "message_override.instance_only",
  );
}

type MessageParams = { locale: string; key: string };

export async function getMessages(
  request: FastifyRequest<{ Querystring: ListMessagesQuery }>,
  reply: FastifyReply,
) {
  forTheInstance(request);
  return reply.code(200).send(await listMessagesForAdmin(request.query));
}

export async function getMessage(
  request: FastifyRequest<{ Params: MessageParams }>,
  reply: FastifyReply,
) {
  forTheInstance(request);
  return reply.code(200).send(await getMessageForAdmin(request.params.locale, request.params.key));
}

export async function putMessage(
  request: FastifyRequest<{ Params: MessageParams; Body: { message: string } }>,
  reply: FastifyReply,
) {
  forTheInstance(request);
  const { locale, key } = request.params;
  const { view, before, changed } = await setMessageOverride(
    locale,
    key,
    request.body.message,
    request.user.userId,
  );
  if (changed) {
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.MessageOverrideSet,
        targetType: AuditTargetType.MessageOverride,
        targetId: messageOverrideTargetId(locale, key),
        metadata: {
          locale,
          key,
          before: before?.message ?? null,
          after: view.override?.message ?? null,
        },
      },
      request.log,
    );
  }
  return reply.code(200).send(view);
}

export async function deleteMessage(
  request: FastifyRequest<{ Params: MessageParams }>,
  reply: FastifyReply,
) {
  forTheInstance(request);
  const { locale, key } = request.params;
  const { view, removed } = await removeMessageOverride(locale, key);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.MessageOverrideRemoved,
      targetType: AuditTargetType.MessageOverride,
      targetId: messageOverrideTargetId(locale, key),
      metadata: { locale, key, before: removed.message, after: null },
    },
    request.log,
  );
  return reply.code(200).send(view);
}
