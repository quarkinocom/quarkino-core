import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import {
  cancelBroadcast,
  createBroadcast,
  deleteBroadcast,
  getBroadcast,
  listBroadcastDeliveries,
  listBroadcasts,
  previewBroadcast,
  readBroadcastMessage,
  sendBroadcast,
  updateBroadcast,
  type BroadcastDeliveriesQuery,
  type BroadcastInput,
  type BroadcastPatch,
} from "../../services/notifications/broadcasts/broadcast.service.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * Broadcasts at the desk (M81 T81.17).
 *
 * Every write is audited. The entry of a send names the audience by its key
 * and parameters and holds how many accounts it held then: who was written
 * to, and on whose decision, is answerable from that entry alone. The text is
 * in no entry: it is on the broadcast, which is kept.
 */

type Id = { Params: { id: string } };

export async function getBroadcasts(
  request: FastifyRequest<{ Querystring: ListQueryInput & { status?: string } }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send(await listBroadcasts(request.query, locale));
}

export async function getBroadcastById(request: FastifyRequest<Id>, reply: FastifyReply) {
  return reply.code(200).send(await getBroadcast(request.params.id));
}

export async function getBroadcastMessage(
  request: FastifyRequest<Id & { Querystring: { locale?: string } }>,
  reply: FastifyReply,
) {
  const { locale } = request.query;
  return reply.code(200).send(
    await readBroadcastMessage(request.params.id, request.adminUser!.id, {
      ...(locale !== undefined ? { locale } : {}),
    }),
  );
}

export async function getBroadcastDeliveries(
  request: FastifyRequest<Id & { Querystring: BroadcastDeliveriesQuery }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listBroadcastDeliveries(request.params.id, request.query));
}

export async function postBroadcast(
  request: FastifyRequest<{ Body: BroadcastInput }>,
  reply: FastifyReply,
) {
  const result = await createBroadcast(request.body, request.adminUser!.id);
  const broadcast = result.broadcast;
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.BroadcastCreated,
      targetType: AuditTargetType.Broadcast,
      targetId: broadcast.id,
      metadata: {
        title: broadcast.title,
        class: broadcast.class,
        channelId: broadcast.channelId,
        audienceKey: broadcast.audience.key,
        audienceParams: broadcast.audience.params as Prisma.InputJsonObject,
      },
    },
    request.log,
  );
  return reply.code(201).send(result);
}

export async function patchBroadcast(
  request: FastifyRequest<Id & { Body: BroadcastPatch }>,
  reply: FastifyReply,
) {
  const { changed, ...result } = await updateBroadcast(request.params.id, request.body);
  const broadcast = result.broadcast;
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.BroadcastUpdated,
      targetType: AuditTargetType.Broadcast,
      targetId: broadcast.id,
      // What it is after the change, for the fields that decide who is reached.
      metadata: {
        changed,
        class: broadcast.class,
        channelId: broadcast.channelId,
        audienceKey: broadcast.audience.key,
        audienceParams: broadcast.audience.params as Prisma.InputJsonObject,
      },
    },
    request.log,
  );
  return reply.code(200).send(result);
}

export async function deleteBroadcastById(request: FastifyRequest<Id>, reply: FastifyReply) {
  const removed = await deleteBroadcast(request.params.id);
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.BroadcastDeleted,
      targetType: AuditTargetType.Broadcast,
      targetId: request.params.id,
      metadata: removed,
    },
    request.log,
  );
  return reply.code(204).send();
}

export async function postBroadcastPreview(
  request: FastifyRequest<Id & { Body: { locale?: string } | undefined }>,
  reply: FastifyReply,
) {
  const result = await previewBroadcast(request.params.id, request.adminUser!.id, {
    ...(request.body?.locale !== undefined ? { locale: request.body.locale } : {}),
  });
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.BroadcastPreviewed,
      targetType: AuditTargetType.Broadcast,
      targetId: request.params.id,
      metadata: {
        status: result.preview.status,
        channelKind: result.preview.channelKind,
        locale: result.preview.locale,
      },
    },
    request.log,
  );
  return reply.code(200).send(result);
}

export async function postBroadcastSend(request: FastifyRequest<Id>, reply: FastifyReply) {
  const result = await sendBroadcast(request.params.id, request.adminUser!.id);
  const broadcast = result.broadcast;
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.BroadcastSent,
      targetType: AuditTargetType.Broadcast,
      targetId: broadcast.id,
      metadata: {
        title: broadcast.title,
        class: broadcast.class,
        channelId: broadcast.channelId,
        channelKind: broadcast.channelKind,
        audienceKey: broadcast.audience.key,
        audienceParams: broadcast.audience.params as Prisma.InputJsonObject,
        audienceCount: result.audienceCount,
        scheduledAt: broadcast.scheduledAt,
      },
    },
    request.log,
  );
  return reply.code(202).send(result);
}

export async function postBroadcastCancel(request: FastifyRequest<Id>, reply: FastifyReply) {
  const result = await cancelBroadcast(request.params.id, request.adminUser!.id);
  // Asked again of one already cancelled, nothing happened and nothing is recorded.
  if (result.cancelled) {
    await recordAudit(
      {
        actorId: request.adminUser!.id,
        action: AuditAction.BroadcastCancelled,
        targetType: AuditTargetType.Broadcast,
        targetId: result.broadcast.id,
        metadata: { stopped: result.stopped, counts: { ...result.broadcast.counts } },
      },
      request.log,
    );
  }
  return reply.code(200).send(result);
}
