import type { FastifyReply, FastifyRequest } from "fastify";
import type { AgentStatus } from "../../models/helpdesk/admin-agent.schemas.js";
import { resolveScopedCapabilities } from "../../services/authz/capability-resolver.js";
import {
  operatorScopeFor,
  type OperatorScope,
} from "../../services/helpdesk/core/operator-scope.js";
import {
  getAgent,
  heartbeatAgent,
  setAgentStatus,
} from "../../services/helpdesk/routing/agent.service.js";

/**
 * `/admin/helpdesk/me` (#182 C8): the caller's own status and presence in the
 * acting organisation. The scope is built as the desk builds it, from the
 * account's own grants and the organisation `authenticateAdmin` chose.
 */

async function scopeOf(request: FastifyRequest): Promise<OperatorScope> {
  const admin = request.adminUser!;
  return operatorScopeFor(admin.id, admin.organization, await resolveScopedCapabilities(admin.id));
}

export async function getMe(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send(await getAgent(await scopeOf(request)));
}

export async function postMeHeartbeat(request: FastifyRequest, reply: FastifyReply) {
  await heartbeatAgent(await scopeOf(request));
  return reply.code(204).send();
}

export async function putMeStatus(
  request: FastifyRequest<{ Body: { status: AgentStatus } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await setAgentStatus(await scopeOf(request), request.body.status, request.log));
}
