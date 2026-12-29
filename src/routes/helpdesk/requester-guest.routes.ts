import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import { privateLinkResponseSchema } from "../../models/media/media.schemas.js";
import {
  guestConversationSchema,
  guestHeadersSchema,
  guestOpenAcceptedSchema,
  guestOpenBodySchema,
  guestReplyBodySchema,
  receiptBodySchema,
  receiptResponseSchema,
  requesterAttachmentParamsSchema,
  requesterMessageSchema,
  requesterThreadQuerySchema,
  requesterThreadSchema,
} from "../../models/helpdesk/requester.schemas.js";
import {
  getCurrentGuestMessages,
  getCurrentGuestTicket,
  getGuestAttachmentLink,
  postCurrentGuestMessage,
  postCurrentGuestReceipt,
  postGuestTicket,
} from "../../controllers/helpdesk/requester-guest.controller.js";

/**
 * A guest's ticket (#182 C6, `ticketing-technical.md` §5.2): somebody with an
 * address and no account. `POST /helpdesk/tickets` opens one and emails the
 * guest a link; every route under `/helpdesk/guest` reads the token from the
 * `X-Helpdesk-Guest` header and reaches the one ticket it names. Feature
 * `helpdesk_tickets`.
 */
export default function requesterGuestRoutes(fastify: FastifyInstance) {
  const tags = ["helpdesk"];
  const stability = { "x-stability": "experimental" } as const;

  fastify.post(
    "/tickets",
    {
      schema: {
        tags,
        summary: "Open a helpdesk ticket as a guest",
        operationId: "openGuestHelpdeskTicket",
        description:
          "Opens a ticket for somebody without an account, in the organisation the request's storefront key names (else the instance's), and emails the address a link to it. Always 202 with the same body: the answer never says whether the address has an account. A retry with the same `clientMessageId` opens and sends nothing. With `source: {type: \"ticket\", id}` and the `X-Helpdesk-Guest` token of a closed ticket, the new one follows it: a dead token is 401, another ticket's id 404, one still open 409 `helpdesk.follow_up_not_closed`.",
        ...stability,
        headers: guestHeadersSchema,
        body: guestOpenBodySchema,
        response: {
          202: guestOpenAcceptedSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          429: errorRef,
        },
      },
      config: { rateLimit: { max: 5, timeWindow: "10 minutes" } },
    },
    postGuestTicket,
  );

  fastify.get(
    "/guest/tickets/current",
    {
      schema: {
        tags,
        summary: "Get the ticket my guest link opens",
        operationId: "getGuestHelpdeskTicket",
        description:
          "The one conversation the `X-Helpdesk-Guest` token names: a ticket, or a live chat answered while the guest was away (`kind`). An unknown, revoked or expired token is one 401.",
        ...stability,
        headers: guestHeadersSchema,
        response: { 200: guestConversationSchema, 400: errorRef, 401: errorRef },
      },
    },
    getCurrentGuestTicket,
  );

  fastify.get(
    "/guest/tickets/current/messages",
    {
      schema: {
        tags,
        summary: "Read the thread my guest link opens",
        operationId: "listGuestHelpdeskTicketMessages",
        description:
          "The public messages of the guest's ticket, by `seq`, as `/me/helpdesk/tickets/{id}/messages` pages them. An operator's internal note is never here.",
        ...stability,
        headers: guestHeadersSchema,
        querystring: requesterThreadQuerySchema,
        response: { 200: requesterThreadSchema, 400: errorRef, 401: errorRef },
      },
    },
    getCurrentGuestMessages,
  );

  fastify.post(
    "/guest/tickets/current/messages",
    {
      schema: {
        tags,
        summary: "Reply on the ticket my guest link opens",
        operationId: "replyToGuestHelpdeskTicket",
        description:
          "Appends the guest's message, reopening a ticket awaiting them, on hold or solved; a closed ticket is read-only (409). On a chat (`kind: chat`) the message goes on with it, or 409 `helpdesk.chat_ended` past the reopen window. A retry with the same `clientMessageId` answers 200 with the stored message.",
        ...stability,
        headers: guestHeadersSchema,
        body: guestReplyBodySchema,
        response: {
          200: requesterMessageSchema,
          201: requesterMessageSchema,
          400: errorRef,
          401: errorRef,
          409: errorRef,
          429: errorRef,
        },
      },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    postCurrentGuestMessage,
  );

  fastify.post(
    "/guest/tickets/current/receipts",
    {
      schema: {
        tags,
        summary: "Mark the guest's ticket read up to a message",
        operationId: "markGuestHelpdeskTicketRead",
        ...stability,
        headers: guestHeadersSchema,
        body: receiptBodySchema,
        response: { 200: receiptResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    postCurrentGuestReceipt,
  );

  fastify.get(
    "/guest/attachments/:id/link",
    {
      schema: {
        tags,
        summary: "Get a short-lived link to a file of the guest's ticket",
        operationId: "getGuestHelpdeskAttachmentLink",
        description:
          "A signed link, valid for a few minutes, to one file on a public message of the ticket the guest's token opens. Revoking the guest link closes its file links too.",
        ...stability,
        headers: guestHeadersSchema,
        params: requesterAttachmentParamsSchema,
        response: { 200: privateLinkResponseSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    getGuestAttachmentLink,
  );
}
