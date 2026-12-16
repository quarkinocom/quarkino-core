import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { assertOutranksEveryRoleOf } from "../../services/authz/guards.js";
import { listMyIdentities, unlinkIdentity } from "../../services/identity/identity.service.js";

/** An account's identities, each provider named in the request's language. */
async function identitiesOf(request: FastifyRequest, userId: string) {
  const locale = await resolveRequestLocale(request);
  const identities = await listMyIdentities(userId);
  return identities.map(({ labelKey, label, ...identity }) => ({
    ...identity,
    label: labelKey ? resolveMessage(labelKey, locale, { fallback: label }) : label,
  }));
}

/** `GET /me/identities` (M81 T81.11). */
export async function getMyIdentities(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send({ identities: await identitiesOf(request, request.user.userId) });
}

/**
 * `DELETE /me/identities/{provider}` (M81 T81.11).
 *
 * The row is found by the SESSION's account and the provider, so there is no
 * id in the path that could be somebody else's: a provider the person has no
 * identity of is 404 whether or not anybody else has one.
 */
export async function deleteMyIdentity(
  request: FastifyRequest<{ Params: { provider: string } }>,
  reply: FastifyReply,
) {
  await unlinkIdentity(request.user.userId, request.params.provider, { logger: request.log });
  return reply.code(200).send({ identities: await identitiesOf(request, request.user.userId) });
}

/**
 * `DELETE /admin/users/{id}/identities/{provider}` (D13 of #1470).
 *
 * The rank is read first: taking an operator's way in away is acting on them,
 * as ending their sessions is.
 */
export async function deleteUserIdentity(
  request: FastifyRequest<{ Params: { id: string; provider: string } }>,
  reply: FastifyReply,
) {
  const { id, provider } = request.params;
  const actorId = request.adminUser!.id;
  if (id !== actorId) await assertOutranksEveryRoleOf(id, actorId);
  await unlinkIdentity(id, provider, { actorId, logger: request.log });
  return reply.code(200).send({ identities: await identitiesOf(request, id) });
}
