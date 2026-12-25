import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createWidget,
  getWidget,
  listWidgets,
  revokeWidget,
  rotateSecret,
  updateWidget,
  type WidgetInput,
} from "../../services/helpdesk/chat/widget-admin.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * `/admin/helpdesk/widgets*` (#183 D2): the acting organisation's chat widgets.
 */

type Params = { id: string };
type ListQuery = ListQueryInput & { state?: "active" | "inactive" | "revoked" };

export async function getWidgets(
  request: FastifyRequest<{ Querystring: ListQuery }>,
  reply: FastifyReply,
) {
  return reply.send(await listWidgets(request.adminUser!.organization.id, request.query));
}

export async function getWidgetById(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  return reply.send(await getWidget(request.adminUser!.organization.id, request.params.id));
}

export async function postWidget(
  request: FastifyRequest<{ Body: WidgetInput & { name: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  return reply
    .code(201)
    .send(await createWidget(admin.organization.id, admin.id, request.body, request.log));
}

export async function patchWidget(
  request: FastifyRequest<{ Params: Params; Body: WidgetInput }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  return reply.send(
    await updateWidget(
      admin.organization.id,
      admin.id,
      request.params.id,
      request.body,
      request.log,
    ),
  );
}

export async function deleteWidget(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  return reply.send(
    await revokeWidget(admin.organization.id, admin.id, request.params.id, request.log),
  );
}

export async function postWidgetSecretRotation(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const rotated = await rotateSecret(
    admin.organization.id,
    admin.id,
    request.params.id,
    request.log,
  );
  // The secret is in this answer and nowhere else: no cache keeps it.
  return reply.header("cache-control", "no-store").code(200).send(rotated);
}
