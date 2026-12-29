import type { FastifyInstance } from "fastify";
import {
  deleteConversationParticipant,
  getConversationAttachmentLink,
  getConversationById,
  getConversationCounts,
  getConversationMessages,
  getConversations,
  patchConversationById,
  patchConversationMessage,
  postConversationAttachment,
  postConversationAssignment,
  postConversationClaim,
  postConversationMessage,
  postConversationMessageRedaction,
  postConversationParticipant,
  postConversationPresence,
  postConversationReceipt,
  postConversationRelease,
  postConversationSpam,
  postConversationTyping,
  postConversationsBulk,
} from "../../controllers/helpdesk/admin-conversations.controller.js";
import {
  assignBodySchema,
  attachmentIdParamsSchema,
  bulkBodySchema,
  bulkResponseSchema,
  conversationIfMatchHeadersSchema,
  editNoteBodySchema,
  messageIdParamsSchema,
  messageResponseSchema,
  participantsResponseSchema,
  patchConversationBodySchema,
  postMessageBodySchema,
  postMessageResponseSchema,
  redactBodySchema,
  spamBodySchema,
  conversationCountsResponseSchema,
  conversationDetailResponseSchema,
  conversationIdParamsSchema,
  conversationListQuerySchema,
  conversationListResponseSchema,
  conversationMovedResponseSchema,
  messageListQuerySchema,
  messageListResponseSchema,
  presenceBodySchema,
  receiptBodySchema,
  typingBodySchema,
  type PresenceState,
  type TypingTarget,
} from "../../models/helpdesk/admin-conversations.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { privateLinkResponseSchema } from "../../models/media/media.schemas.js";
import { IF_MATCH_REQUIRED, multipartBody } from "../../models/openapi-extensions.js";
import { requesterAttachmentSchema } from "../../models/helpdesk/requester.schemas.js";
import type {
  ConversationListQuery,
  MessageListQuery,
} from "../../services/helpdesk/core/conversation.service.js";
import type {
  AssignRequest,
  BulkAction,
  BulkParams,
  PostMessageInput,
} from "../../services/helpdesk/core/desk-write.service.js";

const tag = "admin-helpdesk";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

const SCOPE_NOTE =
  " Acts in the organisation `X-Organization` names, over what the caller may see there: with " +
  "`helpdesk:oversee` the whole organisation (every organisation with `@all_orgs`, held by an " +
  "operator of the instance acting at the root; through an organisation's role it is that " +
  "organisation's `oversee`), else what " +
  "is assigned to them and, with `helpdesk:work`, their teams' conversations and the unrouted " +
  "ones (`helpdesk_unrouted_visible_to`).";
const NOT_FOUND_NOTE =
  " A conversation outside that is the same 404 `helpdesk.conversation_not_found` as one that " +
  "does not exist.";

/**
 * The operator's reads of the helpdesk (#182 C5a, D-011 §9.1), under
 * `/admin/helpdesk/conversations`. Mounted only where the opt-in `helpdesk`
 * module runs; elsewhere the paths do not exist.
 *
 * The lists and the reads are guarded by `helpdesk_conversations.list` and
 * `.view`, which `helpdesk:work` and `helpdesk:oversee` both grant. The
 * receipt and the presence ask the same read permission in the handler (see
 * the controller). Writes are C5b's.
 */
