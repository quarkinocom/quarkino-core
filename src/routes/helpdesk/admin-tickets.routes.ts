import type { FastifyInstance } from "fastify";
import {
  patchTicketByConversation,
  postTicket,
} from "../../controllers/helpdesk/admin-conversations.controller.js";
import {
  createTicketBodySchema,
  createTicketResponseSchema,
  patchTicketBodySchema,
  ticketIfMatchHeadersSchema,
  ticketParamsSchema,
  ticketResponseSchema,
} from "../../models/helpdesk/admin-conversations.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { IF_MATCH_REQUIRED } from "../../models/openapi-extensions.js";
import type {
  OnBehalfInput,
  TicketPatch,
} from "../../services/helpdesk/ticket/desk-ticket.service.js";

const tag = "admin-helpdesk";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

/**
 * The operator's ticket writes (#182 C5b, D-011 §9.1), under
 * `/admin/helpdesk/tickets`: opening one on a requester's behalf, and changing
 * one. A ticket is keyed by its conversation, and reached through the same
 * scope as the conversation routes: one outside it is 404
 * `helpdesk.conversation_not_found`. Mounted only where the opt-in `helpdesk`
 * module runs.
 */
export default function adminHelpdeskTicketRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.post<{ Body: OnBehalfInput }>(
    "/tickets",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.create",
        "POST /admin/helpdesk/tickets",
      ),
      schema: {
        tags: [tag],
        summary: "Open a ticket on a requester's behalf",
        operationId: "createHelpdeskTicket",
        description:
          "In the acting organisation: a conversation on the `agent` channel, its ticket " +
          "(numbered next, OPEN) and its first message, in one write. The requester is an account " +
          "(`userId`) or a guest address, never matched to an account. An organisation's operator " +
          "names only a person the organisation already knows: an active membership the person " +
          "accepted, or a conversation here in which they wrote. Any other account, and one that " +
          "does not exist, is the same 422 `helpdesk.requester_not_found`; an operator of the " +
          "instance may name any account. The ticket's `requesterName` is only what the operator " +
          "typed, never the account's. A team must be the organisation's and active (422 " +
          "`helpdesk.department_inactive`). 201; a retry with the same `clientMessageId` answers " +
          "the ticket the first opened with 200, and the same key from another operator is 409 " +
          "`helpdesk.message_id_taken`. A guest is not sent a link to it yet (#182 C6).",
        "x-stability": STABILITY,
        security: sec,
        body: createTicketBodySchema,
        response: {
          200: createTicketResponseSchema,
          201: createTicketResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postTicket,
  );

  fastify.patch<{ Params: { conversationId: string }; Body: TicketPatch }>(
    "/tickets/:conversationId",
    {
      onRequest: fastify.requirePermission(
        "helpdesk_conversations.edit",
        "PATCH /admin/helpdesk/tickets/:conversationId",
      ),
      schema: {
        tags: [tag],
        summary: "Change a ticket's status, priority or subject",
        operationId: "updateHelpdeskTicket",
        description:
          "`status` moves through the ticket's machine: OPEN, PENDING, ON_HOLD or SOLVED; a move " +
          "it refuses (anything from CLOSED) is 409 `helpdesk.invalid_transition` (`params`: " +
          "`from`, `to`). SOLVED closes the conversation, and a move back to an open status " +
          "reopens it; each move is written on the thread as an internal event. `If-Match` is " +
          "the ticket's `updatedAt` last read: a ticket changed since is 409 `helpdesk.conflict`. " +
          "A conversation with no ticket is 404 `helpdesk.ticket_not_found`; another " +
          "organisation's (`helpdesk:oversee@all_orgs`) is 403 " +
          "`helpdesk.cross_organization_write`. Audited, before and after.",
        "x-stability": STABILITY,
        "x-if-match": IF_MATCH_REQUIRED,
        security: sec,
        headers: ticketIfMatchHeadersSchema,
        params: ticketParamsSchema,
        body: patchTicketBodySchema,
        response: {
          200: ticketResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchTicketByConversation,
  );
}
