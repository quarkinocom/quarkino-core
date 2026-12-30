import type { FastifyReply, FastifyRequest } from "fastify";
import {
  cancelPhoneChange,
  confirmPhoneChange,
  requestPresentPhoneCode,
} from "../../services/auth/phone-change.service.js";
import { getProfile } from "../../services/account/profile.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

/**
 * `POST /me/profile/phone/confirm` — finish a change with the code that was
 * sent to the new number (#1086).
 *
 * There is no `POST /me/profile/phone` beside it, on purpose. The request half
 * stays on `PATCH /me/profile`, which is where a client has always sent a
 * phone number; moving it here would have removed a property from that
 * endpoint's contract for no gain, and every existing client would have
 * silently stopped being able to set one.
 */
export async function postPhoneChangeConfirm(
  request: FastifyRequest<{ Body: { code: string } }>,
  reply: FastifyReply,
) {
  const outcome = await confirmPhoneChange(request.user.userId, request.body.code);
  // Read back rather than returned from the service: the caller wants to know
  // what their account says now, and after `expired` or `unavailable` that is
  // the number they already had.
  const profile = await getProfile(request.user.userId, await resolveRequestLocale(request));
  return reply.code(200).send({ outcome, phone: profile.phone });
}

/** `POST /me/profile/phone/code` — a code to the number the account has and has not proved. */
export async function postPresentPhoneCode(request: FastifyRequest, reply: FastifyReply) {
  const pending = await requestPresentPhoneCode(request.user.userId);
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send({ pending: { phone: pending.phone, expiresAt: pending.expiresAt.toISOString() } });
}

/** `DELETE /me/profile/phone` — call off a change that has not completed. */
export async function deletePhoneChange(request: FastifyRequest, reply: FastifyReply) {
  await cancelPhoneChange(request.user.userId);
  return reply.code(200).send({ pending: null });
}
