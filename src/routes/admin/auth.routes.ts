import type { FastifyInstance } from "fastify";
import {
  getAdminMe,
  patchAdminMe,
  postAdminLogin,
  postAdminLogout,
  postAdminPasswordResetComplete,
  postAdminPasswordResetRequest,
} from "../../controllers/auth/admin-auth.controller.js";
import type {
  AdminLoginBody,
  AdminPasswordResetCompleteBody,
  AdminPasswordResetRequestBody,
  UpdateAdminCredentialsBody,
} from "../../models/admin/admin.types.js";
import {
  adminLoginBodySchema,
  adminLoginResponseSchema,
  adminPasswordResetCompleteBodySchema,
  adminPasswordResetRequestBodySchema,
  adminProfileResponseSchema,
  updateAdminCredentialsBodySchema,
} from "../../models/admin/admin.schemas.js";
import { messageResponseSchema } from "../../models/auth/auth.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

export default function adminAuthRoutes(fastify: FastifyInstance) {
  fastify.post<{ Body: AdminLoginBody }>(
    "/login",
    {
      schema: {
        tags: ["admin"],
        summary: "Admin password login",
        operationId: "signInAdmin",
        description:
          "Authenticates a back-office admin with email + password (argon2id) and sets the session " +
          "cookies. Returns a single generic error for any failure, so admin emails can't be enumerated.",
        body: adminLoginBodySchema,
        response: {
          200: adminLoginResponseSchema,
          400: errorRef,
          401: errorRef,
          429: errorRef,
          503: errorRef,
        },
      },
      config: {
        abuseActions: ["auth.sign_in"],
        // Tight ceiling — password login is the one brute-forceable secret on
        // the admin surface, so it mirrors the OTP-verify limit.
        rateLimit: { max: 10, timeWindow: "10 minutes" },
      },
    },
    postAdminLogin,
  );

  fastify.post<{ Body: AdminPasswordResetRequestBody }>(
    "/password-reset",
    {
      schema: {
        tags: ["admin"],
        summary: "Request an administrator password reset link",
        operationId: "requestAdminPasswordReset",
        description:
          "Emails a single-use, 30-minute link to the address IF it belongs to a live " +
          "administrator. Answers identically either way — same status, same body — so it is not " +
          "a directory of the instance's administrators. A second request for the same address " +
          "inside a short cooldown is accepted and silently sends nothing.",
        body: adminPasswordResetRequestBodySchema,
        response: { 200: messageResponseSchema, 400: errorRef, 429: errorRef },
      },
      config: {
        abuseActions: ["auth.password_reset"],
        // Bespoke, and stricter than any tier: this is an unauthenticated
        // endpoint that SENDS MAIL. The number is the ceiling a client can read
        // off `x-ratelimit-limit`, and it is per IP — the per-ADDRESS floor is
        // enforced inside the service, where refusing cannot be observed.
        rateLimit: { max: 5, timeWindow: "10 minutes" },
      },
    },
    postAdminPasswordResetRequest,
  );

  fastify.post<{ Body: AdminPasswordResetCompleteBody }>(
    "/password-reset/complete",
    {
      schema: {
        tags: ["admin"],
        summary: "Set a new administrator password from a reset link",
        operationId: "completeAdminPasswordReset",
        description:
          "Spends the link and sets the password, then ends EVERY session the account has. One " +
          "generic 400 for a token that is unknown, expired or already spent — they are the same " +
          "answer on purpose. The password goes through the same policy as a signed-in change.",
        body: adminPasswordResetCompleteBodySchema,
        // 422 is the PASSWORD POLICY refusing a well-formed password (breached,
        // too short for the configured floor, recently reused); 400 is the token
        // being unknown, expired or already spent. Two different refusals with
        // two different fixes, so they are two different codes.
        response: {
          200: messageResponseSchema,
          400: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
      config: {
        abuseActions: ["auth.password_reset"],
        // A token that is not one (F-260). A password the policy refuses is not.
        abuseFailureStatuses: [400],
        // Stricter still. A token is a 256-bit secret so there is nothing to
        // guess, but an unauthenticated endpoint that runs argon2 is a cheap way
        // to spend the instance's CPU.
        rateLimit: { max: 10, timeWindow: "10 minutes" },
      },
    },
    postAdminPasswordResetComplete,
  );

  fastify.post(
    "/logout",
    {
      // Optional: a sign-out with no valid token still clears the cookies, and
      // one with a token ends the session the token names (#1298).
      onRequest: fastify.authenticateOptional,
      schema: {
        tags: ["admin"],
        summary: "Admin logout",
        operationId: "signOutAdmin",
        description: "Ends the session the request is made from and clears the auth cookies.",
        response: { 200: messageResponseSchema },
      },
    },
    postAdminLogout,
  );

  fastify.get(
    "/me",
    {
      onRequest: fastify.authenticateAdmin,
      schema: {
        tags: ["admin"],
        summary: "Get the authenticated admin",
        operationId: "getAdminAccount",
        security: [{ cookieAuth: [] }],
        response: { 200: adminProfileResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getAdminMe,
  );

  fastify.patch<{ Body: UpdateAdminCredentialsBody }>(
    "/me",
    {
      onRequest: fastify.authenticateAdmin,
      schema: {
        tags: ["admin"],
        summary: "Change the admin's own email, password, and/or panel language",
        operationId: "updateAdminAccount",
        description:
          "Updates the admin's login email and/or password and/or `panelLocale` (M27). Changing " +
          "the password requires the current password. Changing the **email** requires the current " +
          "password or a live step-up (403 `STEP_UP_REQUIRED` when neither is present) — it is the " +
          "login identity. `panelLocale` alone requires neither. Email must be unique across all " +
          "accounts — an address another account already holds is a **409** (#977's census). A " +
          "`panelLocale` must be an enabled locale (422 otherwise); null clears it.",
        security: [{ cookieAuth: [] }],
        body: updateAdminCredentialsBodySchema,
        response: {
          200: adminProfileResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchAdminMe,
  );
}
