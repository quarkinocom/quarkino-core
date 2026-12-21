import type { FastifyReply, FastifyRequest } from "fastify";
import {
  confirmTimelineNode,
  readTimeline,
  recordTimelineNodeForAdmin,
} from "../../services/timeline/timeline.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

/** Admin timeline reads and confirmations (M37 T37.2). */
export async function getTimeline(
  request: FastifyRequest<{
    Params: { targetType: string; targetId: string };
    Querystring: { page?: number; pageSize?: number };
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const locale = await resolveRequestLocale(request);
  const result = await readTimeline(
    request.params.targetType,
    request.params.targetId,
    { capabilities: admin.capabilities, organizationId: admin.organization.id },
    locale,
    request.query,
  );
  return reply.header("content-language", locale).code(200).send(result);
}

export async function postRecordTimelineNode(
  request: FastifyRequest<{
    Params: { targetType: string; targetId: string };
    Body: { kind: string; type: string; note?: string };
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const locale = await resolveRequestLocale(request);
  const node = await recordTimelineNodeForAdmin(
    request.params.targetType,
    request.params.targetId,
    { capabilities: admin.capabilities, organizationId: admin.organization.id },
    admin,
    request.body,
    locale,
  );
  return reply.header("content-language", locale).code(201).send(node);
}

export async function postConfirmTimelineNode(
  request: FastifyRequest<{ Params: { nodeId: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const node = await confirmTimelineNode(
    request.params.nodeId,
    { capabilities: admin.capabilities, organizationId: admin.organization.id },
    admin.id,
  );
  return reply
    .code(200)
    .send({ confirmedAt: node.confirmedAt!.toISOString(), confirmedById: node.confirmedById! });
}
