import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveScopedCapabilities } from "../../services/authz/capability-resolver.js";
import {
  createCannedReply,
  listCannedRepliesFor,
  patchCannedReply,
  removeCannedReply,
  type CannedActor,
  type CannedReplyInput,
  type CannedReplyListQuery,
  type CannedReplyPatch,
} from "../../services/helpdesk/canned/canned-reply.service.js";
import { operatorScopeFor } from "../../services/helpdesk/core/operator-scope.js";

/**
 * `/admin/helpdesk/canned-replies` (#182 C11): the acting organisation's
 * canned replies. Which ones the caller sees and may change is decided per
 * reply in the service (`x-authorization: target`).
 */

async function actorOf(request: FastifyRequest): Promise<CannedActor> {
  const admin = request.adminUser!;
  const scope = await operatorScopeFor(
    admin.id,
    admin.organization,
    await resolveScopedCapabilities(admin.id),
  );
  return { scope, grants: admin.grants };
}

type Params = { id: string };

export async function getCannedReplies(
  request: FastifyRequest<{ Querystring: CannedReplyListQuery }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listCannedRepliesFor(await actorOf(request), request.query));
}

export async function postCannedReply(
  request: FastifyRequest<{ Body: CannedReplyInput }>,
  reply: FastifyReply,
) {
  return reply
    .code(201)
    .send(await createCannedReply(await actorOf(request), request.body, request.log));
}

export async function patchCannedReplyById(
  request: FastifyRequest<{ Params: Params; Body: CannedReplyPatch }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await patchCannedReply(await actorOf(request), request.params.id, request.body, request.log),
    );
}

export async function deleteCannedReplyById(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  await removeCannedReply(await actorOf(request), request.params.id, request.log);
  return reply.code(204).send();
}
