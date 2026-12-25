import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createBan,
  liftBan,
  listBans,
  type BanInput,
  type BanListQuery,
} from "../../services/helpdesk/chat/ban-admin.service.js";

/**
 * `/admin/helpdesk/bans*` (#183 D9): the acting organisation's visitor bans.
 */

type Params = { id: string };

export async function getBans(
  request: FastifyRequest<{ Querystring: BanListQuery }>,
  reply: FastifyReply,
) {
  return reply.send(await listBans(request.adminUser!.organization.id, request.query));
}

export async function postBan(request: FastifyRequest<{ Body: BanInput }>, reply: FastifyReply) {
  const admin = request.adminUser!;
  return reply
    .code(201)
    .send(await createBan(admin.organization.id, admin.id, request.body, request.log));
}

export async function deleteBan(request: FastifyRequest<{ Params: Params }>, reply: FastifyReply) {
  const admin = request.adminUser!;
  await liftBan(admin.organization.id, admin.id, request.params.id, request.log);
  return reply.code(204).send();
}
