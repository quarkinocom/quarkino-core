import { twoFactorStatusSchema } from "../security/security.schemas.js";
import { openResponse } from "../common.schemas.js";

/** Why a profile's `metadata` stays open (#1096). */
const PROFILE_ANSWERS =
  "a profile's metadata holds the answers to the operator's own profile fields, defined at " +
  "runtime — every answer, whichever surface wrote it, since a person may read what is held " +
  "about them (#1126)";

// E.164 international phone format, e.g. +393401234567.
const E164 = "^\\+[1-9]\\d{6,14}$";
// BCP-47-ish locale: "en", "it", "en-US".
const LOCALE = "^[a-z]{2}(-[A-Z]{2})?$";

/**
 * Editable profile fields. `email` is intentionally NOT allowed — it's the
 * account identity and immutable — and `additionalProperties: false` means an
 * attempt to send it (or any unknown field) is rejected with 400.
 */
export const updateProfileBodySchema = {
  type: "object",
  minProperties: 1,
  properties: {
    firstName: { type: ["string", "null"], maxLength: 100 },
    lastName: { type: ["string", "null"], maxLength: 100 },
    // Null clears the phone; a string must be E.164.
    phone: { type: ["string", "null"], pattern: E164, examples: ["+393401234567"] },
    // Site language preference (M27 T27.10). Shape-checked here; validated
    // against the ENABLED locales in the service (422 on a disabled/unknown code).
    preferredLocale: { type: "string", pattern: LOCALE, examples: ["it", "fa"] },
    marketingConsent: { type: "boolean" },
    // Free-form bag for future non-core fields (gender, birthdate, ...);
    // shallow-merged into the existing metadata.
    metadata: { type: "object", additionalProperties: true },
  },
  additionalProperties: false,
} as const;

const profileSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    email: { type: ["string", "null"] },
    missingIdentifiers: {
      type: "array",
      description:
        "What this instance requires of an account and this one lacks. Empty for a complete one.",
      items: { type: "string", enum: ["email", "phone"] },
    },
    // A change that has been requested but not confirmed (M34 T34.6b). Null
    // when there is none — including when the request has simply lapsed.
    pendingEmail: { type: ["string", "null"] },
    pendingEmailExpiresAt: { type: ["string", "null"] },
    pendingPhone: {
      type: ["string", "null"],
      description:
        "The number a code is out to. The same as `phone` while the present number is being proved.",
    },
    pendingPhoneExpiresAt: { type: ["string", "null"] },
    firstName: { type: ["string", "null"] },
    lastName: { type: ["string", "null"] },
    phone: { type: ["string", "null"] },
    phoneVerified: {
      type: "boolean",
      description:
        "Whether the account proved that it receives messages at `phone`. False without one, and for " +
        "a number support or an import wrote: `POST /me/profile/phone/code` sends it a code.",
    },
    preferredLocale: { type: "string", examples: ["it"] },
    effectiveLocale: { type: "string", examples: ["fa"] },
    direction: { type: "string", enum: ["ltr", "rtl"], examples: ["rtl"] },
    marketingConsent: { type: "boolean" },
    // The answers to the operator's own profile fields (M35), keyed by field
    // key — whichever surface wrote them (#1096).
    metadata: openResponse(PROFILE_ANSWERS, { nullable: true }),
    twoFactor: twoFactorStatusSchema,
  },
} as const;

export const profileResponseSchema = {
  type: "object",
  properties: { profile: profileSchema },
} as const;
