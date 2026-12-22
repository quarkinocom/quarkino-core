import type { FastifyReply, FastifyRequest } from "fastify";
import {
  describeNotificationPreferences,
  describeTrackingPreference,
  setTrackingPreference,
  updateNotificationPreferences,
} from "../../services/account/notification-preferences.service.js";
import { translatorFor } from "../../i18n/request-translator.js";
import type { UpdateNotificationPreferencesBody } from "../../models/account/notification-preferences.schemas.js";

/**
 * A person's own notification preferences (M51 T51.2b, #341).
 *
 * 🔒 Both handlers read the acting user from the authenticated session and
 * there is deliberately no route parameter naming a person — the same shape
 * `/me/notifications` uses. An endpoint addressed by a user id is one ownership
 * check away from being an enumeration surface, and the check that is never
 * written is the one that cannot be forgotten.
 */
export async function getMyNotificationPreferences(request: FastifyRequest, reply: FastifyReply) {
  const groups = await describeNotificationPreferences(
    request.user.userId,
    await translatorFor(request),
  );
  const tracking = await describeTrackingPreference(request.user.userId);
  return reply.code(200).send({ groups, tracking });
}

export async function patchMyNotificationPreferences(
  request: FastifyRequest<{ Body: UpdateNotificationPreferencesBody }>,
  reply: FastifyReply,
) {
  const translate = await translatorFor(request);
  // F-554: the list is checked BEFORE anything is saved, and the tracking choice
  // is saved with it, so a refusal leaves no half of a save behind.
  if (request.body.tracking && !request.body.preferences) {
    await setTrackingPreference(request.user.userId, request.body.tracking.enabled);
  }
  const groups = request.body.preferences
    ? await updateNotificationPreferences(
        request.user.userId,
        request.body.preferences,
        translate,
        request.server.config.PUBLIC_APP_URL,
        request.body.tracking,
      )
    : await describeNotificationPreferences(request.user.userId, translate);
  const tracking = await describeTrackingPreference(request.user.userId);
  return reply.code(200).send({ groups, tracking });
}
