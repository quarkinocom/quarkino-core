import { DEFAULT_PASSWORD_MIN_LENGTH } from "../../services/settings/auth-settings.js";
import {
  antiAutomationChallengeProps,
  twoFactorChallengeProps,
  twoFactorStatusSchema,
} from "../security/security.schemas.js";
import { CAPABILITIES } from "../../services/authz/capabilities.js";
import { namedSchema } from "../named-schema.js";

export const adminLoginBodySchema = {
  type: "object",
  required: ["email", "password"],
  properties: {
    email: { type: "string", format: "email", examples: ["admin@example.com"] },
    password: { type: "string", minLength: 1, examples: ["correct horse battery staple"] },
    // Anti-automation (T20.12) — supplied only when retrying after a challenge.
    powPrefix: { type: "string" },
    powSolution: { type: "string" },
    captchaToken: { type: "string" },
  },
  additionalProperties: false,
} as const;

export const adminProfileSchema = namedSchema("AdminProfile", {
  type: "object",
  properties: {
    id: { type: "string", examples: ["clx1a2b3c4d5e6f7g8h9"] },
    email: { type: ["string", "null"], examples: ["admin@example.com"] },
    firstName: { type: ["string", "null"], examples: ["Ops"] },
    lastName: { type: ["string", "null"], examples: ["Team"] },
    role: { type: "string", enum: ["CUSTOMER", "ADMIN"], examples: ["ADMIN"] },
    // M26 — the capability tier + resolved capabilities, advisory for the panel
    // to show/hide UI (the backend stays the enforcer).
    roles: { type: "array", maxItems: 50, items: { type: "string" } },
    capabilities: {
      type: "array",
      items: { type: "string", enum: [...CAPABILITIES] },
      examples: [["content:manage", "users:manage"]],
    },
    isDeveloper: { type: "boolean", examples: [false] },
    // M27 T27.10 — the two locale identities + the negotiated response locale.
    preferredLocale: { type: "string", examples: ["en"] },
    panelLocale: { type: ["string", "null"], examples: ["fa"] },
    effectiveLocale: { type: "string", examples: ["fa"] },
    direction: { type: "string", enum: ["ltr", "rtl"], examples: ["rtl"] },
    twoFactor: twoFactorStatusSchema,
    passwordChangeRequired: {
      type: "boolean",
      description:
        "The password was set by somebody else (generated at install, or given by the " +
        "administrator who promoted this account). Until it is changed with " +
        "`PATCH /admin/auth/me`, every other admin route answers 403 `PASSWORD_CHANGE_REQUIRED`.",
      examples: [false],
    },
    pendingEmail: {
      type: ["string", "null"],
      description:
        "A login address asked for with `PATCH /admin/auth/me` and not yet confirmed. `email` stays " +
        "the address until the link sent to this one is followed. Null when there is none, " +
        "including when the request has lapsed.",
      examples: [null],
    },
    pendingEmailExpiresAt: { type: ["string", "null"], format: "date-time", examples: [null] },
  },
} as const);

/**
 * Self-service credential change. `newPassword` requires `currentPassword`
 * (enforced in the service). An 8-char floor is a pragmatic minimum for a
 * human-chosen admin password.
 */
export const updateAdminCredentialsBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    email: { type: "string", format: "email", examples: ["new-admin@example.com"] },
    currentPassword: { type: "string", minLength: 1 },
    // ONE definition, shared with the sign-in descriptor (M34 T34.4a AC5): the
    // rules a client is told about must be the rules the server enforces, and a
    // second literal here is how a policy starts lying.
    newPassword: {
      type: "string",
      minLength: DEFAULT_PASSWORD_MIN_LENGTH,
      examples: ["a-fresh-strong-passphrase"],
    },
    // Admin panel language (M27 T27.10). A BCP-47-ish code sets it (validated
    // against the enabled locales in the service, 422 otherwise); null clears it.
    panelLocale: {
      type: ["string", "null"],
      pattern: "^[a-z]{2}(-[A-Z]{2})?$",
      examples: ["fa"],
    },
  },
  additionalProperties: false,
  // Require currentPassword whenever a newPassword is supplied (draft-07
  // property dependency — Fastify's ajv runs in draft-07 mode).
  dependencies: { newPassword: ["currentPassword"] },
} as const;

/**
 * "I cannot sign in" — the only unauthenticated write on the admin surface
 * (#803). One property, and `additionalProperties: false`, so the request
 * carries nothing that could steer what it does.
 */
export const adminPasswordResetRequestBodySchema = {
  type: "object",
  required: ["email"],
  properties: {
    email: { type: "string", format: "email", examples: ["admin@example.com"] },
  },
  additionalProperties: false,
} as const;

/**
 * Spending the link. The password floor is the SAME constant the signed-in
 * change uses — a second literal here is how a policy starts lying (T34.4a AC5).
 */
export const adminPasswordResetCompleteBodySchema = {
  type: "object",
  required: ["token", "password"],
  properties: {
    // 64 base64url characters as minted; the ceiling is slack for a link that
    // travelled through a mail client, never an invitation to send more.
    token: { type: "string", minLength: 1, maxLength: 256 },
    password: {
      type: "string",
      minLength: DEFAULT_PASSWORD_MIN_LENGTH,
      // The transport ceiling, matching `POST /auth/password`. The POLICY's
      // `maxLength` is the enforcement and is configurable; this is the bound
      // that stops an unauthenticated caller handing argon2 a megabyte.
      maxLength: 512,
      examples: ["a-fresh-strong-passphrase"],
    },
  },
  additionalProperties: false,
} as const;

export const adminProfileResponseSchema = {
  type: "object",
  properties: { admin: adminProfileSchema },
} as const;

/**
 * The login response: either `{ admin }` (session established) or the 2FA
 * `{ twoFactorRequired, challengeToken }` challenge. Both shapes are allowed;
 * fast-json-stringify serializes only the properties actually present.
 */
export const adminLoginResponseSchema = {
  type: "object",
  properties: {
    admin: adminProfileSchema,
    ...twoFactorChallengeProps,
    // Anti-automation challenge (T20.12): solve then retry the login.
    ...antiAutomationChallengeProps,
  },
} as const;
