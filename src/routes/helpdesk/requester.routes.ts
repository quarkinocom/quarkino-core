import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import { privateLinkResponseSchema } from "../../models/media/media.schemas.js";
import { multipartBody } from "../../models/openapi-extensions.js";
import {
  openTicketBodySchema,
  receiptBodySchema,
  receiptResponseSchema,
  replyBodySchema,
  requesterAttachmentParamsSchema,
  requesterAttachmentSchema,
  requesterMessageSchema,
  requesterThreadQuerySchema,
  requesterThreadSchema,
  requesterTicketListQuerySchema,
  requesterTicketListSchema,
  requesterTicketParamsSchema,
  requesterTicketSchema,
} from "../../models/helpdesk/requester.schemas.js";
import {
  getAttachmentLink,
  getTicket,
  getTicketMessages,
  getTickets,
  postTicket,
  postTicketAttachment,
  postTicketMessage,
  postTicketReceipt,
  postTicketSolve,
} from "../../controllers/helpdesk/requester.controller.js";

/**
 * A signed-in requester's own tickets (#182 C6, D-011 §9.2), across every
 * organisation they wrote to. Another person's ticket, and a ticket that does
 * not exist, are the same 404 `helpdesk.conversation_not_found`. Feature
 * `helpdesk_tickets`.
 */
export default function requesterRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  const tags = ["helpdesk"];
  const security = [{ cookieAuth: [] }];
  const stability = { "x-stability": "experimental" } as const;

  fastify.get(
    "/tickets",
    {
      schema: {
        tags,
        summary: "List my helpdesk tickets",
        operationId: "listMyHelpdeskTickets",
        description:
          "Every ticket the caller opened, in whichever organisation, newest activity first. `status` narrows to what the requester is told: open, awaiting_reply, solved or closed.",
        ...stability,
        security,
        querystring: requesterTicketListQuerySchema,
        response: { 200: requesterTicketListSchema, 400: errorRef, 401: errorRef },
      },
    },
    getTickets,
  );

  fastify.post(
    "/tickets",
    {
      schema: {
        tags,
        summary: "Open a helpdesk ticket",
        operationId: "openMyHelpdeskTicket",
        description:
          "Opens a ticket with its first message, in the organisation the request's storefront key names (else the instance's). With `source: {type: \"order\", id}` it is about one of the caller's orders and goes to the organisation the order was placed with; another person's order is the same 404 as a missing one. With `source: {type: \"ticket\", id}` it follows a closed ticket of the caller's, in that ticket's organisation, and each names the other (`followUpOf`, `followUps`); one that is still open is 409 `helpdesk.follow_up_not_closed`: reply on it. A retry with the same `clientMessageId` opens nothing new and answers 200 with the first ticket; the same key used by another account is a 409.",
        ...stability,
        security,
        body: openTicketBodySchema,
        response: {
          200: requesterTicketSchema,
          201: requesterTicketSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
      config: { rateLimit: { max: 10, timeWindow: "10 minutes" } },
    },
    postTicket,
  );

  fastify.get(
    "/tickets/:id",
    {
      schema: {
        tags,
        summary: "Get one of my helpdesk tickets",
        operationId: "getMyHelpdeskTicket",
        ...stability,
        security,
        params: requesterTicketParamsSchema,
        response: { 200: requesterTicketSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    getTicket,
  );

  fastify.get(
    "/tickets/:id/messages",
    {
      schema: {
        tags,
        summary: "Read my ticket's thread",
        operationId: "listMyHelpdeskTicketMessages",
        description:
          "The public messages, in order, by their `seq`: `afterSeq` pages forward (the default, from 0), `beforeSeq` scrolls back. An operator's internal note is never here.",
        ...stability,
        security,
        params: requesterTicketParamsSchema,
        querystring: requesterThreadQuerySchema,
        response: { 200: requesterThreadSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    getTicketMessages,
  );

  fastify.post(
    "/tickets/:id/messages",
    {
      schema: {
        tags,
        summary: "Reply on my ticket",
        operationId: "replyToMyHelpdeskTicket",
        description:
          'Appends the requester\'s message. A ticket awaiting the requester, on hold or solved becomes open again (from solved, a reopen); a closed ticket is read-only (409), and a new ticket is opened from it instead (`source: {type: "ticket"}`). A retry with the same `clientMessageId` answers 200 with the stored message and moves nothing.',
        ...stability,
        security,
        params: requesterTicketParamsSchema,
        body: replyBodySchema,
        response: {
          200: requesterMessageSchema,
          201: requesterMessageSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    postTicketMessage,
  );

  fastify.post(
    "/tickets/:id/receipts",
    {
      schema: {
        tags,
        summary: "Mark my ticket read up to a message",
        operationId: "markMyHelpdeskTicketRead",
        ...stability,
        security,
        params: requesterTicketParamsSchema,
        body: receiptBodySchema,
        response: { 200: receiptResponseSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    postTicketReceipt,
  );

  fastify.post(
    "/tickets/:id/solve",
    {
      schema: {
        tags,
        summary: "Mark my ticket solved",
        operationId: "solveMyHelpdeskTicket",
        description:
          "The requester says their question is answered. A solved ticket stays solved (the same answer); a reply reopens it. A closed ticket is read-only (409).",
        ...stability,
        security,
        params: requesterTicketParamsSchema,
        response: {
          200: requesterTicketSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postTicketSolve,
  );

  fastify.post(
    "/tickets/:id/attachments",
    {
      schema: {
        tags,
        summary: "Upload a file to send on my ticket",
        operationId: "uploadMyHelpdeskTicketAttachment",
        description:
          "Accepts one file under the `helpdesk_attachment` policy (private; images and PDF, 10 MB), bound to this ticket. Send it by naming its id in a reply's `attachmentIds`.",
        ...stability,
        consumes: ["multipart/form-data"],
        "x-multipart": multipartBody({
          file: { name: "file", description: "The file: an image or a PDF." },
        }),
        security,
        params: requesterTicketParamsSchema,
        response: {
          201: requesterAttachmentSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
          413: errorRef,
          415: errorRef,
          422: errorRef,
        },
      },
      config: { rateLimit: { max: 20, timeWindow: "10 minutes" } },
    },
    postTicketAttachment,
  );

  fastify.get(
    "/attachments/:id/link",
    {
      schema: {
        tags,
        summary: "Get a short-lived link to a file of my ticket",
        operationId: "getMyHelpdeskAttachmentLink",
        description:
          "A signed link, valid for a few minutes, to one file on a public message of one of the caller's tickets. A note's file, another person's and one that does not exist are the same 404.",
        ...stability,
        security,
        params: requesterAttachmentParamsSchema,
        response: { 200: privateLinkResponseSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    getAttachmentLink,
  );
}
