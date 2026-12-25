import type { FastifyReply, FastifyRequest } from "fastify";
import { permissionGranted } from "../../services/authz/catalog.js";
import { resolveScopedCapabilities } from "../../services/authz/capability-resolver.js";
import { getConversation } from "../../services/helpdesk/core/conversation.service.js";
import {
  operatorScopeFor,
  type OperatorScope,
} from "../../services/helpdesk/core/operator-scope.js";
import {
  convertChatToTicket,
  type ConvertInput,
} from "../../services/helpdesk/chat/lifecycle/convert.service.js";
import { endChatAsAgent } from "../../services/helpdesk/chat/lifecycle/end.service.js";
import {
  transferChat,
  type TransferInput,
} from "../../services/helpdesk/chat/lifecycle/transfer.service.js";
import { ForbiddenError } from "../../utils/app-error.js";

/**
 * `/admin/helpdesk/conversations/{id}/end|transfer|convert-to-ticket` (#183
 * D6): a live chat's operator writes. The scope is built as the desk's
 * (`operatorScopeFor` over the account's own grants and the acting
 * organisation `authenticateAdmin` chose), and each answers the conversation
 * as the desk's `GET` does.
 */

type Params = { id: string };

async function scopeOf(request: FastifyRequest): Promise<OperatorScope> {
  const admin = request.adminUser!;
  return operatorScopeFor(admin.id, admin.organization, await resolveScopedCapabilities(admin.id));
}

const mayAssign = (request: FastifyRequest) =>
  permissionGranted(request.adminUser!.grants, "helpdesk_assignments.edit");

export async function postChatEnd(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  const scope = await scopeOf(request);
  await endChatAsAgent(scope, { assign: mayAssign(request) }, request.params.id, request.log);
  return reply.code(200).send(await getConversation(scope, request.params.id, request.log));
}

/**
 * The transfer's guard is "either" (§3.2): `helpdesk:assign`, or
 * `helpdesk:work` handing over the chat one serves, which the service decides
 * under the conversation's lock. Neither is 403 here.
 */
export async function postChatTransfer(
  request: FastifyRequest<{ Params: Params; Body: TransferInput }>,
  reply: FastifyReply,
) {
  const grants = request.adminUser!.grants;
  const assign = mayAssign(request);
  if (!assign && !permissionGranted(grants, "helpdesk_conversations.process")) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  const scope = await scopeOf(request);
  const done = await transferChat(scope, { assign }, request.params.id, request.body, request.log);
  return reply.code(200).send({
    transfer: {
      conversationId: done.move.conversationId,
      to: request.body.toAgentId !== undefined ? "agent" : "department",
      assigneeId: done.move.to.assigneeId,
      departmentId: done.move.to.departmentId,
      sessionState: done.sessionTo,
      changed: done.move.changed,
    },
  });
}

export async function postChatConversion(
  request: FastifyRequest<{ Params: Params; Body: ConvertInput }>,
  reply: FastifyReply,
) {
  const scope = await scopeOf(request);
  await convertChatToTicket(
    scope,
    { assign: mayAssign(request) },
    request.params.id,
    request.body,
    request.log,
  );
  return reply.code(201).send(await getConversation(scope, request.params.id, request.log));
}
