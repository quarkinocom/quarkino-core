import { actorSchema } from "../common.schemas.js";
import {
  DOCUMENT_KEY_PATTERN,
  REGISTRATION_ACCEPTANCES_MAX,
} from "../../services/documents/terms.constants.js";

/**
 * What a first sign-in says the person accepts (#1377): each document's key
 * and the version they were shown. Read only where the sign-in creates the
 * account, and refused there while a document required at registration is
 * missing or named at a version that is not its current one (422
 * `documents.acceptance_required_at_registration`, the documents owed in
 * `details.documents`). Ignored for an existing account.
 */
const acceptedDocumentsSchema = {
  type: "array",
  maxItems: REGISTRATION_ACCEPTANCES_MAX,
  description:
    "The documents a first sign-in accepts, each at the version shown: read only when the sign-in " +
    "creates the account (`GET /auth/config` lists what a new account is asked for). Ignored for an " +
    "existing account.",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["key", "version"],
    properties: {
      key: { type: "string", minLength: 2, maxLength: 64, pattern: DOCUMENT_KEY_PATTERN },
      version: { type: "integer", minimum: 1, maximum: 100_000 },
    },
  },
} as const;

export const otpRequestBodySchema = {
  type: "object",
  description:
    "Exactly one of the two. `identifier` is an email address or a phone number, whichever this " +
    "instance sends codes to (`GET /auth/config`); `email` is what 1.0 took and still works.",
  properties: {
    identifier: {
      type: "string",
      minLength: 3,
      maxLength: 254,
      examples: ["+989121234567", "vip@example.com"],
    },
    email: { type: "string", format: "email", examples: ["vip@example.com"] },
  },
  // One of them, never both and never neither: two identifiers would leave
  // which one the code went to for the server to guess.
  oneOf: [{ required: ["identifier"] }, { required: ["email"] }],
  additionalProperties: false,
  // One example, so the document carries it as the body a try-it-out console
  // fills in; `identifier` has its own on the property.
  examples: [{ email: "vip@example.com" }],
} as const;

export const otpVerifyBodySchema = {
  type: "object",
  description:
    "The code, with what names it: the `challengeId` the request answered with, or — as 1.0 " +
    "did — the `email` it was sent to.",
  required: ["code"],
  properties: {
    challengeId: { type: "string", minLength: 16, maxLength: 64 },
    email: { type: "string", format: "email", examples: ["vip@example.com"] },
    // Four to eight digits: the instance chooses the length, and a challenge
    // keeps the one it was issued with. 1.0 accepted six, and still does.
    code: { type: "string", pattern: "^\\d{4,8}$", examples: ["482913"] },
    acceptedDocuments: acceptedDocumentsSchema,
  },
  oneOf: [{ required: ["challengeId"] }, { required: ["email"] }],
  additionalProperties: false,
  examples: [{ email: "vip@example.com", code: "482913" }],
} as const;

/**
 * What a request for a code answers (M80 T80.9): the same shape and status
 * whether or not an account exists. `message` is what 1.0 answered, kept.
 */
export const otpChallengeResponseSchema = {
  type: "object",
  required: ["message", "challengeId", "channel", "codeLength", "validForSeconds"],
  properties: {
    message: { type: "string", examples: ["Verification code sent."] },
    challengeId: {
      type: "string",
      description: "Sent back with the code to `POST /auth/otp/verify`.",
    },
    channel: { type: "string", enum: ["email", "sms"] },
    codeLength: { type: "integer", examples: [6] },
    validForSeconds: { type: "integer", examples: [600] },
    resendAfterSeconds: {
      type: "integer",
      description: "How long before another code may be asked for. Zero: at once.",
      examples: [0],
    },
  },
} as const;

/** `POST /auth/handoff`'s body (M81 T81.11): the code a link carried, exactly as it was issued. */
export const handoffBodySchema = {
  type: "object",
  required: ["code"],
  properties: {
    code: {
      type: "string",
      minLength: 16,
      maxLength: 256,
      description: "The single-use code. Good for one exchange, for about two minutes.",
    },
  },
  additionalProperties: false,
} as const;

