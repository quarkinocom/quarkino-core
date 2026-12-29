import type { FastifyReply, FastifyRequest } from "fastify";
import type {
  PresenceState,
  TypingTarget,
} from "../../models/helpdesk/admin-conversations.schemas.js";
import { permissionGranted } from "../../services/authz/catalog.js";
import { resolveScopedCapabilities } from "../../services/authz/capability-resolver.js";
import {
  attachmentLink,
  countConversations,
  getConversation,
  listConversations,
  listMessages,
  recordPresence,
  recordReceipt,
  recordTyping,
  type ConversationListQuery,
  type MessageListQuery,
} from "../../services/helpdesk/core/conversation.service.js";
import {
  operatorScopeFor,
  type OperatorScope,
} from "../../services/helpdesk/core/operator-scope.js";
import {
  assignConversation,
  claimConversation,
  editNote,
  follow,
  markSpam,
  patchConversation,
  patchConversationTicket,
  postMessage,
  redactMessage,
  releaseConversation,
  runBulk,
  uploadAttachment,
  type AssignRequest,
  type BulkAction,
  type BulkParams,
  type DeskVerbs,
  type PostMessageInput,
} from "../../services/helpdesk/core/desk-write.service.js";
import {
  openTicketOnBehalf,
  type OnBehalfInput,
  type TicketPatch,
} from "../../services/helpdesk/ticket/desk-ticket.service.js";
import { BadRequestError, ForbiddenError, MediaTooLargeError } from "../../utils/app-error.js";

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

