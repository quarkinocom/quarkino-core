import type { FastifyReply, FastifyRequest } from "fastify";
import { unsubscribeFromWaitlist } from "../../services/inventory/waitlist.js";

/**
 * Leaving the back-in-stock list, by the mail's link (GET) or by a page or a
 * one-click header (POST). Both answer the same for a token never issued.
 */
export async function leaveWaitlist(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  await unsubscribeFromWaitlist(request.params.token);
  return reply.code(200).send({ ok: true });
}
