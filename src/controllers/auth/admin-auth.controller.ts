import type { FastifyReply, FastifyRequest } from "fastify";
import { presentedStepUp } from "../../plugins/step-up-guard.js";
import { proofRequestOf } from "../../services/security/proof-lockout.js";
import { revokeSession } from "../../services/security/session.service.js";
import {
  changeAdminCredentials,
  getAdminProfile,
  loginAdmin,
} from "../../services/auth/admin-auth.service.js";
import { logout } from "../../services/auth/auth.service.js";
import { clearAuthCookies, setAuthCookies, setStepUpCookie } from "../../utils/cookies.js";
import { mintStepUpToken, verifyStepUpToken } from "../../services/security/step-up.service.js";
import {
  completeAdminPasswordReset,
  requestAdminPasswordReset,
} from "../../services/auth/admin-password-reset.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { adminAppBase } from "../../utils/admin-app-url.js";
import type {
  AdminLoginBody,
  AdminPasswordResetCompleteBody,
  AdminPasswordResetRequestBody,
  UpdateAdminCredentialsBody,
} from "../../models/admin/admin.types.js";

export async function postAdminLogin(
  request: FastifyRequest<{ Body: AdminLoginBody }>,
  reply: FastifyReply,
) {
  const result = await loginAdmin(request.server, {
    email: request.body.email,
    password: request.body.password,
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
    trustedDeviceToken: request.cookies.trusted_device,
    powPrefix: request.body.powPrefix,
    powSolution: request.body.powSolution,
    captchaToken: request.body.captchaToken,
  });

  // Anti-automation (T20.12): too many recent failures — solve a PoW/CAPTCHA and
  // retry. No password was checked, so this leaks nothing about the account.
  if ("challengeRequired" in result) {
    return reply.code(200).send(result);
  }

  // 2FA-enrolled admin: no session yet — hand back the challenge to redeem at
  // POST /auth/2fa. No auth cookie is set.
  if ("twoFactorRequired" in result) {
    return reply.code(200).send({ twoFactorRequired: true, challengeToken: result.challengeToken });
  }

  setAuthCookies(reply, request.server.config, result.tokens);
  // A fresh login counts as recent auth (step-up), so an admin isn't immediately
  // re-prompted right after signing in.
  const stepUp = await mintStepUpToken(request.server, result.admin.id);
  setStepUpCookie(reply, request.server.config, stepUp.token, stepUp.maxAgeSeconds);

  return reply.code(200).send({ admin: result.admin });
}

export async function postAdminLogout(request: FastifyRequest, reply: FastifyReply) {
  await logout(request.cookies.refresh_token);
  // A browser sends no refresh cookie to `/admin/...` (its path is `/auth`), so
  // the line above ends nothing for one (#1298). The access token names its
  // session, and that is what a sign-out ends. An expired access token names
  // nothing; its session then lasts until the refresh token does.
  if (request.authUserId && request.user.sid) {
    await revokeSession(request.authUserId, request.user.sid);
  }
  clearAuthCookies(reply, request.server.config);
  return reply.code(200).send({ message: "Logged out." });
}

export async function getAdminMe(request: FastifyRequest, reply: FastifyReply) {
  // authenticateAdmin ran jwtVerify, so request.user.userId is the admin's id.
  const effectiveLocale = await resolveRequestLocale(request);
  const admin = await getAdminProfile(request.user.userId, effectiveLocale);
  return reply.code(200).send({ admin });
}

export async function patchAdminMe(
  request: FastifyRequest<{ Body: UpdateAdminCredentialsBody }>,
  reply: FastifyReply,
) {
  // Reflect a just-set panel language on the stashed identity so THIS response's
  // negotiated `effectiveLocale`/`Content-Language` match what the admin surface
  // will use next (M27 T27.10). A disabled code is ignored here (self-validating)
  // and separately rejected (422) by the service.
  if (request.body.panelLocale !== undefined && request.adminUser) {
    request.adminUser.panelLocale = request.body.panelLocale ?? null;
    // The language was negotiated before the handler, once the guards ran
    // (#312): asked again, with the language just set.
    request.localeCode = undefined;
  }
  const effectiveLocale = await resolveRequestLocale(request);
  const admin = await changeAdminCredentials(
    request.user.userId,
    {
      email: request.body.email,
      currentPassword: request.body.currentPassword,
      newPassword: request.body.newPassword,
      panelLocale: request.body.panelLocale,
    },
    effectiveLocale,
    // #804: read the proof here, where the request is. The service is given a
    // verdict, not a token, so it cannot be handed one out of a request body.
    // The cookie OR the header (F-012): a panel that keeps its own tokens is
    // handed the step-up as a token and presents it as `X-Step-Up-Token`.
    {
      stepUpVerified: verifyStepUpToken(
        request.server,
        presentedStepUp(request),
        request.user.userId,
      ),
      request: proofRequestOf(request),
      // #805: the session making the request is the one a password change
      // keeps. Named by the access token's session id (#1298): the refresh
      // cookie's path is `/auth`, and a browser does not send it here.
      currentSessionId: request.user.sid,
      baseUrl: request.server.config.PUBLIC_APP_URL,
    },
  );
  return reply.code(200).send({ admin });
}

/**
 * #803 — ask for a reset link.
 *
 * The response is a constant. Not "a constant unless something went wrong": the
 * service returns normally for an unknown address, for a deleted account, for a
 * customer, and for a second request inside the cooldown, and this controller
 * has no branch to add. That is the enumeration property, and the way to keep
 * it is to leave nothing here that could grow one.
 */
export async function postAdminPasswordResetRequest(
  request: FastifyRequest<{ Body: AdminPasswordResetRequestBody }>,
  reply: FastifyReply,
) {
  await requestAdminPasswordReset(
    {
      email: request.body.email,
      // The link lands on the PANEL's screen, not on an API route — the person
      // following it has to be able to type a password into something.
      resetUrlBase: `${adminAppBase(request.server.config)}/admin/reset-password`,
      ipAddress: request.ip,
      userAgent: request.headers["user-agent"],
    },
    request.log,
  );
  return reply
    .code(200)
    .send({ message: "If that address has an account, a reset link is on its way." });
}

/** #803 — spend the link and set the new password. */
export async function postAdminPasswordResetComplete(
  request: FastifyRequest<{ Body: AdminPasswordResetCompleteBody }>,
  reply: FastifyReply,
) {
  await completeAdminPasswordReset(
    {
      token: request.body.token,
      password: request.body.password,
      ipAddress: request.ip,
      userAgent: request.headers["user-agent"],
    },
    request.log,
  );
  return reply.code(200).send({ message: "Password updated. Sign in with your new password." });
}