export default function adminHelpdeskConversationRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Querystring: ConversationListQuery }>(
    "/conversations",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.list",
        "GET /admin/helpdesk/conversations",
      ),
      schema: {
        tags: [tag],
        summary: "List the conversations the caller may see (paginated)",
        operationId: "listHelpdeskConversations",
        description:
          "A desk's queues: `view` picks one, the filters narrow it and never widen it (another " +
          "team's `departmentId` is an empty page). Each row carries its ticket, its chat session " +
          "that has not ended, and the caller's own `unread`. By `-lastMessageAt` by default, a " +
          "conversation with no public message yet last." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        querystring: conversationListQuerySchema,
        response: {
          200: conversationListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getConversations,
  );

  fastify.get(
    "/conversations/counts",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.list",
        "GET /admin/helpdesk/conversations/counts",
      ),
      schema: {
        tags: [tag],
        summary: "Count the caller's open conversations by queue",
        operationId: "countHelpdeskConversations",
        description:
          "The desk's badges: each count is the open total of the list's view of the same name, " +
          "with the open ones by department and the chats waiting for an agent." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        querystring: { type: "object", additionalProperties: false, properties: {} },
        response: {
          200: conversationCountsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getConversationCounts,
  );

  fastify.get<{ Params: { id: string } }>(
    "/conversations/:id",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.view",
        "GET /admin/helpdesk/conversations/:id",
      ),
      schema: {
        tags: [tag],
        summary: "Read a conversation, its ticket, its chat and its requester",
        operationId: "getHelpdeskConversation",
        description:
          "The conversation; its ticket, or null; its chat session that has not ended, or null; " +
          "and the requester panel, with how many of their other conversations the caller may " +
          "see." +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        response: {
          200: conversationDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getConversationById,
  );

  fastify.get<{ Params: { id: string }; Querystring: MessageListQuery }>(
    "/conversations/:id/messages",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.view",
        "GET /admin/helpdesk/conversations/:id/messages",
      ),
      schema: {
        tags: [tag],
        summary: "Read a conversation's messages, notes included",
        operationId: "listHelpdeskConversationMessages",
        description:
          "By `seq`, oldest first. `afterSeq` reads forward from a point (catching up after a " +
          "reconnect); `beforeSeq` alone reads back from one; neither reads the newest. " +
          "`hasMore` says whether more lie beyond the page in that direction, and `lastSeq` is " +
          "the conversation's last." +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        querystring: messageListQuerySchema,
        response: {
          200: messageListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getConversationMessages,
  );

  fastify.get<{ Params: { id: string; attachmentId: string } }>(
    "/conversations/:id/attachments/:attachmentId/link",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.view",
        "GET /admin/helpdesk/conversations/:id/attachments/:attachmentId/link",
      ),
      schema: {
        tags: [tag],
        summary: "Get a short-lived link to a file of a conversation",
        operationId: "getHelpdeskConversationAttachmentLink",
        description:
          "A signed link, valid for a few minutes, to one file on a message of the conversation, " +
          "a note's included: the `url` opens without a session until `expiresAt`, and only while " +
          "the caller may still see the conversation (a team left, an assignment taken away or a " +
          "membership suspended since closes it). A file that is not on this conversation, one " +
          "not yet scanned, one found infected and one that does not exist are the same 404 " +
          "`media.media_not_found`. Another organisation's conversation, read by an overseer of " +
          "every organisation, is audited as its thread's read is." +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: attachmentIdParamsSchema,
        response: {
          200: privateLinkResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getConversationAttachmentLink,
  );

  fastify.post<{ Params: { id: string }; Body: { readSeq: number } }>(
    "/conversations/:id/receipts",
    {
      schema: {
        tags: [tag],
        summary: "Say how far the caller has read a conversation",
        operationId: "postHelpdeskConversationReceipt",
        description:
          "Raises the caller's own `readSeq` (and delivered) to the `seq` given, never lowers it, " +
          "and never past the conversation's `lastSeq`. The list's and the conversation's " +
          "`unread` read it. Asks `helpdesk_conversations.view`." +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        body: receiptBodySchema,
        response: {
          204: { type: "null", description: "Recorded." },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postConversationReceipt,
  );

  fastify.post<{ Params: { id: string }; Body: { state: PresenceState } }>(
    "/conversations/:id/presence",
    {
      schema: {
        tags: [tag],
        summary: "Say the caller is viewing or typing in a conversation, or has left it",
        operationId: "postHelpdeskConversationPresence",
        description:
          "Held in Redis for 30 s and never stored: `viewing` and `typing` lapse unless posted " +
          "again, `left` ends at once. One `viewing` or `typing` per 2 s per caller and " +
          "conversation (429 `helpdesk.rate_limited`, with `Retry-After`); `left` is never " +
          "refused. Asks `helpdesk_conversations.view`." +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        body: presenceBodySchema,
        response: {
          204: { type: "null", description: "Recorded." },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          429: errorRef,
        },
      },
    },
    postConversationPresence,
  );

  // #183 D7 (D-011 K4): typing, said live on `helpdesk.deskLive` (and, for the
  // reply, `helpdesk.threadLive`), kept nowhere.
  fastify.post<{ Params: { id: string }; Body: { active: boolean; target: TypingTarget } }>(
    "/conversations/:id/typing",
    {
      schema: {
        tags: [tag],
        summary: "Say the caller is typing in a conversation, or has stopped",
        operationId: "postHelpdeskConversationTyping",
        description:
          "Said live and kept nowhere: not in the database, not in a topic's log, so a " +
          "reconnect replays none of it. Told to the operators who can see the conversation " +
          "(`helpdesk.deskLive` `typing`, with the caller's id and `target`); for `target: " +
          '"reply"` the requester is told too, by the caller\'s display name only ' +
          '(`helpdesk.threadLive`), and for `"note"` never. Post `active: true` again at most ' +
          "every 2 s while typing (one per 2 s per caller and conversation, 429 " +
          "`helpdesk.typing_too_frequent` with `Retry-After`), and `active: false` on stopping, " +
          "which is never refused. With the realtime layer off it is still 204, and nothing is " +
          "said. Asks `helpdesk_conversations.view`." +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        body: typingBodySchema,
        response: {
          204: { type: "null", description: "Said, or nobody is listening." },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          429: errorRef,
        },
      },
    },
    postConversationTyping,
  );

  // -------------------------------------------------------------------------
  // The writes (#182 C5b)
  // -------------------------------------------------------------------------

  const CROSS_ORG_NOTE =
    " Another organisation's conversation (`helpdesk:oversee@all_orgs`, at the root): ";
  const WORK_ONLY_HERE =
    CROSS_ORG_NOTE + "403 `helpdesk.cross_organization_write`, its own operators' to do.";

  fastify.post<{ Params: { id: string }; Body: PostMessageInput }>(
    "/conversations/:id/messages",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.create",
        "POST /admin/helpdesk/conversations/:id/messages",
      ),
      schema: {
        tags: [tag],
        summary: "Reply to the requester, or write an internal note",
        operationId: "postHelpdeskConversationMessage",
        description:
          "Appended in order (C3): 201 with the message, or 200 with the one a retry of the same " +
          "`clientMessageId` stored. A public reply moves the ticket as an operator's reply does " +
          "(NEW becomes OPEN, `setStatus` if given, the first response recorded once); a note " +
          "is an operator acting, or `setStatus`. A note is never shown to the requester. A " +
          "closed conversation is 409 `helpdesk.closed_read_only` unless `setStatus` reopens it. " +
          "`attachmentIds` sends files the caller uploaded here first; a note's stay the desk's." +
          CROSS_ORG_NOTE +
          "allowed, and audited as an intervention." +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        body: postMessageBodySchema,
        response: {
          200: postMessageResponseSchema,
          201: postMessageResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postConversationMessage,
  );

  // #329: before the reply or the note that carries it.
  fastify.post<{ Params: { id: string } }>(
    "/conversations/:id/attachments",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.create",
        "POST /admin/helpdesk/conversations/:id/attachments",
      ),
      schema: {
        tags: [tag],
        summary: "Upload a file to send on a reply or a note",
        operationId: "uploadHelpdeskConversationAttachment",
        description:
          "Accepts one file under the `helpdesk_attachment` policy (private; images and PDF, " +
          "10 MB), bound to this conversation and to the caller. Send it by naming its id in " +
          "`attachmentIds` of the caller's own reply or note. Nobody opens it before that, and " +
          "one never sent is removed with the conversation." +
          CROSS_ORG_NOTE +
          "allowed, and audited as an intervention." +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: { name: "file", description: "The file: an image or a PDF." },
        }),
        security: sec,
        params: conversationIdParamsSchema,
        response: {
          201: requesterAttachmentSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          413: errorRef,
          415: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
      // More than a requester's 20: an operator answers several people at once.
      config: { rateLimit: { max: 60, timeWindow: "10 minutes" } },
    },
    postConversationAttachment,
  );

  fastify.patch<{ Params: { id: string; mid: string }; Body: { body: string } }>(
    "/conversations/:id/messages/:mid",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.edit",
        "PATCH /admin/helpdesk/conversations/:id/messages/:mid",
      ),
      schema: {
        tags: [tag],
        summary: "Change one's own note, within ten minutes",
        operationId: "editHelpdeskConversationNote",
        description:
          "Only the note's author, only a note, and only for ten minutes after it was written: " +
          "`body` replaced, `editedAt` set, `rev` raised. A public message is never edited. " +
          "Somebody else's note is 403 `helpdesk.not_message_author`; a public message, an event, " +
          "a redacted note or one past its ten minutes is 409 `helpdesk.note_not_editable`. A " +
          "message of another conversation is 404 `helpdesk.message_not_found`." +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: messageIdParamsSchema,
        body: editNoteBodySchema,
        response: {
          200: messageResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchConversationMessage,
  );

  fastify.post<{ Params: { id: string; mid: string }; Body: { reason: string } }>(
    "/conversations/:id/messages/:mid/redact",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_moderation.edit",
        "POST /admin/helpdesk/conversations/:id/messages/:mid/redact",
      ),
      schema: {
        tags: [tag],
        summary: "Take a message's text and files away for good",
        operationId: "redactHelpdeskConversationMessage",
        description:
          "`helpdesk:moderate`. The body goes, and the message's files with it (`attachments` " +
          "is `[]`; no reader lists or opens them again, a link already minted included); the " +
          "row, its `seq` and `publicSeq` stay, with " +
          "`redactedAt` and who did it; `rev` rises; the `reason` is audited. Irreversible: a " +
          "redacted message, or an event (no text), is 409 `helpdesk.message_not_redactable`. " +
          "The last public message redacted takes the list's preview with it." +
          CROSS_ORG_NOTE +
          "allowed." +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: messageIdParamsSchema,
        body: redactBodySchema,
        response: {
          200: messageResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postConversationMessageRedaction,
  );

  fastify.post<{ Params: { id: string } }>(
    "/conversations/:id/claim",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.process",
        "POST /admin/helpdesk/conversations/:id/claim",
      ),
      schema: {
        tags: [tag],
        summary: "Take an unassigned conversation",
        operationId: "claimHelpdeskConversation",
        description:
          "The caller becomes its owner, in its team. Of two claims at once, one wins and the " +
          "other is 409 `helpdesk.already_claimed`, as is a claim of one somebody owns. A claim by " +
          "its owner changes nothing. Written on the thread as an internal event, and audited. A " +
          "closed conversation is 409 `helpdesk.closed_read_only`. A waiting live chat is picked " +
          "up: its session is served by the caller; when they already serve their chat limit " +
          "(their profile's, else the team's, else 3) it is 409 `helpdesk.over_capacity`, with " +
          "`details: { load, capacity }`. Answers the conversation as `GET` does." +
          WORK_ONLY_HERE +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        response: {
          200: conversationDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postConversationClaim,
  );

  fastify.post<{ Params: { id: string } }>(
    "/conversations/:id/release",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.process",
        "POST /admin/helpdesk/conversations/:id/release",
      ),
      schema: {
        tags: [tag],
        summary: "Give a conversation back to its team's queue",
        operationId: "releaseHelpdeskConversation",
        description:
          "One's own. Somebody else's only with `helpdesk:assign`; without it, 409 " +
          "`helpdesk.not_assigned_to_you`, as is an unowned one. Written on the thread and " +
          "audited. Answers the conversation as `GET` does; " +
          "when the move took it out of the caller's sight, `conversation` is null and `moved` says " +
          "where it went." +
          WORK_ONLY_HERE +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        response: {
          200: conversationMovedResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postConversationRelease,
  );

  fastify.post<{ Params: { id: string }; Body: AssignRequest }>(
    "/conversations/:id/assign",
    {
      schema: {
        tags: [tag],
        summary: "Assign a conversation to somebody, or move it to another team",
        operationId: "assignHelpdeskConversation",
        description:
          "`helpdesk:assign`, or `helpdesk:work` handing over a chat the caller is serving " +
          "(theirs, with a live session); anything else is 403 `helpdesk.transfer_not_allowed`. " +
          "That hand-over meets the transfer's test: the operator named, or somebody on the other " +
          "team, must be able to take a chat now, else 422 `helpdesk.transfer_target_unavailable`; " +
          "`helpdesk:assign` goes past an operator's chat limit. " +
          "A team must be the organisation's and active (422 `helpdesk.department_inactive`); a " +
          "person must hold `helpdesk:work` there and be on the team it ends up with (422 " +
          "`helpdesk.assignee_not_eligible`); a move to another team needs a `note` (422 " +
          "`helpdesk.transfer_note_required`). Written on the thread with the note, and audited " +
          "without it. Answers the conversation as `GET` does; " +
          "when the move took it out of the caller's sight, `conversation` is null and `moved` says " +
          "where it went." +
          WORK_ONLY_HERE +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        body: assignBodySchema,
        response: {
          200: conversationMovedResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postConversationAssignment,
  );

  fastify.patch<{ Params: { id: string }; Body: { tags: string[] } }>(
    "/conversations/:id",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.edit",
        "PATCH /admin/helpdesk/conversations/:id",
      ),
      schema: {
        tags: [tag],
        summary: "Replace a conversation's tags",
        operationId: "updateHelpdeskConversation",
        description:
          "The whole list, trimmed, lower-cased, without repeats. `If-Match` is the `version` " +
          "last read: a conversation changed since is 409 `helpdesk.conflict` (a new message " +
          "does not change it). Audited, before and after. Answers the conversation as `GET` does." +
          WORK_ONLY_HERE +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        "x-if-match": IF_MATCH_REQUIRED,
        security: sec,
        headers: conversationIfMatchHeadersSchema,
        params: conversationIdParamsSchema,
        body: patchConversationBodySchema,
        response: {
          200: conversationDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchConversationById,
  );

  fastify.post<{ Params: { id: string } }>(
    "/conversations/:id/participants",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.edit",
        "POST /admin/helpdesk/conversations/:id/participants",
      ),
      schema: {
        tags: [tag],
        summary: "Follow a conversation",
        operationId: "followHelpdeskConversation",
        description:
          "The caller follows it; a second time changes nothing. Following never widens what " +
          "the caller sees. Answers the participants." +
          WORK_ONLY_HERE +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        response: {
          200: participantsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postConversationParticipant,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/conversations/:id/participants",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.edit",
        "DELETE /admin/helpdesk/conversations/:id/participants",
      ),
      schema: {
        tags: [tag],
        summary: "Stop following a conversation",
        operationId: "unfollowHelpdeskConversation",
        description:
          "The caller's own row goes, whatever its role; with none, nothing changes. Answers the " +
          "participants." +
          WORK_ONLY_HERE +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        response: {
          200: participantsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteConversationParticipant,
  );

  fastify.post<{ Params: { id: string }; Body: { isSpam?: boolean } }>(
    "/conversations/:id/spam",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_moderation.edit",
        "POST /admin/helpdesk/conversations/:id/spam",
      ),
      schema: {
        tags: [tag],
        summary: "Mark a conversation spam, or take the mark off",
        operationId: "markHelpdeskConversationSpam",
        description:
          "`helpdesk:moderate`. `isSpam` (true by default) is set and audited; setting what it " +
          "already is writes nothing. Answers the conversation as `GET` does." +
          CROSS_ORG_NOTE +
          "allowed." +
          SCOPE_NOTE +
          NOT_FOUND_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: conversationIdParamsSchema,
        body: spamBodySchema,
        response: {
          200: conversationDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postConversationSpam,
  );

  fastify.post<{ Body: { action: BulkAction; ids: string[]; params?: BulkParams } }>(
    "/conversations/bulk",
    {
      schema: {
        tags: [tag],
        summary: "Do one thing to many conversations, one result per id",
        operationId: "bulkHelpdeskConversations",
        description:
          "The action's verb is asked once (403 for the whole request); each id is then the " +
          "single-record write on its own, so one failing never stops the rest, and each success " +
          "is audited by its own write. An id the caller may not see fails as " +
          "`helpdesk.conversation_not_found`, exactly as a missing one. A bulk takes no " +
          "`If-Match`: it acts on each conversation as it finds it. An id whose move took it out of " +
          "the caller's sight is `ok: true`: it was moved. Missing `params` for the " +
          "action are 422 `helpdesk.bulk_params_invalid`." +
          SCOPE_NOTE,
        "x-stability": STABILITY,
        security: sec,
        body: bulkBodySchema,
        response: {
          200: bulkResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          422: errorRef,
        },
      },
    },
    postConversationsBulk,
  );
}
