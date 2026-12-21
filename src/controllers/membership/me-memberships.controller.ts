import type { FastifyReply, FastifyRequest } from "fastify";
import { attachMandate } from "../../services/membership/subscription.service.js";

/** `POST /me/memberships/{id}/card` (F-154): the owner is the session's, never the request's. */
export async function postMyMembershipCard(
  request: FastifyRequest<{ Params: { id: string }; Body: { mandateId: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await attachMandate(request.user.userId, request.params.id, request.body.mandateId));
}
