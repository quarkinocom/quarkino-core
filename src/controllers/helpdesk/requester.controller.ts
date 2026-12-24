import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { storefrontOrganization } from "../../services/organization/storefront-key.service.js";
import {
  getMyTicket,
  linkToMyAttachment,
  listMyMessages,
  listMyTickets,
  markMyTicketRead,
  openMyTicket,
  replyToMyTicket,
  solveMyTicket,
  uploadToMyTicket,
  type OpenMyTicketInput,
} from "../../services/helpdesk/requester/requester-ticket.service.js";
import type { RequesterStatus } from "../../services/helpdesk/requester/ticket-view.js";
import type { ThreadWindow } from "../../services/helpdesk/requester/thread.service.js";
import { BadRequestError, MediaTooLargeError } from "../../utils/app-error.js";

/**
 * A signed-in requester's tickets (#182 C6, `/me/helpdesk`). Every answer is
 * the caller's own and is never cached by anybody in between.
 */

type Id = { Params: { id: string } };

function noStore(reply: FastifyReply) {
  return reply.header("cache-control", "private, no-store");
}

export async function getTickets(
  request: FastifyRequest<{
    Querystring: { status?: RequesterStatus; page?: number; pageSize?: number };
  }>,
  reply: FastifyReply,
) {
  return noStore(reply).send(await listMyTickets(request.user.userId, request.query));
}

export async function postTicket(
  request: FastifyRequest<{ Body: OpenMyTicketInput }>,
  reply: FastifyReply,
) {
  const { ticket, created } = await openMyTicket(
    { userId: request.user.userId, locale: await resolveRequestLocale(request) },
    request.body,
    storefrontOrganization(request),
  );
  return noStore(reply)
    .code(created ? 201 : 200)
    .send(ticket);
}

export async function getTicket(request: FastifyRequest<Id>, reply: FastifyReply) {
  return noStore(reply).send(await getMyTicket(request.user.userId, request.params.id));
}

export async function getTicketMessages(
  request: FastifyRequest<Id & { Querystring: ThreadWindow }>,
  reply: FastifyReply,
) {
  return noStore(reply).send(
    await listMyMessages(request.user.userId, request.params.id, request.query),
  );
}

export async function postTicketMessage(
  request: FastifyRequest<
    Id & { Body: { body: string; clientMessageId: string; attachmentIds?: string[] } }
  >,
  reply: FastifyReply,
) {
  const { message, created } = await replyToMyTicket(
    request.user.userId,
    request.params.id,
    request.body,
  );
  return noStore(reply)
    .code(created ? 201 : 200)
    .send(message);
}

export async function postTicketReceipt(
  request: FastifyRequest<Id & { Body: { readSeq: number } }>,
  reply: FastifyReply,
) {
  return noStore(reply).send(
    await markMyTicketRead(request.user.userId, request.params.id, request.body.readSeq),
  );
}

export async function postTicketSolve(request: FastifyRequest<Id>, reply: FastifyReply) {
  return noStore(reply).send(await solveMyTicket(request.user.userId, request.params.id));
}

export async function postTicketAttachment(request: FastifyRequest<Id>, reply: FastifyReply) {
  const file = await request.file();
  if (!file) throw new BadRequestError({ messageKey: "media.file_required" });
  const body = await file.toBuffer();
  if (file.file.truncated) throw new MediaTooLargeError({ messageKey: "media.file_too_large" });
  const attachment = await uploadToMyTicket(request.user.userId, request.params.id, {
    body,
    contentType: file.mimetype,
    originalName: file.filename,
  });
  return noStore(reply).code(201).send(attachment);
}

export async function getAttachmentLink(request: FastifyRequest<Id>, reply: FastifyReply) {
  return noStore(reply).send(await linkToMyAttachment(request.user.userId, request.params.id));
}
