import type { FastifyReply, FastifyRequest } from "fastify";
import { listAssignableRoles } from "../../services/organization/membership-admin.service.js";

/** The roles the caller may give a member or an invitation of this organisation (#349); the route asks whether they administer it. */
export async function getAssignableRoles(
  request: FastifyRequest<{
    Params: { id: string };
    Querystring: { page: number; pageSize: number };
  }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  return reply.code(200).send(await listAssignableRoles(request.params.id, admin, request.query));
}