/** `GET …/attachments/{attachmentId}/link`: a signed link to one file of a visible conversation. */
export async function getConversationAttachmentLink(
  request: FastifyRequest<{ Params: { id: string; attachmentId: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await attachmentLink(
        await scopeOf(request),
        request.params.id,
        request.params.attachmentId,
        request.log,
      ),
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

/** `POST …/typing` (#183 D7): a reader's typing, said live and kept nowhere. */
export async function postConversationTyping(
  request: FastifyRequest<{ Params: Params; Body: { active: boolean; target: TypingTarget } }>,
  reply: FastifyReply,
) {
  assertReader(request);
  await recordTyping(await scopeOf(request), request.params.id, request.body);
  return reply.code(204).send();
}

// ---------------------------------------------------------------------------
// The operator's writes (#182 C5b)
// ---------------------------------------------------------------------------

type MidParams = { id: string; mid: string };

/** What the caller may do, from the request's grants (the acting organisation's). */
function verbsOf(request: FastifyRequest): DeskVerbs {
  const grants = request.adminUser!.grants;
  return {
    work: permissionGranted(grants, "helpdesk_conversations.process"),
    edit: permissionGranted(grants, "helpdesk_conversations.edit"),
    assign: permissionGranted(grants, "helpdesk_assignments.edit"),
    moderate: permissionGranted(grants, "helpdesk_moderation.edit"),
  };
}

/** `If-Match` as one string, quotes and a weak prefix dropped; the route's schema requires it. */
function ifMatchOf(request: FastifyRequest): string {
  const raw: unknown = request.headers["if-match"];
  const value = Array.isArray(raw) ? (raw as unknown[])[0] : raw;
  return typeof value === "string" ? value.trim().replace(/^W\//, "").replace(/"/g, "") : "";
}

export async function postConversationMessage(
  request: FastifyRequest<{ Params: Params; Body: PostMessageInput }>,
  reply: FastifyReply,
) {
  const result = await postMessage(
    await scopeOf(request),
    request.params.id,
    request.body,
    request.log,
  );
  return reply
    .code(result.created ? 201 : 200)
    .send({ message: result.message, ticket: result.ticket });
}

/** `POST …/attachments` (#329): one file, for the caller's next reply or note here. */
export async function postConversationAttachment(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  const scope = await scopeOf(request);
  const readFile = async () => {
    const file = await request.file();
    if (!file) throw new BadRequestError({ messageKey: "media.file_required" });
    const body = await file.toBuffer();
    if (file.file.truncated) throw new MediaTooLargeError({ messageKey: "media.file_too_large" });
    return { body, contentType: file.mimetype, originalName: file.filename };
  };
  const attachment = await uploadAttachment(scope, request.params.id, readFile, request.log);
  return reply.code(201).send(attachment);
}

export async function patchConversationMessage(
  request: FastifyRequest<{ Params: MidParams; Body: { body: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await editNote(
        await scopeOf(request),
        request.params.id,
        request.params.mid,
        request.body.body,
        request.log,
      ),
    );
}

export async function postConversationMessageRedaction(
  request: FastifyRequest<{ Params: MidParams; Body: { reason: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await redactMessage(
        await scopeOf(request),
        request.params.id,
        request.params.mid,
        request.body.reason,
        request.log,
      ),
    );
}

export async function postConversationClaim(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await claimConversation(await scopeOf(request), request.params.id, request.log));
}

export async function postConversationRelease(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await releaseConversation(
        await scopeOf(request),
        verbsOf(request),
        request.params.id,
        request.log,
      ),
    );
}

/**
 * The assignment asks "either" (§9.1): `helpdesk:assign`, or `helpdesk:work`
 * handing over the chat one serves. The route declares neither (`target` in
 * `route-authorization.ts`); the handler refuses a caller with neither before
 * it resolves anything, and the service decides the "own chat" half.
 */
export async function postConversationAssignment(
  request: FastifyRequest<{ Params: Params; Body: AssignRequest }>,
  reply: FastifyReply,
) {
  const verbs = verbsOf(request);
  if (!verbs.assign && !verbs.work) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  return reply
    .code(200)
    .send(
      await assignConversation(
        await scopeOf(request),
        verbs,
        request.params.id,
        request.body,
        request.log,
      ),
    );
}

export async function patchConversationById(
  request: FastifyRequest<{ Params: Params; Body: { tags: string[] } }>,
  reply: FastifyReply,
) {
  const expect = Number.parseInt(ifMatchOf(request), 10);
  return reply
    .code(200)
    .send(
      await patchConversation(
        await scopeOf(request),
        request.params.id,
        request.body,
        expect,
        request.log,
      ),
    );
}

export async function postConversationParticipant(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await follow(await scopeOf(request), request.params.id, true, request.log));
}

export async function deleteConversationParticipant(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await follow(await scopeOf(request), request.params.id, false, request.log));
}

export async function postConversationSpam(
  request: FastifyRequest<{ Params: Params; Body: { isSpam?: boolean } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await markSpam(
        await scopeOf(request),
        request.params.id,
        request.body?.isSpam ?? true,
        request.log,
      ),
    );
}

/**
 * The bulk asks its action's verb (`runBulk`), so the route declares none
 * (`target`); a caller who holds no helpdesk write verb at all is refused here
 * before anything is read.
 */
export async function postConversationsBulk(
  request: FastifyRequest<{
    Body: { action: BulkAction; ids: string[]; params?: BulkParams };
  }>,
  reply: FastifyReply,
) {
  const verbs = verbsOf(request);
  if (!verbs.work && !verbs.edit && !verbs.assign && !verbs.moderate) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  return reply.code(200).send(
    await runBulk(
      await scopeOf(request),
      verbs,
      {
        action: request.body.action,
        ids: request.body.ids,
        params: request.body.params ?? {},
      },
      request.log,
    ),
  );
}

export async function postTicket(
  request: FastifyRequest<{ Body: OnBehalfInput }>,
  reply: FastifyReply,
) {
  const result = await openTicketOnBehalf(await scopeOf(request), request.body, request.log);
  return reply
    .code(result.created ? 201 : 200)
    .send({ conversationId: result.conversationId, ticket: result.ticket });
}

export async function patchTicketByConversation(
  request: FastifyRequest<{ Params: { conversationId: string }; Body: TicketPatch }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await patchConversationTicket(
        await scopeOf(request),
        request.params.conversationId,
        request.body,
        ifMatchOf(request),
        request.log,
      ),
    );
}
