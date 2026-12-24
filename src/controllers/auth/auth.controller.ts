import { documentsAtRegistration } from "../../services/documents/terms.service.js";
import { signInWithPassword } from "../../services/auth/password-login.js";
import { issueTokenPair } from "../../services/auth/token.service.js";
import { recordSuccessfulLogin } from "../../repositories/user/user.repository.js";
import { toAuthenticatedUser } from "../../utils/user-view.js";
import {
  assertMethodEnabled,
  resolveSignInDescriptor,
} from "../../services/settings/auth-settings.js";
import { stopImpersonations } from "../../services/auth/impersonation.service.js";
import { INSTANCE_READER, resolveAdminActors, unknownActor } from "../../services/actor/actor.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  getAuthenticatedUser,
  logout,
  logoutAllDevices,
  refreshSession,
  requestOtp,
  verifyOtpAndLogin,
} from "../../services/auth/auth.service.js";
import { loginWithGoogle } from "../../services/auth/google-auth.service.js";
import { exchangeSessionHandoff } from "../../services/identity/handoff.js";
import {
  completeTwoFactorLogin,
  startWebAuthnLogin,
} from "../../services/security/two-factor-login.service.js";
import { verifyEmailToken } from "../../services/auth/email-verification.service.js";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { clearAuthCookies, setStepUpCookie, setTrustedDeviceCookie } from "../../utils/cookies.js";
import { mintStepUpToken } from "../../services/security/step-up.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { signInCompleted } from "../../services/auth/account-points.js";
import { UnauthorizedError } from "../../utils/app-error.js";
import type {
  GoogleLoginBody,
  OtpRequestBody,
  OtpVerifyBody,
} from "../../models/auth/auth.types.js";
import { currentSessionOrigin } from "../../lib/request-context.js";
import {
  acceptSessionTransport,
  deliverSession,
  deviceIdOf,
} from "../../utils/session-transport.js";
import { emailLinkLanding } from "../../services/auth/email-link-landing.js";

/**
 * A completed sign-in is a fresh re-authentication, so it opens a step-up
 * window (M34 T34.6b).
 *
 * This used to happen only after a second factor or an admin password login,
 * which left the majority of accounts — passwordless customers with no 2FA —
 * unable to produce a step-up proof at all. Any action walled behind recent
 * auth was therefore unreachable for exactly the people most likely to need it,
 * and that is a hole rather than a policy: the step-up guard's own description
 * has always said "a fresh login or a `POST /me/security/step-up` within the
 * window". This makes the code say what the guard already claimed.
 *
 * Only called where a SESSION was issued. A branch that hands back a 2FA
 * challenge has not authenticated anybody yet — which is also why M44's
 * guest-to-account visit merge hangs off this one place rather than off each of
 * the four sign-in endpoints.
 */
async function completeSignIn(
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
): Promise<{ stepUpToken?: string; stepUpExpiresInSeconds?: number }> {
  const stepUp = await mintStepUpToken(request.server, userId);
  // A browser holds the proof as a cookie. A token-transport client has no
  // cookie jar: it is handed the proof and presents it as `X-Step-Up-Token`
  // (M80 T80.11).
  const tokenTransport = currentSessionOrigin().transport === "token";
  if (!tokenTransport) {
    setStepUpCookie(reply, request.server.config, stepUp.token, stepUp.maxAgeSeconds);
  }
  // What else a completed sign-in does, which the modules wrap (M76 T76.2):
  // content's merge of the reads this visitor made before signing in (M44
  // T44.1d). Enqueued there and not awaited for its result: this is the SAME
  // "merge on authentication" the cart already does, and it must be as unable
  // to slow a sign-in as it is to fail one.
  await signInCompleted({ userId, address: request.ip || null });
  return tokenTransport
    ? { stepUpToken: stepUp.token, stepUpExpiresInSeconds: stepUp.maxAgeSeconds }
    : {};
}

