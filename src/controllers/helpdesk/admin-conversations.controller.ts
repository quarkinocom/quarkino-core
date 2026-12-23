import type { FastifyReply, FastifyRequest } from "fastify";
import type { PresenceState } from "../../models/helpdesk/admin-conversations.schemas.js";
import { permissionGranted } from "../../services/authz/catalog.js";
import { resolveScopedCapabilities } from "../../services/authz/capability-resolver.js";
import {
  countConversations,
  getConversation,
  listConversations,
  listMessages,
  recordPresence,
  recordReceipt,
  type ConversationListQuery,
  type MessageListQuery,
} from "../../services/helpdesk/core/conversation.service.js";
import {
  operatorScopeFor,
  type OperatorScope,
} from "../../services/helpdesk/core/operator-scope.js";
import { ForbiddenError } from "../../utils/app-error.js";

/**
 * `/admin/helpdesk/conversations` (#182 C5a): the operator's reads.
 *
 * The scope is built per request from the account's OWN grants (not the
 * request's already-narrowed permission set) and the acting organisation
 * `authenticateAdmin` chose from `X-Organization`, as the socket audiences
 * build it (`operatorScopeFor`): REST and the socket cannot disagree.
 */

type Params = { id: string };

/** The permission a reader of a conversation holds: `helpdesk:work` and `helpdesk:oversee` both grant it. */
export const CONVERSATION_READ_PERMISSION = "helpdesk_conversations.view";

async function scopeOf(request: FastifyRequest): Promise<OperatorScope> {
  const admin = request.adminUser!;
  return operatorScopeFor(admin.id, admin.organization, await resolveScopedCapabilities(admin.id));
}

/**
 * The two POSTs record the caller's own reading, so they ask the READ
 * permission, in the handler: a route-level read guard on a POST is refused by
 * `route-permission-shape`, and no write verb is one both `work` and
 * `oversee` hold (§9.1 says "visible"). Their `x-authorization` is `target`.
 */
function assertReader(request: FastifyRequest) {
  if (!permissionGranted(request.adminUser!.grants, CONVERSATION_READ_PERMISSION)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
}

export async function getConversations(
  request: FastifyRequest<{ Querystring: ConversationListQuery }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await listConversations(await scopeOf(request), request.query, request.log));
}

export async function getConversationCounts(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send(await countConversations(await scopeOf(request), request.log));
}

export async function getConversationById(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await getConversation(await scopeOf(request), request.params.id, request.log));
}

export async function getConversationMessages(
  request: FastifyRequest<{ Params: Params; Querystring: MessageListQuery }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await listMessages(await scopeOf(request), request.params.id, request.query, request.log),
    );
}

export async function postConversationReceipt(
  request: FastifyRequest<{ Params: Params; Body: { readSeq: number } }>,
  reply: FastifyReply,
) {
  assertReader(request);
  await recordReceipt(await scopeOf(request), request.params.id, request.body.readSeq);
  return reply.code(204).send();
}

export async function postConversationPresence(
  request: FastifyRequest<{ Params: Params; Body: { state: PresenceState } }>,
  reply: FastifyReply,
) {
  assertReader(request);
  await recordPresence(await scopeOf(request), request.params.id, request.body.state);
  return reply.code(204).send();
}