export const googleLoginBodySchema = {
  type: "object",
  required: ["idToken"],
  properties: {
    idToken: {
      type: "string",
      minLength: 1,
      description: "The Google ID token (JWT) from Google Sign-In on the frontend.",
      examples: ["eyJhbGciOiJSUzI1NiIsImtpZCI6..."],
    },
    acceptedDocuments: acceptedDocumentsSchema,
  },
  additionalProperties: false,
} as const;

export const userProfileSchema = {
  type: "object",
  properties: {
    id: { type: "string", examples: ["clx1a2b3c4d5e6f7g8h9"] },
    email: { type: ["string", "null"], examples: ["vip@example.com"] },
    firstName: { type: ["string", "null"], examples: ["Sofia"] },
    lastName: { type: ["string", "null"], examples: ["Rossi"] },
  },
} as const;

/**
 * `GET /auth/me` — the profile plus who is answerable for the session
 * (M34 T34.1a).
 *
 * `impersonated` is REQUIRED. A client that inferred "not impersonated" from a
 * missing field would render a support session as an ordinary one the first
 * time the field was omitted, which is the exact mistake this milestone exists
 * to make impossible.
 */
export const meResponseSchema = {
  type: "object",
  required: ["user", "impersonated"],
  properties: {
    user: userProfileSchema,
    impersonated: { type: "boolean" },
    /** The operator, in the shared closed actor shape (#545). Null when nobody is. */
    impersonator: actorSchema,
  },
} as const;

/**
 * `GET /auth/config` — how this instance lets people in (M34 T34.4a).
 *
 * Everything here is what a LOGIN SCREEN needs to render itself. Nothing here
 * is a secret: no client secrets, no pepper, no CAPTCHA secret, and no policy
 * internals beyond what a client needs to hint before the server checks. The
 * schema is `additionalProperties: false` at every level, so a field added to
 * the descriptor's shape reaches the wire only by being declared here — which
 * is the seam a leak would otherwise slip through.
 */
export const authConfigResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["identifiers", "methods", "registrationOpen", "passwordPolicy", "antiAutomation"],
  properties: {
    identifiers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "enabled"],
        properties: { key: { type: "string" }, enabled: { type: "boolean" } },
      },
    },
    requiredIdentifiers: {
      type: "array",
      description:
        "What an account on this instance must have: `email`, `phone`, or both. A door that " +
        "proves one of them creates the account with it; the profile then reports the rest as " +
        "`missingIdentifiers`.",
      items: { type: "string", enum: ["email", "phone"] },
    },
    methods: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "enabled"],
        properties: {
          key: { type: "string" },
          enabled: { type: "boolean" },
          channels: { type: "array", items: { type: "string" } },
          identifiers: { type: "array", items: { type: "string", enum: ["email", "phone"] } },
          codeLength: { type: "integer" },
        },
      },
    },
    registrationOpen: { type: "boolean" },
    documentsAtRegistration: {
      type: "array",
      description:
        "What a new account is asked to accept (#1377): each document required at registration " +
        "that has a version in force, with that version. A first sign-in that creates an account " +
        "sends them back as `acceptedDocuments`; `GET /documents/{key}` is the text.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "title", "version"],
        properties: {
          key: { type: "string" },
          title: { type: "string" },
          version: { type: "integer" },
        },
      },
    },
    passwordPolicy: {
      type: "object",
      additionalProperties: false,
      required: ["minLength"],
      properties: { minLength: { type: "integer" } },
    },
    antiAutomation: {
      type: "object",
      additionalProperties: false,
      required: ["captchaProvider", "powAfterFailures"],
      properties: {
        /** The provider's NAME. Its secret lives in the same settings group and stays there. */
        captchaProvider: { type: ["string", "null"] },
        powAfterFailures: { type: "integer" },
      },
    },
  },
} as const;

/**
 * `POST /auth/password` — customer sign-in with a password (M34 T34.4b).
 *
 * `identifier`, not `email`: what a person types depends on which identifiers
 * the instance accepts, and a field named `email` would be a lie the moment
 * somebody signed in by phone.
 */
