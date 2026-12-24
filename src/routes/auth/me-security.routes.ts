import type { FastifyInstance } from "fastify";
import {
  deleteOwnPassword,
  deleteSession,
  deleteTrustedDevice,
  deleteWebauthnCredential,
  getAccountSecurity,
  getLoginHistory,
  getSecurityActivity,
  getSessions,
  getTrustedDevices,
  getTwoFactor,
  getWebauthnCredentials,
  postRegenerateRecoveryCodes,
  postRevokeAllTrustedDevices,
  postRevokeOtherSessions,
  postStepUp,
  postStepUpOptions,
  postStepUpPhoneCode,
  type StepUpBody,
  postTwoFactorDisable,
  postTwoFactorEnable,
  postTwoFactorSetup,
  postWebauthnRegisterOptions,
  postWebauthnRegisterVerify,
  putOwnPassword,
} from "../../controllers/auth/account-security.controller.js";
import {
  accountSecurityResponseSchema,
  loginAttemptsResponseSchema,
  loginHistoryQuerySchema,
  recoveryCodesResponseSchema,
  revokeOthersResponseSchema,
  sessionsResponseSchema,
  setOwnPasswordBodySchema,
  setOwnPasswordResponseSchema,
  stepUpBodySchema,
  stepUpPhoneCodeResponseSchema,
  stepUpResponseSchema,
  trustedDevicesResponseSchema,
  twoFactorEnableBodySchema,
  twoFactorProofBodySchema,
  twoFactorSetupResponseSchema,
  twoFactorStatusResponseSchema,
  webauthnCredentialResponseSchema,
  webauthnCredentialsResponseSchema,
  webauthnOptionsResponseSchema,
  webauthnRegisterVerifyBodySchema,
} from "../../models/security/security.schemas.js";
import { messageResponseSchema } from "../../models/auth/auth.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import type { TwoFactorProofInput } from "../../services/security/two-factor.service.js";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { listQuerySchema } from "../../models/list.schemas.js";
import { activityResponseSchema } from "../../models/security/security.schemas.js";
import { requireFeature } from "../../plugins/require-feature.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";
import { assertPasswordSignInOffered } from "../../services/auth/customer-password.service.js";

/**
 * Self-service account security. Registered under `/me/security` (see
 * routes/index.ts) behind `fastify.authenticate` — every route acts on the
 * caller's own account only. Generic by design: an admin uses it now, a customer
 * can later (the 2FA policy — T20.5 — decides who's prompted).
 */
