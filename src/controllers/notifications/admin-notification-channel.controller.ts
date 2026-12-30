import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createChannelForAdmin,
  deleteChannelForAdmin,
  getChannelForAdmin,
  listChannelsForAdmin,
  testChannelForAdmin,
  updateChannelForAdmin,
  verifyChannelForAdmin,
  type CreateChannelInput,
  type UpdateChannelInput,
} from "../../services/notifications/channel-admin.service.js";
import {
  bindChannelPattern,
  listChannelPatterns,
  unbindChannelPattern,
  type BindPatternInput,
} from "../../services/notifications/patterns/pattern-admin.service.js";
import { namedFor } from "../../services/notifications/channel-name.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { localisedTestResult } from "./test-result-edge.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";

function audit(request: FastifyRequest, action: AuditActionValue, id: string, name: string) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.NotificationChannel,
      targetId: id,
      metadata: { name }, // name only — never the config/secret
    },
    request.log,
  );
}

export async function getChannels(request: FastifyRequest, reply: FastifyReply) {
  const locale = await resolveRequestLocale(request);
  const channels = await listChannelsForAdmin();
  return reply.send({ channels: channels.map((channel) => namedFor(channel, locale)) });
}

export async function getChannel(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply.send(namedFor(await getChannelForAdmin(request.params.id), locale));
}

export async function postChannel(
  request: FastifyRequest<{ Body: CreateChannelInput }>,
  reply: FastifyReply,
) {
  const channel = await createChannelForAdmin(request.body);
  await audit(request, AuditAction.NotificationChannelCreate, channel.id, channel.name);
  return reply.code(201).send(channel);
}

export async function patchChannel(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateChannelInput }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const channel = await updateChannelForAdmin(request.params.id, request.body, locale);
  await audit(request, AuditAction.NotificationChannelUpdate, channel.id, channel.name);
  return reply.send(namedFor(channel, locale));
}

export async function deleteChannelHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteChannelForAdmin(request.params.id);
  await audit(request, AuditAction.NotificationChannelDelete, request.params.id, "");
  return reply.code(204).send();
}

export async function verifyChannelHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.send(
    await localisedTestResult(request, await verifyChannelForAdmin(request.params.id)),
  );
}

export async function testChannelHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const result = await testChannelForAdmin(request.params.id, {
    id: request.adminUser!.id,
    email: request.adminUser!.email ?? null,
  });
  await audit(request, AuditAction.NotificationChannelTest, request.params.id, "");
  return reply.send(await localisedTestResult(request, result));
}

export async function getChannelPatterns(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.send(await listChannelPatterns(request.params.id));
}

export async function putChannelPattern(
  request: FastifyRequest<{ Params: { id: string }; Body: BindPatternInput }>,
  reply: FastifyReply,
) {
  const bound = await bindChannelPattern(request.params.id, request.body);
  // The event it was bound for, and never the code's values: there are none here.
  await audit(
    request,
    AuditAction.NotificationChannelUpdate,
    request.params.id,
    bound.pattern.eventKey,
  );
  return reply.send(bound);
}

export async function deleteChannelPattern(
  request: FastifyRequest<{ Params: { id: string; patternId: string } }>,
  reply: FastifyReply,
) {
  await unbindChannelPattern(request.params.id, request.params.patternId);
  await audit(request, AuditAction.NotificationChannelUpdate, request.params.id, "pattern removed");
  return reply.code(204).send();
}
