import type { FastifyReply, FastifyRequest } from "fastify";
import { getPreferences, updatePreferences } from "../../services/account/preferences.service.js";
import { translatorFor } from "../../i18n/request-translator.js";
import type { UpdatePreferencesBody } from "../../models/account/preferences.types.js";

export async function getMyPreferences(request: FastifyRequest, reply: FastifyReply) {
  const preferences = await getPreferences(request.user.userId, await translatorFor(request));
  return reply.code(200).send({ preferences });
}

export async function patchMyPreferences(
  request: FastifyRequest<{ Body: UpdatePreferencesBody }>,
  reply: FastifyReply,
) {
  const preferences = await updatePreferences(
    request.user.userId,
    request.body,
    await translatorFor(request),
  );
  return reply.code(200).send({ preferences });
}
