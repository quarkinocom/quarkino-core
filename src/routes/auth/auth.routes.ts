import type { FastifyInstance } from "fastify";
import { postStopImpersonation } from "../../controllers/admin/admin-impersonation.controller.js";
import {
  getMe,
  postPasswordLogin,
  getVerifyEmail,
  postGoogleLogin,
  postHandoff,
  postLogout,
  postLogoutAll,
  postOtpRequest,
  postOtpVerify,
  postRefresh,
  postTwoFactorLogin,
  postTwoFactorWebauthnOptions,
} from "../../controllers/auth/auth.controller.js";
import { verifyEmailParamsSchema } from "../../models/user/admin-user.schemas.js";
import {
  googleLoginBodySchema,
  handoffBodySchema,
  messageResponseSchema,
  otpChallengeResponseSchema,
  otpRequestBodySchema,
  otpVerifyBodySchema,
  meResponseSchema,
  passwordLoginBodySchema,
  refreshResponseSchema,
  refreshTokenBodySchema,
  sessionTransportHeadersSchema,
  tokenSessionProps,
  tokenStepUpProps,
  userProfileSchema,
} from "../../models/auth/auth.schemas.js";
import {
  antiAutomationChallengeProps,
  twoFactorChallengeProps,
  twoFactorLoginBodySchema,
  twoFactorLoginResponseSchema,
  webauthnLoginOptionsBodySchema,
  webauthnOptionsResponseSchema,
} from "../../models/security/security.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { OTP_REQUEST_MAX_PER_WINDOW, OTP_REQUEST_WINDOW_MINUTES } from "../../config/constants.js";

const authResultSchema = {
  type: "object",
  properties: {
    user: userProfileSchema,
    isNewUser: { type: "boolean" },
    ...twoFactorChallengeProps,
    ...tokenSessionProps,
    ...tokenStepUpProps,
  },
} as const;

/**
 * The password login answers with one of THREE faces, not two: the session,
 * the second-factor challenge, or the anti-automation challenge — the last of
 * which `authResultSchema` has no reason to carry, because the OTP and 2FA
 * endpoints never raise it.
 *
 * 🔴 It was `additionalProperties: true` with a comment saying the response has
 * "three faces, exactly as the admin login answers" (#922). The admin login
 * ENUMERATES its three; this one enumerated none, so the sentence described a
 * schema that did not exist and the three faces were undocumented everywhere a
 * client would look for them.
 */
const passwordLoginResponseSchema = {
  type: "object",
  properties: { ...authResultSchema.properties, ...antiAutomationChallengeProps },
} as const;

/** A hand-off answers a session or the second-factor challenge; it opens no step-up window. */
const handoffResultSchema = {
  type: "object",
  properties: {
    user: userProfileSchema,
    isNewUser: { type: "boolean" },
    ...twoFactorChallengeProps,
    ...tokenSessionProps,
  },
} as const;

