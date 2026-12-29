import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import { purgeRetentionNow } from "../../services/retention/purge-now.service.js";

export async function postRetentionPurge(request: FastifyRequest, reply: FastifyReply) {
  const admin = request.adminUser!;
  return reply.code(200).send(
    await purgeRetentionNow({
      actorId: admin.id,
      reach: adminAccess(admin, "settings:manage"),
    }),
  );
}