/**
 * The trusted-device token a sign-in may present (M20 T20.10).
 *
 * "Remember this browser" is a cookie and stays one: under token transport it
 * is neither read nor set, so a client that keeps its own tokens is asked for
 * the second factor at every sign-in. Its refresh token is what keeps it
 * signed in between them.
 */
function trustedDeviceOf(request: FastifyRequest): string | undefined {
  return currentSessionOrigin().transport === "token" ? undefined : request.cookies.trusted_device;
}

export async function postOtpRequest(
  request: FastifyRequest<{ Body: OtpRequestBody }>,
  reply: FastifyReply,
) {
  // Refused AT the endpoint, not merely absent from the descriptor (T34.4b
  // AC1). A descriptor that omitted a method while its endpoint still answered
  // would be a fiction a client could walk straight past.
  await assertMethodEnabled("otp");
  const challenge = await requestOtp({
    identifier: request.body.identifier ?? request.body.email ?? "",
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
    // Pin the OTP email to the language of this request (M27 T27.11).
    locale: await resolveRequestLocale(request),
  });

  return reply.code(200).send({ message: "Verification code sent.", ...challenge });
}

export async function postOtpVerify(
  request: FastifyRequest<{ Body: OtpVerifyBody }>,
  reply: FastifyReply,
) {
  // BOTH halves of the flow, because a code issued while the method was on must
  // not still be spendable after it was turned off.
  await assertMethodEnabled("otp");
  acceptSessionTransport(request);
  const result = await verifyOtpAndLogin(request.server, {
    ...(request.body.challengeId !== undefined
      ? { challengeId: request.body.challengeId }
      : { email: request.body.email }),
    code: request.body.code,
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
    // Capture the language this first-touch request was negotiated in as the
    // brand-new user's preferredLocale (M27 T27.10).
    signupLocale: await resolveRequestLocale(request),
    trustedDeviceToken: trustedDeviceOf(request),
    // Read only if this sign-in creates the account (#1377).
    acceptedDocuments: request.body.acceptedDocuments,
    deviceId: deviceIdOf(request),
  });

  // 2FA-enrolled account: OTP was step one — return the challenge, no session.
  if ("twoFactorRequired" in result) {
    return reply.code(200).send({ twoFactorRequired: true, challengeToken: result.challengeToken });
  }

  const session = deliverSession(reply, request.server.config, result.tokens);
  const stepUp = await completeSignIn(request, reply, result.user.id);

  return reply
    .code(200)
    .send({ user: result.user, isNewUser: result.isNewUser, ...session, ...stepUp });
}

/**
 * `POST /auth/password` — customer sign-in with a password (M34 T34.4b).
 *
 * Goes through the SAME `signInWithPassword` the admin surface uses: the same
 * lockout window, the same anti-automation gate, the same
 * enumeration-blunting comparison, the same second factor. A customer account
 * is not a less important account — it is the one with the order history in it.
 *
 * OFF by default. Giving every existing instance a second way into every
 * customer account on upgrade would be a security change wearing a feature's
 * clothes, so the method has to be switched on before this endpoint answers.
 */
export async function postPasswordLogin(
  request: FastifyRequest<{
    Body: {
      identifier: string;
      password: string;
      powPrefix?: string;
      powSolution?: string;
      captchaToken?: string;
    };
  }>,
  reply: FastifyReply,
) {
  await assertMethodEnabled("password");
  acceptSessionTransport(request);

  const outcome = await signInWithPassword(request.server, {
    identifier: request.body.identifier,
    password: request.body.password,
    context: "customer",
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
    trustedDeviceToken: trustedDeviceOf(request),
    // Forwarded exactly as `admin-auth.controller.ts` forwards them (#841). The
    // service has taken all three since M34 T34.4b; this controller dropped them
    // on the floor, so a challenge could be raised here and never answered.
    powPrefix: request.body.powPrefix,
    powSolution: request.body.powSolution,
    captchaToken: request.body.captchaToken,
  });

  if (outcome.kind === "antiAutomation") return reply.code(200).send(outcome.challenge);
  if (outcome.kind === "twoFactor") {
    // Step one passed; no session and no cookie until the second factor does.
    return reply
      .code(200)
      .send({ twoFactorRequired: true, challengeToken: outcome.challengeToken });
  }

  const { user } = outcome;
  await recordSuccessfulLogin(user.id, Boolean(user.emailVerifiedAt));
  const tokens = await issueTokenPair(request.server, user.id, {
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
  });
  const session = deliverSession(reply, request.server.config, tokens);
  const stepUp = await completeSignIn(request, reply, user.id);

  return reply
    .code(200)
    .send({ user: toAuthenticatedUser(user), isNewUser: false, ...session, ...stepUp });
}

