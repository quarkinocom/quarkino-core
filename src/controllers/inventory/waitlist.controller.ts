import type { FastifyReply, FastifyRequest } from "fastify";
import {
  leaveOwnWaitlist,
  listOwnWaitlist,
  unsubscribeFromWaitlist,
} from "../../services/inventory/waitlist.js";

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

/** `GET /me/waitlist`: the caller's own open requests to be told a product returned. */
export async function getOwnWaitlist(request: FastifyRequest, reply: FastifyReply) {
  const items = await listOwnWaitlist(request.user.userId, request.server.config.PUBLIC_APP_URL);
  return reply.code(200).send({ items });
}

/** `DELETE /me/waitlist/{productUnitId}`: the caller's account leaves that unit's list. */
export async function deleteOwnWaitlistEntry(
  request: FastifyRequest<{ Params: { productUnitId: string } }>,
  reply: FastifyReply,
) {
  await leaveOwnWaitlist(request.user.userId, request.params.productUnitId);
  return reply.code(204).send();
}
