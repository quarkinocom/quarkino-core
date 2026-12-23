import type { FastifyInstance } from "fastify";
import {
  getConversationById,
  getConversationCounts,
  getConversationMessages,
  getConversations,
  postConversationPresence,
  postConversationReceipt,
} from "../../controllers/helpdesk/admin-conversations.controller.js";
import {
  conversationCountsResponseSchema,
  conversationDetailResponseSchema,
  conversationIdParamsSchema,
  conversationListQuerySchema,
  conversationListResponseSchema,
  messageListQuerySchema,
  messageListResponseSchema,
  presenceBodySchema,
  receiptBodySchema,
  type PresenceState,
} from "../../models/helpdesk/admin-conversations.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  ConversationListQuery,
  MessageListQuery,
} from "../../services/helpdesk/core/conversation.service.js";

const tag = "admin-helpdesk";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

const SCOPE_NOTE =
  " Acts in the organisation `X-Organization` names, over what the caller may see there: with " +
  "`helpdesk:oversee` the whole organisation (every organisation with `@all_orgs`), else what " +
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
}