export async function postTwoFactorLogin(
  request: FastifyRequest<{
    Body: {
      challengeToken: string;
      code?: string;
      webauthn?: { authToken: string; response: AuthenticationResponseJSON };
      rememberDevice?: boolean;
    };
  }>,
  reply: FastifyReply,
) {
  const transport = acceptSessionTransport(request);
  const result = await completeTwoFactorLogin(request.server, {
    challengeToken: request.body.challengeToken,
    code: request.body.code,
    webauthn: request.body.webauthn,
    // Remembering a device is a cookie; a token-transport client has none to keep it in.
    rememberDevice: transport === "token" ? false : request.body.rememberDevice,
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
  });

  const session = deliverSession(reply, request.server.config, result.tokens);
  if (result.trustedDevice) {
    setTrustedDeviceCookie(
      reply,
      request.server.config,
      result.trustedDevice.token,
      result.trustedDevice.maxAgeSeconds,
    );
  }
  const stepUp = await completeSignIn(request, reply, result.userId);

  return reply.code(200).send({ authenticated: true, ...session, ...stepUp });
}

export async function postTwoFactorWebauthnOptions(
  request: FastifyRequest<{ Body: { challengeToken: string } }>,
  reply: FastifyReply,
) {
  const result = await startWebAuthnLogin(request.server, request.body.challengeToken);
  reply.header("cache-control", "private, no-store");
  return reply.code(200).send(result);
}

export async function postGoogleLogin(
  request: FastifyRequest<{ Body: GoogleLoginBody }>,
  reply: FastifyReply,
) {
  await assertMethodEnabled("google");
  acceptSessionTransport(request);
  const result = await loginWithGoogle(request.server, {
    idToken: request.body.idToken,
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
    trustedDeviceToken: trustedDeviceOf(request),
    // Capture the negotiated locale as a brand-new Google user's preferredLocale.
    signupLocale: await resolveRequestLocale(request),
    // Read only if this sign-in creates the account (#1377).
    acceptedDocuments: request.body.acceptedDocuments,
    deviceId: deviceIdOf(request),
  });

  // Step one passed; no session and no cookie until the second factor does
  // (#834). The same fork `postOtpVerify` has, in the same shape.
  if ("twoFactorRequired" in result) {
    return reply.code(200).send({ twoFactorRequired: true, challengeToken: result.challengeToken });
  }

  const session = deliverSession(reply, request.server.config, result.tokens);
  const stepUp = await completeSignIn(request, reply, result.user.id);

  return reply
    .code(200)
    .send({ user: result.user, isNewUser: result.isNewUser, ...session, ...stepUp });
}

/**
 * `POST /auth/handoff`: exchange a hand-off code for a session (M81 T81.11).
 *
 * The code was issued to a module that had verified the person in another
 * system, and reached this client inside a link. It is not one of the sign-in
 * methods of `GET /auth/config` and is not switched by `auth_methods`: nobody
 * can ask this door for a code, so there is nothing here for a person to
 * choose. A module that issues none leaves it answering 401 to everything.
 *
 * 🔒 No step-up window is opened, unlike the other doors (`completeSignIn`).
 * A step-up is proof that the PERSON authenticated a moment ago; here a module
 * vouched for them, and what stands behind a step-up (moving the recovery
 * address) is worth more than that. The reaction the modules hang on a
 * sign-in still runs.
 */
