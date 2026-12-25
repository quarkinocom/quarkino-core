import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveScopedCapabilities } from "../../services/authz/capability-resolver.js";
import {
  operatorScopeFor,
  type OperatorScope,
} from "../../services/helpdesk/core/operator-scope.js";
import {
  listOperators,
  type OperatorQuery,
} from "../../services/helpdesk/routing/operators.service.js";

/**
 * `/admin/helpdesk/operators` (#183): who in the acting organisation may take
 * a conversation or a team's work. The scope is built as the desk's, from the
 * account's own grants and the organisation `authenticateAdmin` chose.
 */

async function scopeOf(request: FastifyRequest): Promise<OperatorScope> {
  const admin = request.adminUser!;
  return operatorScopeFor(admin.id, admin.organization, await resolveScopedCapabilities(admin.id));
}

export async function getOperators(
  request: FastifyRequest<{ Querystring: OperatorQuery }>,
  reply: FastifyReply,
) {
  const scope = await scopeOf(request);
  const atRoot = request.adminUser!.organization.isRoot;
  return reply.code(200).send(await listOperators(scope, atRoot, request.query));
}
