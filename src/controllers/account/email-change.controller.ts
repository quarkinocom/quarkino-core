import type { FastifyReply, FastifyRequest } from "fastify";
import { cancelEmailChange, requestEmailChange } from "../../services/auth/email-change.service.js";

/**
 * `POST /me/profile/email` — ask to move the address the account is reached at.
 *
 * The answer is the pending state, not a confirmation: nothing has changed, and
 * a response that read like it had would be the misunderstanding this whole
 * flow exists to prevent.
 */
export async function postEmailChange(
  request: FastifyRequest<{ Body: { email: string } }>,
  reply: FastifyReply,
) {
  const pending = await requestEmailChange({
    userId: request.user.userId,
    email: request.body.email,
    baseUrl: request.server.config.PUBLIC_APP_URL,
  });
  return reply.code(200).send({
    pending: { email: pending.email, expiresAt: pending.expiresAt.toISOString() },
  });
}

/** `DELETE /me/profile/email` — call off a change that has not completed. */
export async function deleteEmailChange(request: FastifyRequest, reply: FastifyReply) {
  await cancelEmailChange(request.user.userId);
  return reply.code(200).send({ pending: null });
}
