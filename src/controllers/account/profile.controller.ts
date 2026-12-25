import type { FastifyReply, FastifyRequest } from "fastify";
import { getProfile, updateProfile } from "../../services/account/profile.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { UpdateProfileBody } from "../../models/account/profile.types.js";
import { presentedStepUp } from "../../plugins/step-up-guard.js";
import { verifyStepUpToken } from "../../services/security/step-up.service.js";

export async function getMyProfile(request: FastifyRequest, reply: FastifyReply) {
  const effectiveLocale = await resolveRequestLocale(request);
  const profile = await getProfile(request.user.userId, effectiveLocale);
  return reply.code(200).send({ profile });
}

export async function patchMyProfile(
  request: FastifyRequest<{ Body: UpdateProfileBody }>,
  reply: FastifyReply,
) {
  // Reflect a just-set site language on the stashed locale so THIS response's
  // `effectiveLocale` matches what subsequent requests will negotiate (M27
  // T27.10). resolveRequestLocale self-validates, so a disabled code is ignored
  // here and separately rejected (422) by the service.
  if (typeof request.body.preferredLocale === "string") {
    request.userLocale = request.body.preferredLocale;
    // The language was negotiated before the handler, once the guards ran
    // (#312): asked again, with the language just set.
    request.localeCode = undefined;
  }
  const effectiveLocale = await resolveRequestLocale(request);
  const steppedUp = verifyStepUpToken(
    request.server,
    presentedStepUp(request),
    request.user.userId,
  );
  const profile = await updateProfile(request.user.userId, request.body, effectiveLocale, {
    steppedUp,
  });
  return reply.code(200).send({ profile });
}
