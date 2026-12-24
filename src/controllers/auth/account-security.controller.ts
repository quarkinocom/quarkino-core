import { listSecurityActivity } from "../../services/security/activity-feed.service.js";
import { proofRequestOf } from "../../services/security/proof-lockout.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  beginTwoFactorSetup,
  disableTwoFactor,
  enableTwoFactor,
  getTwoFactorStatus,
  regenerateRecoveryCodes,
  type TwoFactorProofInput,
} from "../../services/security/two-factor.service.js";
import {
  listSessions,
  revokeOtherSessions,
  revokeSession,
} from "../../services/security/session.service.js";
import { listAttempts } from "../../services/security/login-attempt.service.js";
import {
  beginWebAuthnRegistration,
  deleteWebAuthnCredential,
  finishWebAuthnRegistration,
  listWebAuthnCredentials,
} from "../../services/security/webauthn.service.js";
import {
  listTrustedDevices,
  revokeAllTrustedDevices,
  revokeTrustedDevice,
} from "../../services/security/trusted-device.service.js";
import {
  beginStepUpWebAuthn,
  performStepUp,
  requestStepUpPhoneCode,
  verifyStepUpToken,
  type StepUpInput,
} from "../../services/security/step-up.service.js";
import {
  ownPasswordState,
  removeOwnPassword,
  setOwnPassword,
  type PasswordRequestContext,
} from "../../services/auth/customer-password.service.js";
import { presentedStepUp } from "../../plugins/step-up-guard.js";
import { setStepUpCookie } from "../../utils/cookies.js";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import type { PageRequest } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * Self-service account-security endpoints under `/me/security` (any authenticated
 * user — admin or customer). Every response is `private, no-store`: 2FA secrets
 * and one-time recovery codes must never be cached by a proxy or the browser.
 */

function noStore(reply: FastifyReply): void {
  reply.header("cache-control", "private, no-store");
}

/** Whether this request carries a live step-up of its own user: cookie or header. */
const steppedUp = (request: FastifyRequest) =>
  verifyStepUpToken(request.server, presentedStepUp(request), request.user.userId);

export async function postTwoFactorSetup(request: FastifyRequest, reply: FastifyReply) {
  noStore(reply);
  const result = await beginTwoFactorSetup(request.user.userId, steppedUp(request));
  return reply.code(200).send(result);
}

export async function postTwoFactorEnable(
  request: FastifyRequest<{ Body: { code: string } }>,
  reply: FastifyReply,
) {
  noStore(reply);
  const result = await enableTwoFactor(request.user.userId, request.body.code, steppedUp(request));
  return reply.code(200).send(result);
}

export async function getTwoFactor(request: FastifyRequest, reply: FastifyReply) {
  noStore(reply);
  const status = await getTwoFactorStatus(request.user.userId);
  return reply.code(200).send(status);
}

export async function postRegenerateRecoveryCodes(
  request: FastifyRequest<{ Body: TwoFactorProofInput }>,
  reply: FastifyReply,
) {
  noStore(reply);
  const result = await regenerateRecoveryCodes(
    request.user.userId,
    request.body,
    proofRequestOf(request),
  );
  return reply.code(200).send(result);
}

export async function postTwoFactorDisable(
  request: FastifyRequest<{ Body: TwoFactorProofInput }>,
  reply: FastifyReply,
) {
  noStore(reply);
  await disableTwoFactor(request.user.userId, request.body, proofRequestOf(request));
  return reply.code(200).send({ message: "Two-factor authentication disabled." });
}

export async function getLoginHistory(
  request: FastifyRequest<{ Querystring: { success?: boolean; page?: number; pageSize?: number } }>,
  reply: FastifyReply,
) {
  noStore(reply);
  // Scoped to the caller's own attempts only — never another user's.
  const result = await listAttempts({
    userId: request.user.userId,
    success: request.query.success,
    page: request.query.page,
    pageSize: request.query.pageSize,
  });
  return reply.code(200).send(result);
}

export async function getSessions(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  noStore(reply);
  return reply
    .code(200)
    .send(await listSessions(request.user.userId, request.user.sid, request.query));
}

export async function deleteSession(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  noStore(reply);
  await revokeSession(request.user.userId, request.params.id);
  return reply.code(200).send({ message: "Session revoked." });
}

export async function postRevokeOtherSessions(request: FastifyRequest, reply: FastifyReply) {
  noStore(reply);
  const revoked = await revokeOtherSessions(request.user.userId, request.user.sid);
  return reply.code(200).send({ revoked });
}

export async function postWebauthnRegisterOptions(request: FastifyRequest, reply: FastifyReply) {
  noStore(reply);
  const result = await beginWebAuthnRegistration(
    request.server,
    request.user.userId,
    steppedUp(request),
  );
  return reply.code(200).send(result);
}

export async function postWebauthnRegisterVerify(
  request: FastifyRequest<{
    Body: { token: string; response: RegistrationResponseJSON; label?: string };
  }>,
  reply: FastifyReply,
) {
  noStore(reply);
  const credential = await finishWebAuthnRegistration(
    request.server,
    request.user.userId,
    request.body.token,
    request.body.response,
    request.body.label,
  );
  return reply.code(200).send(credential);
}