export async function postHandoff(
  request: FastifyRequest<{ Body: { code: string } }>,
  reply: FastifyReply,
) {
  acceptSessionTransport(request);
  const result = await exchangeSessionHandoff(request.server, {
    code: request.body.code,
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
    trustedDeviceToken: trustedDeviceOf(request),
  });

  // The code stood in for the first factor. An account with a second one is
  // asked for it, and holds no session until it answers.
  if ("twoFactorRequired" in result) {
    return reply.code(200).send({ twoFactorRequired: true, challengeToken: result.challengeToken });
  }

  const session = deliverSession(reply, request.server.config, result.tokens);
  await signInCompleted({ userId: result.user.id, address: request.ip || null });
  return reply.code(200).send({ user: result.user, isNewUser: false, ...session });
}

/**
 * The refresh token this request presents, on the transport it chose (M80
 * T80.11): the cookie for a browser, the body for a client that keeps its own
 * tokens. Never the other one: a token-transport request that also carries a
 * cookie does not get to fall back on it.
 */
function presentedRefreshToken(
  request: FastifyRequest<{ Body?: { refreshToken?: string } | null }>,
): string | undefined {
  if (currentSessionOrigin().transport === "token") return request.body?.refreshToken;
  return request.cookies.refresh_token;
}

export async function postRefresh(
  request: FastifyRequest<{ Body?: { refreshToken?: string } | null }>,
  reply: FastifyReply,
) {
  // An impersonated session cannot be rotated (M34 T34.1a). There is no refresh
  // token for the customer to present — the impersonation is a bounded visit —
  // but the OPERATOR's own refresh cookie is still in their browser, and
  // rotating it here would quietly end the impersonation and hand back a fresh
  // operator session instead. That is a surprising outcome dressed up as a
  // success, so it is a refusal rather than a silent switch.
  if (impersonationAccessToken(request)) {
    throw new UnauthorizedError({ messageKey: "auth.impersonated_session_cannot_be_refreshed" });
  }

  acceptSessionTransport(request);
  const refreshTokenRaw = presentedRefreshToken(request);
  if (!refreshTokenRaw) {
    throw new UnauthorizedError({ messageKey: "auth.refresh_missing" });
  }

  const { tokens } = await refreshSession(request.server, refreshTokenRaw, {
    ipAddress: request.ip,
    userAgent: request.headers["user-agent"],
  });

  const session = deliverSession(reply, request.server.config, tokens);

  return reply.code(200).send({ message: "Session refreshed.", ...session });
}

export async function postLogout(
  request: FastifyRequest<{ Body?: { refreshToken?: string } | null }>,
  reply: FastifyReply,
) {
  const transport = acceptSessionTransport(request);
  // Unknown, already revoked or absent: logging out of a session that is not
  // there is still logged out, on either transport.
  await logout(presentedRefreshToken(request));
  await endAnySupportSessions(request);
  // A token-transport client holds no cookie to clear, and is sent none.
  if (transport === "cookie") clearAuthCookies(reply, request.server.config);
  return reply.code(200).send({ message: "Logged out." });
}

export async function postLogoutAll(request: FastifyRequest, reply: FastifyReply) {
  await logoutAllDevices(request.user.userId);
  await endAnySupportSessions(request);
  // A request authenticated by the header holds no cookie to clear (M80 T80.11).
  if (request.headers.authorization === undefined) clearAuthCookies(reply, request.server.config);
  return reply.code(200).send({ message: "Logged out of all devices." });
}

/**
 * Logging out ends any support session this person is running (M34 T34.1d).
 *
 * An operator who walks away and signs out should not leave a session running
 * as somebody else for the remainder of its TTL — and they will not think to
 * press stop first, because from their side the visit is over. Both logout
 * paths are covered: the impersonation token is not the one being presented
 * here, so nothing else would have noticed.
 *
 * Best-effort by design. A logout that failed because the marker could not be
 * written would leave the person signed in, which is worse than a support
 * session that expires on its own within ten minutes.
 */
