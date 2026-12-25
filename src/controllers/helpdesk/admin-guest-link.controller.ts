import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveScopedCapabilities } from "../../services/authz/capability-resolver.js";
import { operatorScopeFor } from "../../services/helpdesk/core/operator-scope.js";
import { reissueGuestLink } from "../../services/helpdesk/guest/guest-link-reissue.service.js";

/** `POST /admin/helpdesk/tickets/{conversationId}/guest-link` (#182 C11): a guest's new link. */
export async function postGuestLink(
  request: FastifyRequest<{ Params: { conversationId: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const scope = await operatorScopeFor(
    admin.id,
    admin.organization,
    await resolveScopedCapabilities(admin.id),
  );
  return reply
    .code(201)
    .send(await reissueGuestLink(scope, request.params.conversationId, request.log));
}
