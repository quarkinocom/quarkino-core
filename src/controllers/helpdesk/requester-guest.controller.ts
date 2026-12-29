import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { storefrontOrganization } from "../../services/organization/storefront-key.service.js";
import { GUEST_TOKEN_HEADER } from "../../services/helpdesk/guest/guest-link.service.js";
import {
  getGuestTicket,
  linkToGuestAttachment,
  listGuestMessages,
  markGuestTicketRead,
  openGuestTicket,
  replyAsGuest,
  type GuestOpening,
} from "../../services/helpdesk/guest/guest-ticket.service.js";
import type { ThreadWindow } from "../../services/helpdesk/requester/thread.service.js";

/**
 * A guest's ticket (#182 C6, `/helpdesk`). The token is read from the
 * `X-Helpdesk-Guest` header only, never from a query string a log would keep.
 */

function noStore(reply: FastifyReply) {
  return reply
    .header("cache-control", "private, no-store")
    .header("referrer-policy", "no-referrer");
}

function tokenOf(request: FastifyRequest): string | undefined {
  const value = request.headers[GUEST_TOKEN_HEADER];
  return typeof value === "string" ? value : undefined;
}

export async function postGuestTicket(
  request: FastifyRequest<{ Body: Omit<GuestOpening, "locale" | "token"> }>,
  reply: FastifyReply,
) {
  await openGuestTicket(
    {
      ...request.body,
      locale: await resolveRequestLocale(request),
      token: tokenOf(request),
    },
    storefrontOrganization(request),
  );
  return noStore(reply).code(202).send({ accepted: true });
}

export async function getCurrentGuestTicket(request: FastifyRequest, reply: FastifyReply) {
  return noStore(reply).send(await getGuestTicket(tokenOf(request)));
}

export async function getCurrentGuestMessages(
  request: FastifyRequest<{ Querystring: ThreadWindow }>,
  reply: FastifyReply,
) {
  return noStore(reply).send(await listGuestMessages(tokenOf(request), request.query));
}

export async function postCurrentGuestMessage(
  request: FastifyRequest<{ Body: { body: string; clientMessageId: string } }>,
  reply: FastifyReply,
) {
  const { message, created } = await replyAsGuest(tokenOf(request), request.body);
  return noStore(reply)
    .code(created ? 201 : 200)
    .send(message);
}

export async function postCurrentGuestReceipt(
  request: FastifyRequest<{ Body: { readSeq: number } }>,
  reply: FastifyReply,
) {
  return noStore(reply).send(await markGuestTicketRead(tokenOf(request), request.body.readSeq));
}

export async function getGuestAttachmentLink(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return noStore(reply).send(await linkToGuestAttachment(tokenOf(request), request.params.id));
}