async function endAnySupportSessions(request: FastifyRequest): Promise<void> {
  // `POST /auth/logout` carries no auth guard — it works from the refresh
  // cookie alone — so `request.user` may not exist. The identity comes from the
  // access cookie when it does, and a logout with no readable session simply
  // has no support sessions to end.
  //
  // The person logging out is the OPERATOR either way: this path is unreachable
  // from a support session, which the denylist refuses outright.
  const operatorId = resolveSelfId(request);
  if (!operatorId) return;
  await stopImpersonations(operatorId);
}

/** Who is logging out, from whichever of the two the route has. */
function resolveSelfId(request: FastifyRequest): string | null {
  if (request.user?.userId) return request.user.userId;
  const raw = request.cookies.access_token;
  if (!raw) return null;
  try {
    // Verified, not merely decoded: acting on a forged id would let anybody
    // end an arbitrary operator's support sessions.
    return request.server.jwt.verify<{ userId?: string }>(raw).userId ?? null;
  } catch {
    return null;
  }
}

/**
 * `POST /auth/refresh` runs BEFORE any auth guard, so it has no
 * `request.impersonatorId` to read — it has to look at the cookie itself.
 *
 * Decoded without verifying: an expired or forged token is refused a moment
 * later by the ordinary path anyway, and the only question here is whether the
 * caller is *presenting* an impersonation. Verifying first would turn a
 * malformed token into the wrong error.
 */
function impersonationAccessToken(request: FastifyRequest): boolean {
  const raw = request.cookies.access_token;
  if (!raw) return false;
  try {
    const decoded = request.server.jwt.decode<{ impersonatorId?: string }>(raw);
    return typeof decoded?.impersonatorId === "string";
  } catch {
    return false;
  }
}

/**
 * `GET /auth/me` — who this request is, and who is answerable for it.
 *
 * `impersonated` is ALWAYS present (M34 T34.1a AC5). A client that had to infer
 * "not impersonated" from a missing field would render an impersonated session
 * as an ordinary one the first time the field was omitted by accident, and the
 * whole point of this milestone is that the fact is unmistakable.
 *
 * The operator is named with the shared closed actor shape (#545) — a display
 * name and nothing else. The customer looking at this is entitled to know a
 * human is in their account; they are not entitled to that human's email.
 */
export async function getMe(request: FastifyRequest, reply: FastifyReply) {
  const user = await getAuthenticatedUser(request.user.userId);
  if (!user) {
    throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  }
  const impersonatorId = request.impersonatorId;
  const impersonator = impersonatorId
    ? ((await resolveAdminActors([impersonatorId], INSTANCE_READER)).get(impersonatorId) ??
      unknownActor(impersonatorId))
    : null;
  return reply.code(200).send({ user, impersonated: impersonator !== null, impersonator });
}

export async function getVerifyEmail(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  const { status, account } = await verifyEmailToken(request.params.token);
  // Opened by a browser via the emailed link, so it is sent on to a page
  // instead of being answered with JSON: the panel's for an operator, their
  // storefront's for a customer (#214).
  return reply.redirect(await emailLinkLanding(account, status, request.server.config));
}

/**
 * `GET /auth/config` — what a sign-in screen needs to render itself
 * (M34 T34.4a).
 *
 * Public by nature: it is read BEFORE anybody has authenticated, which is the
 * whole point. That also makes it a fingerprinting surface, so it is
 * rate-limited and carries nothing that identifies the instance beyond what a
 * login screen must show.
 */
export async function getAuthConfig(request: FastifyRequest, reply: FastifyReply) {
  const descriptor = await resolveSignInDescriptor({
    // From the ENVIRONMENT, because that is where the credential is: an
    // instance never given a client id cannot offer Google, however
    // enthusiastically a setting says otherwise.
    googleConfigured: Boolean(request.server.config.GOOGLE_CLIENT_ID),
  });
  // What a new account is asked to accept (#1377), so a sign-in screen can
  // show it before the first attempt rather than after a refusal.
  return reply
    .code(200)
    .send({ ...descriptor, documentsAtRegistration: await documentsAtRegistration() });
}
