/**
 * OpenAPI/JSON-Schema for the M20 account-security surface. Admin-wide reads
 * live under `/admin/security` (`audit:read`); self-service under `/me/security`.
 * All responses are `private`.
 */
import { actorSchema, openResponse } from "../common.schemas.js";
import { paginationMetaProperties } from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";
import { tokenSessionProps, tokenStepUpProps } from "../auth/auth.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";

/** What the login attempts list can be sorted and bounded by (#544 T544.4). */
export const loginAttemptListContract = defineListContract({
  model: "LoginAttempt",
  sortable: { createdAt: "createdAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

/**
 * The account's 2FA posture, surfaced (never enforced server-side) on `/me`-style
 * and login responses so the frontend can force / offer / ignore enrolment.
 */
export const twoFactorStatusSchema = {
  type: "object",
  required: ["enabled", "policy"],
  properties: {
    enabled: { type: "boolean", examples: [false] },
    hasPasskey: {
      type: "boolean",
      description:
        "Whether at least one passkey is enrolled, so a client knows when a passkey step-up " +
        "can be offered. `enabled` is true for a TOTP or a passkey.",
      examples: [false],
    },
    policy: { type: "string", enum: ["off", "optional", "required"], examples: ["optional"] },
  },
} as const;

const loginAttemptSchema = {
  type: "object",
  required: ["email", "success", "method", "context", "at"],
  properties: {
    email: { type: "string" },
    success: { type: "boolean" },
    failureReason: { type: ["string", "null"] },
    method: { type: "string" },
    context: { type: "string" },
    ipAddress: { type: ["string", "null"] },
    userAgent: { type: ["string", "null"] },
    /**
     * Which suspicion signals fired for this attempt (M64 T64.4 AC 9).
     *
     * On the operator's log because "why was this challenged" is asked of THIS
     * screen first, and answering it from a column beats answering it from a
     * reading of the evaluator. Empty means one of two things — evaluated and
     * ordinary, or not evaluated because the context's level is `OFF` — and the
     * level is what tells them apart.
     */
    signals: { type: "array", items: { type: "string" }, maxItems: 16 },
    at: { type: "string", format: "date-time" },
  },
} as const;

export const loginAttemptsQuerySchema = {
  type: "object",
  properties: {
    ...loginAttemptListContract.queryProperties,
    email: { type: "string", description: "Filter by the attempted email (case-insensitive)." },
    success: { type: "boolean", description: "Filter to successes (true) or failures (false)." },
    context: {
      type: "string",
      enum: ["admin", "customer"],
      description: "Filter by sign-in surface.",
    },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

export const loginAttemptsResponseSchema = {
  type: "object",
  required: ["items", "page", "pageSize", "total"],
  properties: {
    items: { type: "array", items: loginAttemptSchema },
    page: { type: "integer" },
    pageSize: { type: "integer" },
    total: { type: "integer" },
  },
} as const;

// --- Self-service 2FA (T20.6) ------------------------------------------------

/** POST /me/security/2fa/setup — the enrolment secret + provisioning URI. */
export const twoFactorSetupResponseSchema = {
  type: "object",
  required: ["secret", "otpauthUri"],
  properties: {
    secret: { type: "string", examples: ["JBSWY3DPEHPK3PXP"] },
    otpauthUri: {
      type: "string",
      examples: ["otpauth://totp/Quarkino%20Demo:vip@example.com?secret=..."],
    },
  },
} as const;

/** POST /me/security/2fa/enable — verify the pending secret with a live code. */
export const twoFactorEnableBodySchema = {
  type: "object",
  required: ["code"],
  properties: { code: { type: "string", minLength: 1, examples: ["123456"] } },
  additionalProperties: false,
} as const;

/** The one-time recovery-code set returned on enable / regenerate. */
export const recoveryCodesResponseSchema = {
  type: "object",
  required: ["recoveryCodes"],
  properties: {
    recoveryCodes: {
      type: "array",
      items: { type: "string" },
      examples: [["abcde-fghjk", "23456-7pqrs"]],
    },
  },
} as const;

/** GET /me/security/2fa — read-only status (never the secret). */
export const twoFactorStatusResponseSchema = {
  type: "object",
  required: ["enabled", "enabledAt", "recoveryCodesRemaining", "hasSecondFactor", "passkeys"],
  properties: {
    /**
     * TOTP only, and unchanged (#857). `enabledAt` and `recoveryCodesRemaining`
     * are TOTP facts and only make sense beside a TOTP flag.
     */
    enabled: { type: "boolean", description: "Whether TOTP is enrolled on this account." },
    enabledAt: { type: ["string", "null"], format: "date-time" },
    recoveryCodesRemaining: { type: "integer" },
    /**
     * Whether ANY second factor stands in front of this account — what the login
     * flow asks, and what a panel means by "is this account protected".
     */
    hasSecondFactor: {
      type: "boolean",
      description:
        "Whether a second factor of any kind is enrolled: TOTP or at least one passkey. " +
        "`enabled` answers only for TOTP, which is why an account with a passkey and no TOTP " +
        "is challenged at sign-in while `enabled` is false.",
    },
    passkeys: {
      type: "object",
      required: ["count"],
      properties: { count: { type: "integer" } },
    },
  },
} as const;

/**
 * Proof body for a sensitive 2FA change (regenerate / disable): a current TOTP
 * or an unused recovery code, plus the password when the account has one.
 */
export const twoFactorProofBodySchema = {
  type: "object",
  required: ["code"],
  properties: {
    code: { type: "string", minLength: 1, examples: ["123456"] },
    password: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
} as const;

// --- Two-step login (T20.7) --------------------------------------------------

/**
 * Properties a first-factor login response carries when the account has 2FA —
 * merge these into that endpoint's response schema so it can return either a
 * session payload or the challenge.
 */
export const twoFactorChallengeProps = {
  twoFactorRequired: { type: "boolean", examples: [true] },
  challengeToken: { type: "string", description: "Short-lived token to redeem at POST /auth/2fa." },
} as const;

/**
 * The OTHER face a first-factor login can answer with — the anti-automation
 * challenge (T20.12): solve it, then retry the same login.
 *
 * Declared once here because THREE login endpoints can raise it and each
 * described it differently: the admin login enumerated it inline, and the
 * customer password login declared an open root instead of enumerating
 * anything (#922). `AntiAutomationChallenge` in
 * `services/security/anti-automation.service.ts` is the source of this shape;
 * `challengeRequired` is always present on this face, and exactly one of
 * `powChallenge` / `captcha` accompanies it depending on what is configured.
 */
export const antiAutomationChallengeProps = {
  challengeRequired: { type: "boolean", examples: [true] },
  powChallenge: {
    type: "object",
    properties: { prefix: { type: "string" }, difficulty: { type: "integer" } },
  },
  captcha: { type: "object", properties: { provider: { type: "string" } } },
} as const;

// A WebAuthn options/response object is defined by the browser/library — passed
// through verbatim, so it's an open object here, and says so (#1096).
const passthroughObject = openResponse(
  "a WebAuthn options or credential object, as the W3C Web Authentication JSON " +
    "serialisation defines it — passed between the browser and the library verbatim",
);

/** POST /auth/2fa — redeem a challenge with a second factor (code OR webauthn). */
export const twoFactorLoginBodySchema = {
  type: "object",
  required: ["challengeToken"],
  properties: {
    challengeToken: { type: "string", minLength: 1 },
    code: { type: "string", minLength: 1, description: "A TOTP code or an unused recovery code." },
    webauthn: {
      type: "object",
      required: ["authToken", "response"],
      properties: { authToken: { type: "string" }, response: passthroughObject },
      additionalProperties: false,
    },
    rememberDevice: {
      type: "boolean",
      description: "Remember this browser to skip 2FA for a while.",
    },
  },
  additionalProperties: false,
} as const;

export const twoFactorLoginResponseSchema = {
  type: "object",
  required: ["authenticated"],
  properties: {
    authenticated: { type: "boolean", examples: [true] },
    ...tokenSessionProps,
    ...tokenStepUpProps,
  },
} as const;

// --- Login history + sessions (T20.8) ----------------------------------------

/** GET /me/security/login-history — the caller's own attempts (page/pageSize). */
export const loginHistoryQuerySchema = {
  type: "object",
  properties: {
    ...loginAttemptListContract.queryProperties,
    success: { type: "boolean", description: "Filter to successes (true) or failures (false)." },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

const sessionSchema = {
  type: "object",
  required: ["id", "createdAt", "current", "kind"],
  properties: {
    id: { type: "string" },
    ipAddress: { type: ["string", "null"] },
    userAgent: { type: ["string", "null"] },
    /** How the session's tokens travel (M80 T80.11). Null for a support visit, which is neither. */
    transport: { type: ["string", "null"], enum: ["cookie", "token", null] },
    /** What the client called its device, when it said. Its own word. */
    deviceId: { type: ["string", "null"] },
    createdAt: { type: "string", format: "date-time" },
    current: { type: "boolean" },
    /**
     * ALWAYS present, on an ordinary session too (M34 T34.2a). A client that
     * inferred "not support" from a missing field would render a support visit
     * as somebody's phone the day the field slipped.
     */
    kind: { type: "string", enum: ["device", "support"] },
    /** The operator, when this is a support visit — the closed actor shape (#545). */
    supportOperator: actorSchema,
    /** When a support visit ends on its own. Null for a device session. */
    expiresAt: { type: ["string", "null"], format: "date-time" },
  },
} as const;

export const sessionsResponseSchema = {
  type: "object",
  required: ["sessions", "total", "page", "pageSize"],
  properties: { sessions: { type: "array", items: sessionSchema }, ...paginationMetaProperties },
} as const;

/**
 * `GET /admin/users/:id/sessions` — the same directory, read by an operator
 * (M34 T34.2a).
 *
 * Carries the SUBJECT as an actor object beside the sessions (#545): a surface
 * about a person that returned a bare id would send the panel back for a second
 * request to render a heading.
 */
export const adminSessionsResponseSchema = {
  type: "object",
  required: ["user", "sessions", "total", "page", "pageSize"],
  properties: {
    user: actorSchema,
    sessions: { type: "array", items: sessionSchema },
    ...paginationMetaProperties,
  },
} as const;

/**
 * What an operator gets back when they end somebody's session (M34 T34.2b).
 *
 * Names the subject as an actor (#545): the panel is showing a confirmation
 * about a person, and a bare id would send it back for a second request.
 */
export const adminRevokeSessionResponseSchema = {
  type: "object",
  required: ["user", "revoked"],
  properties: {
    user: actorSchema,
    /** How many sessions ended. One for a single revoke, N for all. */
    revoked: { type: "integer", examples: [1] },
  },
} as const;

/** What removing somebody's second step took away (F-277), by count. */
export const adminRemoveSecondFactorResponseSchema = {
  type: "object",
  required: ["user", "removed", "changed"],
  properties: {
    user: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
    removed: {
      type: "object",
      required: ["authenticator", "passkeys", "codes"],
      properties: {
        authenticator: { type: "boolean" },
        passkeys: { type: "integer", examples: [1] },
        /** How many recovery codes were removed. A count, never a code. */
        codes: { type: "integer", examples: [10] },
      },
    },
    /** False when the account had no second step: nothing was written and nobody was told. */
    changed: { type: "boolean" },
  },
} as const;

const activityItemSchema = {
  type: "object",
  required: ["id", "at", "type", "label"],
  properties: {
    id: { type: "string" },
    at: { type: "string", format: "date-time" },
    /** A stable code a client may switch on; `label` is for reading. */
    type: { type: "string" },
    label: { type: "string" },
    ipAddress: { type: ["string", "null"] },
    userAgent: { type: ["string", "null"] },
    /**
     * Somebody OTHER than the account holder did this — an operator. Null when
     * the person did it themselves, which is most of the feed. The closed actor
     * shape (#545): a name, never an address.
     */
    performedBy: actorSchema,
  },
} as const;

/**
 * `GET /me/security/activity` (M34 T34.3a).
 *
 * Carries NO email address — not even the caller's own. They know it, printing
 * it adds nothing, and a feed that printed an address would be one refactor
 * away from printing the wrong one.
 */
export const activityResponseSchema = {
  type: "object",
  required: ["items", "total", "page", "pageSize"],
  properties: {
    items: { type: "array", items: activityItemSchema },
    ...paginationMetaProperties,
  },
} as const;

/** The same feed read by an operator, with the subject named (#545). */
export const adminActivityResponseSchema = {
  type: "object",
  required: ["user", "items", "total", "page", "pageSize"],
  properties: {
    user: actorSchema,
    items: { type: "array", items: activityItemSchema },
    ...paginationMetaProperties,
  },
} as const;

export const revokeOthersResponseSchema = {
  type: "object",
  required: ["revoked"],
  properties: { revoked: { type: "integer", examples: [2] } },
} as const;

// --- WebAuthn / passkeys (T20.9) ---------------------------------------------

/** { options, token } — options passed to the browser, token holds the challenge. */
export const webauthnOptionsResponseSchema = {
  type: "object",
  required: ["options", "token"],
  properties: { options: passthroughObject, token: { type: "string" } },
} as const;

/** POST /me/security/webauthn/register/verify */
export const webauthnRegisterVerifyBodySchema = {
  type: "object",
  required: ["token", "response"],
  properties: {
    token: { type: "string", minLength: 1 },
    response: passthroughObject,
    label: { type: "string", maxLength: 100 },
  },
  additionalProperties: false,
} as const;

const webauthnCredentialSchema = {
  type: "object",
  required: ["id", "createdAt"],
  properties: {
    id: { type: "string" },
    label: { type: ["string", "null"] },
    transports: { type: ["array", "null"], items: { type: "string" } },
    createdAt: { type: "string", format: "date-time" },
    lastUsedAt: { type: ["string", "null"], format: "date-time" },
  },
} as const;

/**
 * The ENROLMENT answer, which is the credential plus one thing the list must
 * never carry (#856).
 *
 * 🔴 Its own object rather than an alias of `webauthnCredentialSchema`. It was
 * an alias, and adding `recoveryCodes` to the shared shape would have declared
 * the field on `GET /me/security/webauthn` as well — a route that lists every
 * passkey and has no business describing a field that exists once, at
 * enrolment, and is never stored in a readable form.
 */
export const webauthnCredentialResponseSchema = {
  type: "object",
  required: ["id", "createdAt"],
  properties: {
    ...webauthnCredentialSchema.properties,
    recoveryCodes: {
      type: "array",
      items: { type: "string" },
      description:
        "Present only when this passkey has just become the account's ONLY second factor, and " +
        "shown only in this response. An account that already had TOTP or unused codes gets none, " +
        "because replacing a recovery path is not the same as creating one.",
    },
  },
} as const;

export const webauthnCredentialsResponseSchema = {
  type: "object",
  required: ["credentials"],
  properties: { credentials: { type: "array", items: webauthnCredentialSchema } },
} as const;

/** POST /auth/2fa/webauthn/options — start a login assertion. */
export const webauthnLoginOptionsBodySchema = {
  type: "object",
  required: ["challengeToken"],
  properties: { challengeToken: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const;

// --- Trusted devices (T20.10) ------------------------------------------------

const trustedDeviceSchema = {
  type: "object",
  required: ["id", "createdAt", "expiresAt"],
  properties: {
    id: { type: "string" },
    label: { type: ["string", "null"] },
    ipAddress: { type: ["string", "null"] },
    userAgent: { type: ["string", "null"] },
    createdAt: { type: "string", format: "date-time" },
    lastUsedAt: { type: ["string", "null"], format: "date-time" },
    expiresAt: { type: "string", format: "date-time" },
  },
} as const;

export const trustedDevicesResponseSchema = {
  type: "object",
  required: ["devices", "total", "page", "pageSize"],
  properties: {
    devices: { type: "array", items: trustedDeviceSchema },
    ...paginationMetaProperties,
  },
} as const;

// --- Step-up re-auth (T20.11) ------------------------------------------------

/** POST /me/security/step-up — a code (2FA users) or password (non-2FA admins). */
export const stepUpBodySchema = {
  type: "object",
  properties: {
    code: { type: "string", minLength: 1, description: "A TOTP or recovery code." },
    password: { type: "string", minLength: 1 },
    phoneCode: {
      type: "string",
      minLength: 1,
      maxLength: 16,
      description:
        "The code POST /me/security/step-up/phone-code sent to the account's own phone: the " +
        "proof of a customer account with no password and no second step.",
    },
    webauthn: {
      type: "object",
      required: ["authToken", "response"],
      description:
        "A passkey assertion: `authToken` is the `token` of POST /me/security/step-up/options, " +
        "`response` the browser's assertion, passed through verbatim.",
      properties: {
        authToken: { type: "string", minLength: 1, maxLength: 4096 },
        response: passthroughObject,
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

/** `POST /me/security/step-up/phone-code`: a code was sent. */
export const stepUpPhoneCodeResponseSchema = {
  type: "object",
  required: ["codeLength", "expiresInSeconds"],
  properties: {
    codeLength: { type: "integer", examples: [6] },
    expiresInSeconds: { type: "integer", examples: [600] },
  },
} as const;

export const stepUpResponseSchema = {
  type: "object",
  required: ["steppedUp"],
  properties: { steppedUp: { type: "boolean", examples: [true] }, ...tokenStepUpProps },
} as const;

// --- A customer's own password (M81 T81.14) ---------------------------------

/** `GET /me/security` — what the account is protected by. */
export const accountSecurityResponseSchema = {
  type: "object",
  required: ["hasPassword"],
  properties: {
    hasPassword: {
      type: "boolean",
      description:
        "Whether the account has a password. Whether the instance offers password sign-in at " +
        "all is `GET /auth/config`'s to say.",
    },
  },
} as const;

/**
 * `PUT /me/security/password`.
 *
 * The bound on `newPassword` is the one `POST /auth/password` puts on what it
 * reads, so a password that can be set here can be typed there. The policy's
 * own minimum and maximum are the instance's and are checked by the service,
 * which answers 422 with the rule's key: a schema refusal could not name it.
 */
export const setOwnPasswordBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["newPassword"],
  properties: {
    newPassword: { type: "string", minLength: 1, maxLength: 512 },
    currentPassword: {
      type: "string",
      minLength: 1,
      maxLength: 512,
      description: "Required where the account already has a password; read in no other case.",
    },
  },
} as const;

export const setOwnPasswordResponseSchema = {
  type: "object",
  required: ["hasPassword", "sessionsRevoked"],
  properties: {
    hasPassword: { type: "boolean", examples: [true] },
    sessionsRevoked: {
      type: "integer",
      description: "How many OTHER sessions of the account were ended. This one stays.",
    },
  },
} as const;