export async function getWebauthnCredentials(request: FastifyRequest, reply: FastifyReply) {
  noStore(reply);
  const credentials = await listWebAuthnCredentials(request.user.userId);
  return reply.code(200).send({ credentials });
}

export async function deleteWebauthnCredential(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  noStore(reply);
  await deleteWebAuthnCredential(request.user.userId, request.params.id, steppedUp(request));
  return reply.code(200).send({ message: "Passkey removed." });
}

export async function getTrustedDevices(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  noStore(reply);
  return reply.code(200).send(await listTrustedDevices(request.user.userId, request.query));
}

export async function deleteTrustedDevice(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  noStore(reply);
  await revokeTrustedDevice(request.user.userId, request.params.id);
  return reply.code(200).send({ message: "Trusted device revoked." });
}

export async function postRevokeAllTrustedDevices(request: FastifyRequest, reply: FastifyReply) {
  noStore(reply);
  const revoked = await revokeAllTrustedDevices(request.user.userId);
  return reply.code(200).send({ revoked });
}

export interface StepUpBody {
  code?: string;
  password?: string;
  phoneCode?: string;
  webauthn?: { authToken: string; response: unknown };
}

/** `POST /me/security/step-up/phone-code`: a code to the account's own phone. */
export async function postStepUpPhoneCode(request: FastifyRequest, reply: FastifyReply) {
  noStore(reply);
  return reply
    .code(200)
    .send(
      await requestStepUpPhoneCode(
        request.user.userId,
        { ipAddress: request.ip, userAgent: request.headers["user-agent"] },
        request.log,
      ),
    );
}

export async function postStepUpOptions(request: FastifyRequest, reply: FastifyReply) {
  noStore(reply);
  return reply.code(200).send(await beginStepUpWebAuthn(request.server, request.user.userId));
}

export async function postStepUp(
  request: FastifyRequest<{ Body: StepUpBody }>,
  reply: FastifyReply,
) {
  noStore(reply);
  const stepUp = await performStepUp(
    request.server,
    request.user.userId,
    {
      code: request.body.code,
      password: request.body.password,
      phoneCode: request.body.phoneCode,
      webauthn: request.body.webauthn as StepUpInput["webauthn"],
    },
    { ipAddress: request.ip, userAgent: request.headers["user-agent"] },
    request.log,
  );
  // A request authenticated by the header came from a client that keeps its
  // own tokens (M80 T80.11): it is handed the proof, and presents it as
  // `X-Step-Up-Token`. A browser is handed a cookie and never sees it.
  if (request.headers.authorization !== undefined) {
    return reply.code(200).send({
      steppedUp: true,
      stepUpToken: stepUp.token,
      stepUpExpiresInSeconds: stepUp.maxAgeSeconds,
    });
  }
  setStepUpCookie(reply, request.server.config, stepUp.token, stepUp.maxAgeSeconds);
  return reply.code(200).send({ steppedUp: true });
}

/**
 * `GET /me/security/activity` — what happened to this account (M34 T34.3a).
 *
 * Scoped to the caller by USER ID and carrying no address at all, which is the
 * whole of AC6: an attempt recorded against a mistyped address cannot surface
 * in the mistyped account's feed, because the feed has no address to leak and
 * was never joined on one.
 */
export async function getSecurityActivity(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  noStore(reply);
  const locale = await resolveRequestLocale(request);
  return reply
    .code(200)
    .send(await listSecurityActivity(request.user.userId, request.query, locale));
}

/**
 * `GET /me/security` (M81 T81.14): whether the account has a password. A fact
 * about the caller's own account and nothing derived from the hash.
 */
export async function getAccountSecurity(request: FastifyRequest, reply: FastifyReply) {
  noStore(reply);
  return reply.code(200).send(await ownPasswordState(request.user.userId));
}

/**
 * What the password routes know about the request. The step-up is read from
 * the proof the request PRESENTED (the cookie, or the header of a client that
 * keeps its own tokens) and never from the body, which the caller writes.
 */
function passwordContextOf(request: FastifyRequest): PasswordRequestContext {
  return {
    stepUpVerified: verifyStepUpToken(
      request.server,
      presentedStepUp(request),
      request.user.userId,
    ),
    currentSessionId: request.user.sid,
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
  };
}

export async function putOwnPassword(
  request: FastifyRequest<{ Body: { newPassword: string; currentPassword?: string } }>,
  reply: FastifyReply,
) {
  noStore(reply);
  const result = await setOwnPassword(
    request.user.userId,
    { newPassword: request.body.newPassword, currentPassword: request.body.currentPassword },
    passwordContextOf(request),
    request.log,
  );
  return reply.code(200).send(result);
}

export async function deleteOwnPassword(request: FastifyRequest, reply: FastifyReply) {
  noStore(reply);
  const result = await removeOwnPassword(
    request.user.userId,
    passwordContextOf(request),
    request.log,
  );
  return reply.code(200).send(result);
}