export default function meSecurityRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);
  // `two_factor` off stops new enrolment, and only that (M72 T72.9). A factor
  // somebody already has goes on protecting them, and stays theirs to use,
  // replace and remove: a switch that stripped every account's second factor
  // at once is the first switch an attacker with the panel would throw.
  const enrolment = requireFeature("two_factor");

  fastify.get(
    "/2fa",
    {
      schema: {
        tags: ["account-security"],
        summary: "Get the caller's 2FA status",
        operationId: "getMyTwoFactorStatus",
        security: [{ cookieAuth: [] }],
        response: { 200: twoFactorStatusResponseSchema, 401: errorRef },
      },
    },
    getTwoFactor,
  );

  fastify.post(
    "/2fa/setup",
    {
      onRequest: enrolment,
      schema: {
        tags: ["account-security"],
        summary: "Begin 2FA enrolment — returns a new secret + otpauth URI (not yet enabled)",
        operationId: "beginMyTwoFactorSetup",
        security: [{ cookieAuth: [] }],
        response: {
          200: twoFactorSetupResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postTwoFactorSetup,
  );

  fastify.post<{ Body: { code: string } }>(
    "/2fa/enable",
    {
      onRequest: enrolment,
      schema: {
        tags: ["account-security"],
        summary: "Enable 2FA by verifying a code against the pending secret",
        operationId: "enableMyTwoFactor",
        description: "On success returns the one-time recovery codes; store them safely.",
        security: [{ cookieAuth: [] }],
        body: twoFactorEnableBodySchema,
        response: {
          200: recoveryCodesResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postTwoFactorEnable,
  );

  fastify.post<{ Body: TwoFactorProofInput }>(
    "/2fa/recovery-codes/regenerate",
    {
      schema: {
        tags: ["account-security"],
        summary: "Replace the recovery-code set (requires a valid factor)",
        operationId: "regenerateMyRecoveryCodes",
        security: [{ cookieAuth: [] }],
        body: twoFactorProofBodySchema,
        response: { 200: recoveryCodesResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    postRegenerateRecoveryCodes,
  );

  fastify.post<{ Body: TwoFactorProofInput }>(
    "/2fa/disable",
    {
      schema: {
        tags: ["account-security"],
        summary: "Disable 2FA (requires a valid factor)",
        operationId: "disableMyTwoFactor",
        security: [{ cookieAuth: [] }],
        body: twoFactorProofBodySchema,
        response: { 200: messageResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    postTwoFactorDisable,
  );

  fastify.get<{ Querystring: { success?: boolean; page?: number; pageSize?: number } }>(
    "/login-history",
    {
      schema: {
        tags: ["account-security"],
        summary: "The caller's own recent sign-in attempts (successes + failures)",
        operationId: "listMyLoginHistory",
        security: [{ cookieAuth: [] }],
        querystring: loginHistoryQuerySchema,
        response: { 200: loginAttemptsResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    getLoginHistory,
  );

  fastify.get<{ Querystring: PageRequest }>(
    "/activity",
    {
      schema: {
        tags: ["account-security"],
        summary: "What happened to this account: sign-ins, failures and security changes",
        operationId: "listMySecurityActivity",
        description:
          "One feed, merged from the sign-in record and the account changes the audit log holds. " +
          "Labels are localised. Bounded by the same retention setting the prune worker uses, so " +
          "there is one retention policy rather than two. Carries NO email address — not even " +
          "the caller's own.",
        security: [{ cookieAuth: [] }],
        querystring: listQuerySchema,
        response: { 200: activityResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    getSecurityActivity,
  );

  fastify.get<{ Querystring: PageRequest }>(
    "/sessions",
    {
      schema: {
        tags: ["account-security"],
        summary: "The caller's active sessions (devices)",
        operationId: "listMySessions",
        security: [{ cookieAuth: [] }],
        querystring: listQuerySchema,
        response: { 200: sessionsResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    getSessions,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/sessions/:id",
    {
      schema: {
        tags: ["account-security"],
        summary: "Revoke one of the caller's own sessions",
        operationId: "revokeMySession",
        security: [{ cookieAuth: [] }],
        response: { 200: messageResponseSchema, 401: errorRef, 404: errorRef },
      },
    },
    deleteSession,
  );

  fastify.post(
    "/sessions/revoke-others",
    {
      schema: {
        tags: ["account-security"],
        summary: "Revoke every session except the current one",
        operationId: "revokeMyOtherSessions",
        security: [{ cookieAuth: [] }],
        response: { 200: revokeOthersResponseSchema, 401: errorRef },
      },
    },
    postRevokeOtherSessions,
  );

  // --- WebAuthn / passkeys (T20.9) -------------------------------------------

  fastify.post(
    "/webauthn/register/options",
    {
      onRequest: enrolment,
      schema: {
        tags: ["account-security"],
        summary: "Begin passkey enrolment — returns creation options + a challenge token",
        operationId: "beginMyPasskeyRegistration",
        security: [{ cookieAuth: [] }],
        response: {
          200: webauthnOptionsResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postWebauthnRegisterOptions,
  );

  fastify.post<{ Body: { token: string; response: RegistrationResponseJSON; label?: string } }>(
    "/webauthn/register/verify",
    {
      onRequest: enrolment,
      schema: {
        tags: ["account-security"],
        summary: "Finish passkey enrolment by verifying the attestation",
        operationId: "finishMyPasskeyRegistration",
        security: [{ cookieAuth: [] }],
        body: webauthnRegisterVerifyBodySchema,
        response: {
          200: webauthnCredentialResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
        },
      },
    },
    postWebauthnRegisterVerify,
  );

  fastify.get(
    "/webauthn",
    {
      schema: {
        tags: ["account-security"],
        summary: "List the caller's registered passkeys",
        operationId: "listMyPasskeys",
        security: [{ cookieAuth: [] }],
        response: { 200: webauthnCredentialsResponseSchema, 401: errorRef },
      },
    },
    getWebauthnCredentials,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/webauthn/:id",
    {
      schema: {
        tags: ["account-security"],
        summary: "Remove one of the caller's passkeys",
        operationId: "deleteMyPasskey",
        security: [{ cookieAuth: [] }],
        response: { 200: messageResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteWebauthnCredential,
  );

  // --- Trusted devices (T20.10) ----------------------------------------------

  fastify.get<{ Querystring: PageRequest }>(
    "/trusted-devices",
    {
      schema: {
        tags: ["account-security"],
        summary: "List the caller's trusted (remembered) devices",
        operationId: "listMyTrustedDevices",
        security: [{ cookieAuth: [] }],
        querystring: listQuerySchema,
        response: { 200: trustedDevicesResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    getTrustedDevices,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/trusted-devices/:id",
    {
      schema: {
        tags: ["account-security"],
        summary: "Revoke one trusted device (forces 2FA again on it)",
        operationId: "revokeMyTrustedDevice",
        security: [{ cookieAuth: [] }],
        response: { 200: messageResponseSchema, 401: errorRef, 404: errorRef },
      },
    },
    deleteTrustedDevice,
  );

  fastify.post(
    "/trusted-devices/revoke-all",
    {
      schema: {
        tags: ["account-security"],
        summary: "Revoke every trusted device",
        operationId: "revokeAllMyTrustedDevices",
        security: [{ cookieAuth: [] }],
        response: { 200: revokeOthersResponseSchema, 401: errorRef },
      },
    },
    postRevokeAllTrustedDevices,
  );

  // --- Step-up re-auth (T20.11) ----------------------------------------------

  fastify.post(
    "/step-up/options",
    {
      schema: {
        tags: ["account-security"],
        summary: "Get WebAuthn assertion options to step up with a passkey",
        operationId: "beginMyStepUpWebauthn",
        description:
          "Returns the assertion options for the caller's passkeys plus a short-lived token; " +
          "submit the signed assertion to POST /me/security/step-up as `webauthn`. 400 for an " +
          "account with no passkey.",
        security: [{ cookieAuth: [] }],
        response: { 200: webauthnOptionsResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    postStepUpOptions,
  );

  fastify.post(
    "/step-up/phone-code",
    {
      schema: {
        tags: ["account-security"],
        summary: "Send a step-up code to the account's own phone",
        operationId: "sendMyStepUpPhoneCode",
        description:
          "For a customer account with no password and no second step: sends a code to the " +
          "account's verified login phone, to submit to POST /me/security/step-up as " +
          "`phoneCode`. 400 `security.step_up_phone_not_offered` for an account with a password " +
          "or a second step, `security.step_up_nothing_to_prove` with no verified phone, " +
          "`security.step_up_phone_changed_recently` within " +
          "`security_step_up_phone_cooldown_hours` of the number being verified (the number the " +
          "account was made with has no window); 429 " +
          "`security.step_up_phone_code_too_often` past three in fifteen minutes; 503 " +
          "`security.step_up_phone_unavailable` where no text can reach the number.",
        security: [{ cookieAuth: [] }],
        response: {
          200: stepUpPhoneCodeResponseSchema,
          400: errorRef,
          401: errorRef,
          429: errorRef,
          503: errorRef,
        },
      },
      config: { rateLimit: { max: 10, timeWindow: "10 minutes" } },
    },
    postStepUpPhoneCode,
  );

  fastify.post<{ Body: StepUpBody }>(
    "/step-up",
    {
      schema: {
        tags: ["account-security"],
        summary: "Re-authenticate to unlock sensitive actions (step-up)",
        operationId: "stepUpMySession",
        description:
          "Proves a recent factor (a TOTP/recovery code or a passkey assertion for 2FA users, or the password for a " +
          "non-2FA admin) and sets a short-lived step-up cookie the admin write-surface guard honors. A customer " +
          "with no password and no second step proves `phoneCode`, sent by POST /me/security/step-up/phone-code: " +
          "400 `security.step_up_phone_code_required` without one, `security.step_up_phone_code_invalid` " +
          "(with `details.attemptsLeft`) or `security.step_up_phone_code_expired`.",
        security: [{ cookieAuth: [] }],
        body: stepUpBodySchema,
        response: { 200: stepUpResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    postStepUp,
  );

  // --- A customer's own password (M81 T81.14) --------------------------------

  // 404 where the instance does not offer password sign-in, as a feature that
  // is off answers: a password nobody can sign in with is not a thing to set.
  // A route's `onRequest` runs after the group's, so nobody signed in is 401
  // before this is asked.
  const passwordOffered = async (): Promise<void> => assertPasswordSignInOffered();

  fastify.get(
    "/",
    {
      schema: {
        tags: ["account-security"],
        summary: "What the caller's account is protected by",
        operationId: "getMyAccountSecurity",
        description:
          "`hasPassword`: whether the account has a password. Answered on every instance, " +
          "whether or not it offers password sign-in (`GET /auth/config` says that).",
        "x-stability": "experimental",
        security: [{ cookieAuth: [] }],
        response: { 200: accountSecurityResponseSchema, 401: errorRef },
      },
    },
    getAccountSecurity,
  );

  fastify.put<{ Body: { newPassword: string; currentPassword?: string } }>(
    "/password",
    {
      onRequest: passwordOffered,
      config: {
        // The ceiling of the sign-in door, for the same guess: this route
        // compares a password too.
        rateLimit: { max: 10, timeWindow: "10 minutes" },
      },
      schema: {
        tags: ["account-security"],
        summary: "Set the caller's password, or replace it",
        operationId: "setMyPassword",
        description:
          "For a customer's account, where the instance offers password sign-in (404 " +
          "`auth.password_sign_in_is_not_offered` otherwise). An account that HAS a password " +
          "proves it with `currentPassword`: 422 `auth.current_password_required` without it, " +
          "401 `auth.current_password_incorrect` where it is wrong, counted and locked out as a " +
          "failed sign-in is. An account that has NONE needs a recent re-authentication " +
          "instead: 403 `STEP_UP_REQUIRED` without one, which a sign-in by a code opens. The " +
          "new password is held to the instance's policy (422 with the rule's key). Every OTHER " +
          "session of the account is ended, and the account is told. An operator's password is " +
          "not changed here: 403 `auth.operator_password_is_changed_in_the_panel`.",
        "x-stability": "experimental",
        security: [{ cookieAuth: [] }],
        body: setOwnPasswordBodySchema,
        response: {
          200: setOwnPasswordResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    putOwnPassword,
  );

  fastify.delete(
    "/password",
    {
      onRequest: passwordOffered,
      preHandler: buildFreshStepUpGuard(fastify),
      schema: {
        tags: ["account-security"],
        summary: "Remove the caller's password: back to sign-in codes only",
        operationId: "removeMyPassword",
        description:
          "Behind a recent re-authentication (403 `STEP_UP_REQUIRED`). 409 " +
          "`auth.password_is_the_only_way_in` where a sign-in code could not reach the account: " +
          "the instance does not sign people in by code, or the account has no address or " +
          "number a code is sent to. An account with no password answers as after a removal. " +
          "Other sessions are not ended. 404 and the operator's 403 as on the write.",
        "x-stability": "experimental",
        security: [{ cookieAuth: [] }],
        response: {
          200: accountSecurityResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteOwnPassword,
  );
}
