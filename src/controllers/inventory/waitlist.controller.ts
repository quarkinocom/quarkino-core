import type { FastifyReply, FastifyRequest } from "fastify";
import { unsubscribeFromWaitlist } from "../../services/inventory/waitlist.js";

/**
 * The link in a back-in-stock mail (F-454). A mail client or a link scanner
 * follows every GET it is given, so the GET only says what leaving would do and
 * writes nothing; the POST of the same path takes the address off the list.
 * Both answer the same for a token that was never issued.
 */

export async function previewLeaveWaitlist(_request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send({ ok: true, action: "unsubscribe", confirmWith: "POST" });
}

export async function leaveWaitlist(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  await unsubscribeFromWaitlist(request.params.token);
  return reply.code(200).send({ ok: true });
}