export const passwordLoginBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["identifier", "password"],
  properties: {
    identifier: {
      type: "string",
      minLength: 1,
      maxLength: 320,
      description: "An email address, a phone number, or a username — whichever this site accepts.",
    },
    password: { type: "string", minLength: 1, maxLength: 512 },
    // 🔴 The answer to the challenge this endpoint raises (#841).
    //
    // `signInWithPassword` has accepted these three since M34 T34.4b and the
    // admin body has declared them since T20.12. The customer body did not, and
    // `additionalProperties: false` turned an attempt to answer into a 400 — so
    // after `powAfterFailures` wrong guesses (3 by default) the endpoint raised a
    // challenge, refused the only request that could satisfy it, and stopped
    // accepting the CORRECT password for the rest of the window.
    //
    // That is a sign-in method that stops working for the person entitled to it,
    // which is the failure a security control is least able to afford: it is how
    // the control gets switched off. It was also holdable by anyone who knew an
    // identifier — three requests every fifteen minutes from a shared address.
    //
    // Bounded, because the input-bounds ratchet is right to insist: these three
    // are the only fields on this endpoint an UNAUTHENTICATED caller can make
    // arbitrarily long, and the handler hashes two of them. The numbers are
    // generous against what the server itself mints — a prefix is a signed
    // base64url body under 300 characters, a solution is a decimal nonce, and a
    // captcha token is whatever the provider issues (they run to ~2 KB).
    powPrefix: { type: "string", maxLength: 1024 },
    powSolution: { type: "string", maxLength: 64 },
    captchaToken: { type: "string", maxLength: 4096 },
  },
} as const;

export const messageResponseSchema = {
  type: "object",
  properties: {
    message: { type: "string", examples: ["Verification code sent."] },
  },
} as const;

/**
 * What a session-issuing answer carries beside its usual body under token
 * transport (`X-Session-Transport: token`, M80 T80.11), and never otherwise:
 * a browser's session is its cookies, and no token is in its body.
 */
export const tokenSessionProps = {
  accessToken: {
    type: "string",
    description:
      "Token transport only. Sent on every request as `Authorization: Bearer <accessToken>`.",
  },
  refreshToken: {
    type: "string",
    description:
      "Token transport only. Presented to `POST /auth/refresh` and `POST /auth/logout` in the " +
      "body. Single use: each refresh answers a new one, and a replayed one revokes the family.",
  },
  expiresInSeconds: { type: "integer", description: "The access token's lifetime." },
  refreshExpiresInSeconds: { type: "integer", description: "The refresh token's lifetime." },
} as const;

/** The step-up proof a completed sign-in opens, under token transport: presented as `X-Step-Up-Token`. */
export const tokenStepUpProps = {
  stepUpToken: {
    type: "string",
    description:
      "Token transport only. Proof of a recent sign-in, presented as `X-Step-Up-Token` on a " +
      "route that asks for one. A browser holds it as a cookie.",
  },
  stepUpExpiresInSeconds: { type: "integer" },
} as const;

/** The headers a client that keeps its own tokens sends where a session is issued. */
export const sessionTransportHeadersSchema = {
  type: "object",
  properties: {
    "X-Session-Transport": {
      type: "string",
      description:
        "`token` for a client that is not a browser: the session is answered in the body " +
        "(`accessToken`, `refreshToken`) and no cookie is set. Anything else, or no header, is " +
        "a browser and gets cookies.",
    },
    "X-Device-Id": {
      type: "string",
      description:
        "What the client calls this device: 8 to 128 of letters, digits, `.`, `_`, `:`, `-`. " +
        "Shown to the person in their session list. A value that is not one is ignored.",
    },
  },
} as const;

/** `POST /auth/refresh` and `POST /auth/logout` under token transport: the refresh token, in the body. */
export const refreshTokenBodySchema = {
  type: ["object", "null"],
  properties: {
    refreshToken: {
      type: "string",
      minLength: 16,
      maxLength: 512,
      description: "Token transport only. A browser's refresh token is its cookie.",
    },
  },
  additionalProperties: false,
} as const;

export const refreshResponseSchema = {
  type: "object",
  properties: {
    message: { type: "string", examples: ["Session refreshed."] },
    ...tokenSessionProps,
  },
} as const;
