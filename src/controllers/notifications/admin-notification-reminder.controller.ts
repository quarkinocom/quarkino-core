import type { FastifyReply, FastifyRequest } from "fastify";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import {
  getReminderForAdmin,
  listReminderOccurrencesForAdmin,
  listRemindersForAdmin,
  updateReminderForAdmin,
  type UpdateReminderInput,
} from "../../services/notifications/reminders/reminder-admin.service.js";
import { assertPlatformAdmin } from "../../services/organization/organization-access.js";
import type { ListQueryInput } from "../../utils/list-query.js";

export async function getReminders(_request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send(await listRemindersForAdmin());
}

export async function getReminder(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getReminderForAdmin(request.params.key));
}

export async function patchReminder(
  request: FastifyRequest<{ Params: { key: string }; Body: UpdateReminderInput }>,
  reply: FastifyReply,
) {
  const { reminder, before, after } = await updateReminderForAdmin(
    request.params.key,
    request.body,
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.NotificationReminderUpdate,
      targetType: AuditTargetType.NotificationReminder,
      targetId: reminder.key,
      metadata: { before, after },
    },
    request.log,
  );
  return reply.code(200).send({ reminder });
}

export async function getReminderOccurrences(
  request: FastifyRequest<{
    Params: { key: string };
    Querystring: ListQueryInput & { status?: string };
  }>,
  reply: FastifyReply,
) {
  // The rows name orders, baskets and accounts of every organisation, and
  // carry no organisation of their own to narrow by: the platform's to read.
  assertPlatformAdmin(request.adminUser!, "notifications.view");
  return reply
    .code(200)
    .send(await listReminderOccurrencesForAdmin(request.params.key, request.query));
}