export default function authRoutes(fastify: FastifyInstance) {
  fastify.post(
    "/otp/request",
    {
      schema: {
        tags: ["auth"],
        summary: "Request a one-time login code",
        operationId: "requestOtp",
        description:
          "Sends a verification code to an email address or a phone number, whichever this " +
          "instance sends codes to (`GET /auth/config`), and answers with the challenge to send " +
          "back with it. Rate-limited per identifier and per IP. The answer is the same whether " +
          "or not an account exists. 422 `auth.otp.identifier_not_allowed` for a kind of " +
          "identifier this instance does not send codes to; 429 `auth.otp.too_soon` with " +
          "`details.retryAfterSeconds` before the instance's wait is over; 503 " +
          "`auth.otp.channel_unavailable` where a text message has no gateway to go through.",
        body: otpRequestBodySchema,
        response: {
          200: otpChallengeResponseSchema,
          400: errorRef,
          422: errorRef,
          429: errorRef,
          503: errorRef,
        },
      },
      config: {
        abuseActions: ["auth.otp_request"],
        // An identifier that is not one, one this door does not take, or one
        // asked for past its own limit (F-260). A sent code is not a failure.
        abuseFailureStatuses: [400, 422, 429],
        // IP-side of the two-layer throttle described in otp-token.repository.ts —
        // the email-side limit is enforced independently inside the service.
        rateLimit: {
          max: OTP_REQUEST_MAX_PER_WINDOW,
          timeWindow: `${OTP_REQUEST_WINDOW_MINUTES} minutes`,
        },
      },
    },
    postOtpRequest,
  );

  fastify.post(
    "/otp/verify",
    {
      schema: {
        tags: ["auth"],
        summary: "Verify a login code and start a session",
        operationId: "verifyOtp",
        description:
          "Verifies the code, named by the `challengeId` the request answered with or by the " +
          "`email` it was sent to. Creates the user on first successful verification where the " +
          "instance lets one be made, then starts the session. An account made by a phone sign-in " +
          "has that phone, verified, and no email. With a `challengeId` each failure has its own " +
          "key: 400 `auth.otp.wrong_code` (with `details.attemptsLeft`, the tries this code " +
          "has left) and `auth.otp.expired`, 429 " +
          "`auth.otp.too_many_attempts`, 422 `auth.otp.code_length`.",
        headers: sessionTransportHeadersSchema,
        body: otpVerifyBodySchema,
        response: {
          200: authResultSchema,
          400: errorRef,
          // A first sign-in where the instance requires another identifier of an account.
          422: errorRef,
          429: errorRef,
        },
      },
      config: {
        abuseActions: ["auth.otp_verify", "auth.sign_in"],
        // A generous IP-based ceiling — the real brute-force protection
        // against guessing a code is the per-token `attempts` counter
        // enforced in otp.service.ts, not this.
        rateLimit: { max: 10, timeWindow: "10 minutes" },
      },
    },
    postOtpVerify,
  );

  fastify.post<{ Body: { challengeToken: string; code: string } }>(
    "/2fa",
    {
      schema: {
        tags: ["auth"],
        summary: "Complete a two-step login by redeeming a 2FA challenge",
        operationId: "completeTwoFactorLogin",
        description:
          "Second step of login for 2FA-enrolled accounts (admin or customer). Exchanges the " +
          "short-lived challenge token from the first step plus a TOTP or recovery code for a " +
          "session (sets the auth cookies). A single generic 401 covers every failure.",
        headers: sessionTransportHeadersSchema,
        body: twoFactorLoginBodySchema,
        response: {
          200: twoFactorLoginResponseSchema,
          400: errorRef,
          401: errorRef,
          429: errorRef,
        },
      },
      config: {
        abuseActions: ["auth.sign_in"],
        // Same ceiling as the first-factor endpoints — the challenge itself
        // expires in 5 minutes and the per-account soft lockout applies too.
        rateLimit: { max: 10, timeWindow: "10 minutes" },
      },
    },
    postTwoFactorLogin,
  );

  fastify.post<{ Body: { challengeToken: string } }>(
    "/2fa/webauthn/options",
    {
      schema: {
        tags: ["auth"],
        summary: "Get WebAuthn assertion options for a two-step login",
        operationId: "beginTwoFactorWebauthn",
        description:
          "Given a first-step 2FA challenge for a passkey-enrolled account, returns the assertion " +
          "options plus a short-lived token; submit the signed assertion back to POST /auth/2fa.",
        body: webauthnLoginOptionsBodySchema,
        response: {
          200: webauthnOptionsResponseSchema,
          400: errorRef,
          401: errorRef,
          429: errorRef,
        },
      },
      config: { rateLimit: { max: 10, timeWindow: "10 minutes" }, abuseActions: ["auth.sign_in"] },
    },
    postTwoFactorWebauthnOptions,
  );

  fastify.post(
    "/google",
    {
      schema: {
        tags: ["auth"],
        summary: "Sign in with Google",
        operationId: "signInWithGoogle",
        description:
          "Verifies a Google ID token, resolves (or creates) the matching user, and sets the " +
          "session cookies. No duplicate users are created across the OTP and Google paths.",
        headers: sessionTransportHeadersSchema,
        body: googleLoginBodySchema,
        response: {
          200: authResultSchema,
          400: errorRef,
          401: errorRef,
          // A first sign-in where the instance requires another identifier of an account.
          422: errorRef,
        },
      },
      config: {
        abuseActions: ["auth.sign_in"],
        // No brute-forceable secret is involved here (the token is signed
        // by Google and verified cryptographically), so this is a generous
        // abuse ceiling rather than a tight security control like the OTP limits.
        rateLimit: { max: 20, timeWindow: "10 minutes" },
      },
    },
    postGoogleLogin,
  );

  fastify.post<{ Body: { code: string } }>(
    "/handoff",
    {
      schema: {
        tags: ["auth"],
        summary: "Exchange a hand-off code for a session",
        operationId: "exchangeSessionHandoff",
        description:
          "Exchanges the single-use code a link carried (a link a module sent the person in a " +
          "messenger, for one) for a session of that person, by cookie or by token as the client " +
          "asks. A code is good for one exchange and for about two minutes. 401 " +
          "`auth.handoff_invalid` for a code that is spent, expired or unknown, and for an " +
          "account that may not sign in: one answer for all four. An account with a second " +
          "factor is answered the two-factor challenge and no session, as at every sign-in.",
        "x-stability": "experimental",
        headers: sessionTransportHeadersSchema,
        body: handoffBodySchema,
        response: {
          200: handoffResultSchema,
          400: errorRef,
          401: errorRef,
          429: errorRef,
        },
      },
      config: {
        // The ceiling of the other sign-in doors. A code is 48 random bytes, so
        // this bounds abuse of the door, not a search for a code.
        rateLimit: { max: 10, timeWindow: "10 minutes" },
      },
    },
    postHandoff,
  );

  fastify.post<{ Body: { identifier: string; password: string } }>(
    "/password",
    {
      config: {
        abuseActions: ["auth.sign_in"],
        // The same shape of ceiling the OTP request carries: a credential
        // endpoint is the one worth spraying.
        rateLimit: { max: 10, timeWindow: "10 minutes" },
      },
      schema: {
        tags: ["auth"],
        summary: "Sign in with a password",
        operationId: "signInWithPassword",
        description:
          "OFF by default — the method has to be enabled before this answers, and it is refused " +
          "AT the endpoint rather than merely omitted from `GET /auth/config`. Accepts whichever " +
          "identifiers this site enables. Goes through the same lockout, anti-automation gate, " +
          "enumeration-blunting and second-factor composition as the admin sign-in: a customer " +
          "account is not a less important account. Every failure answers identically — an " +
          "unknown identifier, a wrong password and a locked-out attempt are one response.",
        headers: sessionTransportHeadersSchema,
        body: passwordLoginBodySchema,
        response: {
          // One 200 shape with three faces, exactly as the admin login answers:
          // the session, the second-factor challenge, or the anti-automation
          // challenge. `fast-json-stringify` serialises only the keys present.
          200: passwordLoginResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          429: errorRef,
          // A risk challenge whose code could not be sent (F-276).
          503: errorRef,
        },
      },
    },
    postPasswordLogin,
  );

  fastify.post(
    "/refresh",
    {
      schema: {
        tags: ["auth"],
        summary: "Rotate the session using the refresh cookie",
        operationId: "refreshSession",
        description:
          "Issues a fresh access + refresh token pair from the `refresh_token` cookie (rotation " +
          "with theft detection). Returns 401 if the refresh token is missing, expired, or revoked. " +
          "Under token transport (`X-Session-Transport: token`) the refresh token is in the body " +
          "and the new pair is in the answer; a refresh token is honoured only on the transport " +
          "its session was opened on.",
        headers: sessionTransportHeadersSchema,
        body: refreshTokenBodySchema,
        response: { 200: refreshResponseSchema, 400: errorRef, 401: errorRef },
      },
      config: {
        // F-002: the refresh token cannot be verified at the abuse gate.
        abuseSessionRenewal: true,
        // A moderate ceiling above legitimate refresh cadence (access token
        // TTL is 15m, so a few per 10 minutes even across tabs) — bounds abuse
        // without the tight security limits the OTP endpoints need.
        rateLimit: { max: 60, timeWindow: "10 minutes" },
      },
    },
    postRefresh,
  );

  fastify.post(
    "/logout",
    {
      schema: {
        tags: ["auth"],
        summary: "Log out of the current session",
        operationId: "signOut",
        description:
          "Revokes the current refresh token and clears the auth cookies. Under token transport " +
          "(`X-Session-Transport: token`) the refresh token is in the body and no cookie is " +
          "touched. A token that is unknown or already revoked is still a 200.",
        headers: sessionTransportHeadersSchema,
        body: refreshTokenBodySchema,
        response: { 200: messageResponseSchema, 400: errorRef },
      },
    },
    postLogout,
  );

  fastify.post(
    "/logout-all",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["auth"],
        summary: "Log out of all devices",
        operationId: "signOutEverywhere",
        description: "Revokes every refresh token for the authenticated user.",
        security: [{ cookieAuth: [] }],
        response: { 200: messageResponseSchema, 401: errorRef },
      },
    },
    postLogoutAll,
  );

  fastify.get(
    "/me",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["auth"],
        summary: "Get the authenticated user's profile",
        operationId: "getCurrentUser",
        security: [{ cookieAuth: [] }],
        response: { 200: meResponseSchema, 401: errorRef },
      },
    },
    getMe,
  );

  fastify.get<{ Params: { token: string } }>(
    "/verify-email/:token",
    {
      schema: {
        tags: ["auth"],
        summary:
          "Follow an emailed address link (redirects to a page of the panel or the storefront)",
        operationId: "verifyEmail",
        description:
          "Opened from the emailed link. Processes the single-use token and 302-redirects to a page " +
          "that says what happened. The account the link belongs to decides which: an operator's is " +
          "`{ADMIN_APP_URL}/account?emailStatus=…`, the panel's account page, when that is configured, " +
          "and anybody else's " +
          "`{storefront}/email-verified?status=verified|changed|unavailable|invalid|expired`, on the storefront of the one " +
          "organisation they belong to or of the instance. A token nobody holds goes to the instance's " +
          "storefront. The request cannot choose. Both carry the same values: " +
          "`verified` an address confirmed, `changed` the account now signs in with its new address, " +
          "`unavailable` the address asked for was taken in the meantime, `invalid` the link is not " +
          "one (or was already used), `expired` the link ran out.",
        params: verifyEmailParamsSchema,
      },
    },
    getVerifyEmail,
  );

  fastify.post(
    "/impersonate/stop",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["auth"],
        summary: "End a support session and return the operator to their own",
        operationId: "stopImpersonation",
        description:
          "Ends every support session the responsible operator is running and hands them back " +
          "their own, using the refresh cookie the visit never touched. Not on /admin, because an " +
          "impersonated session cannot reach it — the way out cannot live behind the door it is " +
          "locked out of.",
        security: [{ cookieAuth: [] }],
        response: { 200: messageResponseSchema, 401: errorRef, 409: errorRef },
      },
    },
    postStopImpersonation,
  );
}
