import { opensAccounts } from "../../services/authz/admin-access.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createRemark,
  deleteRemark,
  listRemarks,
  readThread,
  updateRemark,
} from "../../services/remarks/remark.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/** Admin remarks (M37 T37.3a). */
function actor(request: FastifyRequest) {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    capabilities: admin.capabilities,
    organizationId: admin.organization.id,
    opensAccounts: opensAccounts(admin),
  };
}

export async function getRemarks(
  request: FastifyRequest<{
    Params: { targetType: string; targetId: string };
    Querystring: ListQueryInput;
  }>,
  reply: FastifyReply,
) {
  const result = await listRemarks(
    request.params.targetType,
    request.params.targetId,
    actor(request),
    request.query,
  );
  // Internal notes about a person. Never a shared cache.
  return reply.header("cache-control", "private, no-store").code(200).send(result);
}

export async function postRemark(
  request: FastifyRequest<{
    Params: { targetType: string; targetId: string };
    Body: { body: string; parentId?: string; isPinned?: boolean };
  }>,
  reply: FastifyReply,
) {
  const remark = await createRemark(
    request.params.targetType,
    request.params.targetId,
    actor(request),
    request.body,
  );
  return reply.code(201).send(remark);
}

export async function patchRemark(
  request: FastifyRequest<{ Params: { id: string }; Body: { body?: string; isPinned?: boolean } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await updateRemark(request.params.id, actor(request), request.body));
}

export async function deleteRemarkById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteRemark(request.params.id, actor(request));
  return reply.code(204).send();
}

export async function getRemarkThread(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send(await readThread(request.params.id, actor(request)));
}
