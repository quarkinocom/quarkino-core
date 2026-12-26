import {
  resolveSettingValue,
  resolveSettingValues,
  type OrganizationContext,
} from "./setting-resolution.js";
import { getAntiAutomationConfig } from "./security-settings.js";
import { IDENTIFIER_TYPES, type IdentifierType } from "../auth/identifiers.js";
import { ForbiddenError } from "../../utils/app-error.js";

/**
 * How this instance lets people in, described rather than assumed
 * (M34 T34.4a).
 *
 * A client currently hardcodes what a sign-in screen offers, which is exactly
 * the thing a white-label backend cannot afford: one deployment's choices
 * frozen into every deployment's frontend. This is the description. Making the
 * description ENFORCEABLE — turning a method off and having the endpoint refuse
 * it — is T34.4b, and until then the honest thing is to describe what the
 * server actually does today.
 *
 * ## Absent means today's behaviour
 *
 * None of these keys is seeded. A fresh instance has no rows, and the defaults
 * below are exactly what it does now — email one-time codes, Google when it is
 * configured, an eight-character minimum on the one password the system has.
 * So this task changes nothing on its own, which is AC1 and is the point: a
 * descriptor that altered behaviour while claiming to report it would be worse
 * than no descriptor.
 *
 * ## The group belongs to the instance
 *
 * `auth` is named in `INSTANCE_ONLY_GROUPS` (#153). Settings became
 * tenant-overridable on an opt-out basis, and a new group would otherwise be
 * overridable by default — meaning one organisation could quietly widen how
 * people sign in to accounts the instance is answerable for. That is not a
 * decision anybody made.
 */

export const AUTH_SETTINGS_GROUP = "auth";

export const AUTH_PASSWORD_MIN_LENGTH_KEY = "auth_password_min_length";
export const AUTH_REGISTRATION_OPEN_KEY = "auth_registration_open";
export const AUTH_GOOGLE_ENABLED_KEY = "auth_google_enabled";
/** Comma-separated identifier types this instance accepts (M34 T34.4b). */
export const AUTH_IDENTIFIERS_KEY = "auth_identifiers";
/** Comma-separated sign-in methods this instance offers (M34 T34.4b). */
export const AUTH_METHODS_KEY = "auth_methods";

/**
 * Every sign-in method the server can perform.
 *
 * A method absent from an instance's configuration is refused AT ITS ENDPOINT
 * (T34.4b AC1) — not merely left out of the descriptor, which would be a
 * fiction a client could walk straight past.
 */
export const SIGN_IN_METHODS = ["otp", "google", "password"] as const;
export type SignInMethodKey = (typeof SIGN_IN_METHODS)[number];

/**
 * What a fresh instance does, and what it did before this task existed.
 *
 * Email one-time codes and Google, exactly as M20 shipped them. `password` is
 * off by default: giving every existing instance a second way into every
 * customer account on upgrade would be a security change disguised as a
 * feature.
 */
const DEFAULT_IDENTIFIERS: IdentifierType[] = ["email"];
const DEFAULT_METHODS: SignInMethodKey[] = ["otp", "google"];

function csvValue<T extends string>(value: unknown, allowed: readonly T[], fallback: T[]): T[] {
  if (typeof value !== "string") return fallback;
  const parsed = value
    .split(/[,\s]+/)
    .map((part) => part.trim().toLowerCase())
    .filter((part): part is T => (allowed as readonly string[]).includes(part));
  // An empty or entirely unrecognised list falls back rather than locking
  // everybody out. A misconfigured setting must not be able to close the door.
  return parsed.length > 0 ? [...new Set(parsed)] : fallback;
}

/**
 * Which identifiers an account on this instance must HAVE (M80 T80.16).
 *
 * Not which ones a person may type at the sign-in box: that is
 * `auth_identifiers`, above. An instance may accept a username and still
 * require every account to carry a phone number.
 */
export const AUTH_REQUIRED_IDENTIFIERS_KEY = "auth_required_identifiers";
export const REQUIRABLE_IDENTIFIERS = ["email", "phone"] as const;
export type RequiredIdentifier = (typeof REQUIRABLE_IDENTIFIERS)[number];
/** What every instance required before the setting existed, because the schema did. */
const DEFAULT_REQUIRED_IDENTIFIERS: RequiredIdentifier[] = ["email"];

/** The identifiers an account must have here. Never empty: an unreadable value is the default. */
export async function requiredIdentifiers(
  organization?: OrganizationContext | null,
): Promise<RequiredIdentifier[]> {
  const value = await resolveSettingValue(AUTH_REQUIRED_IDENTIFIERS_KEY, organization);
  return csvValue(value, REQUIRABLE_IDENTIFIERS, DEFAULT_REQUIRED_IDENTIFIERS);
}

/**
 * The identity providers a first sign-in may make an account through (M81
 * T81.11): provider keys, comma-separated. Absent or empty is none.
 *
 * 🔒 Composing a module that declares a provider opens nothing. A messenger's
 * bot that anybody may write to is a door anybody may knock on, so whether it
 * makes accounts on this instance is the operator's decision, said here. Read
 * for the instance and never for an organisation, as the whole `auth` group is.
 */
export const AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY =
  "auth_identity_providers_creating_accounts";

/** The provider keys an operator listed. An unreadable value is nobody: this list only opens. */
export async function identityProvidersCreatingAccounts(): Promise<string[]> {
  const value = await resolveSettingValue(AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY);
  if (typeof value !== "string") return [];
  return [
    ...new Set(
      value
        .split(/[,\s]+/)
        .map((part) => part.trim().toLowerCase())
        .filter((part) => part !== ""),
    ),
  ];
}

/**
 * How a sign-in code behaves here (M80 T80.9).
 *
 * Six digits, ten minutes, five tries and an email address were constants. They
 * are an instance's decisions: an app that signs people in by text message
 * wants a phone and often a shorter code. Every default is what the constant
 * was, so an upgraded instance behaves as it did.
 */
export const AUTH_OTP_IDENTIFIERS_KEY = "auth_otp_identifiers";
export const AUTH_OTP_CODE_LENGTH_KEY = "auth_otp_code_length";
export const AUTH_OTP_CODE_TTL_SECONDS_KEY = "auth_otp_code_ttl_seconds";
export const AUTH_OTP_RESEND_AFTER_SECONDS_KEY = "auth_otp_resend_after_seconds";
export const AUTH_OTP_MAX_ATTEMPTS_KEY = "auth_otp_max_attempts";
/**
 * The country calling code a number typed in its national form belongs to,
 * digits only (`98`). With none, only a number written with its country code is
 * a phone number here: a normaliser that guesses a country sends a stranger
 * somebody's code.
 */
export const AUTH_DEFAULT_CALLING_CODE_KEY = "auth_default_calling_code";

/** The identifiers a code may be sent to. Not a username: there is nowhere to send one. */
export const OTP_IDENTIFIER_TYPES = ["email", "phone"] as const;
export type OtpIdentifierType = (typeof OTP_IDENTIFIER_TYPES)[number];

/** Each number's bounds and what it was before it was a setting. */
export const OTP_POLICY_BOUNDS = {
  codeLength: { min: 4, max: 8, fallback: 6 },
  codeTtlSeconds: { min: 60, max: 900, fallback: 600 },
  // Zero is "no wait", which is what an instance did before; a wait, once
  // chosen, is at least thirty seconds.
  resendAfterSeconds: { min: 30, max: 300, fallback: 0 },
  maxAttempts: { min: 3, max: 10, fallback: 5 },
} as const;

export interface OtpPolicy {
  identifiers: OtpIdentifierType[];
  codeLength: number;
  codeTtlSeconds: number;
  /** Zero: a second code may be asked for at once (the request limit still counts it). */
  resendAfterSeconds: number;
  maxAttempts: number;
  /** Digits, or null where a national number is not accepted. */
  defaultCallingCode: string | null;
}

/** A value inside its bounds, or what it was before it was a setting. Never a guess in between. */
function bounded(
  value: unknown,
  bounds: { min: number; max: number; fallback: number },
  alsoAllowed?: number,
): number {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(parsed)) return bounds.fallback;
  if (alsoAllowed !== undefined && parsed === alsoAllowed) return parsed;
  return parsed >= bounds.min && parsed <= bounds.max ? parsed : bounds.fallback;
}

/** Why a value for one of the code settings is refused, or null. Read by the settings save. */
export function otpSettingProblem(key: string, value: unknown): string | null {
  const range = (bounds: { min: number; max: number }, alsoAllowed?: number) => {
    const parsed = typeof value === "number" ? value : Number(value);
    const inside = Number.isInteger(parsed) && parsed >= bounds.min && parsed <= bounds.max;
    if (inside || (alsoAllowed !== undefined && parsed === alsoAllowed)) return null;
    return alsoAllowed === undefined
      ? `must be a whole number from ${bounds.min} to ${bounds.max}`
      : `must be ${alsoAllowed}, or a whole number from ${bounds.min} to ${bounds.max}`;
  };
  switch (key) {
    case AUTH_OTP_CODE_LENGTH_KEY:
      return range(OTP_POLICY_BOUNDS.codeLength);
    case AUTH_OTP_CODE_TTL_SECONDS_KEY:
      return range(OTP_POLICY_BOUNDS.codeTtlSeconds);
    case AUTH_OTP_RESEND_AFTER_SECONDS_KEY:
      return range(OTP_POLICY_BOUNDS.resendAfterSeconds, 0);
    case AUTH_OTP_MAX_ATTEMPTS_KEY:
      return range(OTP_POLICY_BOUNDS.maxAttempts);
    case AUTH_OTP_IDENTIFIERS_KEY: {
      const parts = String(value)
        .split(/[,\s]+/)
        .filter(Boolean);
      const known = parts.every((part) =>
        (OTP_IDENTIFIER_TYPES as readonly string[]).includes(part.toLowerCase()),
      );
      return parts.length > 0 && known ? null : "must be email, phone, or both";
    }
    case AUTH_DEFAULT_CALLING_CODE_KEY:
      return value === "" || /^[1-9]\d{0,3}$/.test(String(value))
        ? null
        : "must be a country calling code in digits, such as 98";
    default:
      return null;
  }
}

export async function otpPolicy(organization?: OrganizationContext | null): Promise<OtpPolicy> {
  const byKey = await resolveSettingValues(
    [
      AUTH_OTP_IDENTIFIERS_KEY,
      AUTH_OTP_CODE_LENGTH_KEY,
      AUTH_OTP_CODE_TTL_SECONDS_KEY,
      AUTH_OTP_RESEND_AFTER_SECONDS_KEY,
      AUTH_OTP_MAX_ATTEMPTS_KEY,
      AUTH_DEFAULT_CALLING_CODE_KEY,
    ],
    organization,
  );
  const calling = String(byKey.get(AUTH_DEFAULT_CALLING_CODE_KEY) ?? "").trim();
  return {
    identifiers: csvValue(byKey.get(AUTH_OTP_IDENTIFIERS_KEY), OTP_IDENTIFIER_TYPES, ["email"]),
    codeLength: bounded(byKey.get(AUTH_OTP_CODE_LENGTH_KEY), OTP_POLICY_BOUNDS.codeLength),
    codeTtlSeconds: bounded(
      byKey.get(AUTH_OTP_CODE_TTL_SECONDS_KEY),
      OTP_POLICY_BOUNDS.codeTtlSeconds,
    ),
    resendAfterSeconds: bounded(
      byKey.get(AUTH_OTP_RESEND_AFTER_SECONDS_KEY),
      OTP_POLICY_BOUNDS.resendAfterSeconds,
      0,
    ),
    maxAttempts: bounded(byKey.get(AUTH_OTP_MAX_ATTEMPTS_KEY), OTP_POLICY_BOUNDS.maxAttempts),
    defaultCallingCode: /^[1-9]\d{0,3}$/.test(calling) ? calling : null,
  };
}

/** Whether a first sign-in may make an account. Described since M34; enforced since M80 T80.9. */
export async function registrationOpen(
  organization?: OrganizationContext | null,
): Promise<boolean> {
  return boolValue(await resolveSettingValue(AUTH_REGISTRATION_OPEN_KEY, organization), true);
}

/** The identifier types this instance accepts. */
export async function enabledIdentifiers(
  organization?: OrganizationContext | null,
): Promise<IdentifierType[]> {
  const value = await resolveSettingValue(AUTH_IDENTIFIERS_KEY, organization);
  return csvValue(value, IDENTIFIER_TYPES, DEFAULT_IDENTIFIERS);
}

/** The sign-in methods this instance offers. */
export async function enabledMethods(
  organization?: OrganizationContext | null,
): Promise<SignInMethodKey[]> {
  const value = await resolveSettingValue(AUTH_METHODS_KEY, organization);
  return csvValue(value, SIGN_IN_METHODS, DEFAULT_METHODS);
}

/**
 * Refuse a method this instance does not offer.
 *
 * Called at the ENDPOINT, which is the whole of AC1: a descriptor that omitted
 * a method while its endpoint still answered would be a lie a client could walk
 * straight past. The refusal is a 403 rather than a 404 — the route exists on
 * every instance, and pretending otherwise would make an upgrade look like a
 * deployment error.
 */
export async function assertMethodEnabled(
  method: SignInMethodKey,
  organization?: OrganizationContext | null,
): Promise<void> {
  // F-021: Google is also governed by its own switch, which the descriptor
  // reads to hide the button. Asked here too, or the switch hid the button and
  // the route still signed people in.
  const switchedOff =
    method === "google" &&
    !boolValue(await resolveSettingValue(AUTH_GOOGLE_ENABLED_KEY, organization), true);
  if (switchedOff || !(await enabledMethods(organization)).includes(method)) {
    throw new ForbiddenError({
      messageKey: "auth.this_sign_in_method_is_not_available",
      params: { method },
    });
  }
}

/**
 * The shortest password the server will accept.
 *
 * Exported so the request SCHEMA and the descriptor read one number. AC5 says
 * the described rules must be the rules enforced, and the cheapest way to make
 * that true is to leave nowhere for them to disagree — a second literal in a
 * schema is how a policy starts lying.
 */
export const DEFAULT_PASSWORD_MIN_LENGTH = 8;

/**
 * The longest password the policy takes where the instance never said
 * (`auth_password_max_length`, read by `password-policy.ts`), and that
 * setting's own bounds. Here and not there because the minimum's save rule
 * reads them, and `password-policy.ts` imports this file.
 */
export const AUTH_PASSWORD_MAX_LENGTH_KEY = "auth_password_max_length";
export const PASSWORD_MAX_LENGTH_BOUNDS = { min: 8, max: 1024, fallback: 512 } as const;

/**
 * The minimum is a setting that can only be RAISED (the M81 review's Q5, the
 * owner's answer). Eight is the floor every password write has had since the
 * first one, in two request schemas and in the policy; an instance may ask
 * for more and never for less. The ceiling is what the reader has always
 * clamped to, and it is below the 512 characters a request may carry
 * (`setOwnPasswordBodySchema`, `POST /auth/password`), so a saved minimum
 * always leaves a password somebody can send.
 *
 * It holds every password the policy accepts: an operator's as a customer's.
 * The code never told them apart (`acceptPassword` is the one door).
 */
export const PASSWORD_MIN_LENGTH_BOUNDS = { min: DEFAULT_PASSWORD_MIN_LENGTH, max: 256 } as const;

/**
 * The minimum as every reader takes it: the policy that refuses, and the
 * descriptor that tells a client what will be refused. One function, so the
 * two cannot say different numbers.
 *
 * 🔒 A value below the floor is read as the floor, whatever put it in the row
 * (a seed, a restore, SQL): the save refuses it, and this is what makes that
 * refusal a rule and not a courtesy. A value above the ceiling is read as the
 * ceiling, as it always was: a number that only raises is never read lower
 * than it was written. Anything that is not a number is the floor.
 */
export function passwordMinLengthFrom(value: unknown): number {
  const { min, max } = PASSWORD_MIN_LENGTH_BOUNDS;
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : NaN;
  if (!Number.isFinite(parsed)) return min;
  return Math.min(Math.max(Math.floor(parsed), min), max);
}

/** The maximum as the policy reads it: inside its bounds, or what it was before it was a setting. */
export function passwordMaxLengthFrom(value: unknown): number {
  const { min, max, fallback } = PASSWORD_MAX_LENGTH_BOUNDS;
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.floor(parsed), min), max);
}

/**
 * Why a value for the minimum, or for the maximum beside it, is refused, or
 * null. Read by the settings save, which hands it the OTHER setting's stored
 * value, as the two session lifetimes are judged.
 *
 * - The minimum: a whole number inside its bounds, and not above the maximum
 *   the instance saved. Below eight is the refusal the owner asked for.
 * - The maximum: only that it is not below the minimum in force. Its own
 *   bounds stay the reader's, as before; a maximum under the minimum is the
 *   one value that would leave no password acceptable to anybody.
 */
export function passwordLengthSettingProblem(
  key: string,
  value: unknown,
  other: unknown,
): string | null {
  if (key === AUTH_PASSWORD_MIN_LENGTH_KEY) {
    const { min, max } = PASSWORD_MIN_LENGTH_BOUNDS;
    const length = wholeNumber(value);
    if (length === null || length < min || length > max) {
      return `must be a whole number from ${min} to ${max}: the minimum can be raised, never lowered below ${min}`;
    }
    const longest = passwordMaxLengthFrom(other);
    return length > longest
      ? `must not be longer than ${AUTH_PASSWORD_MAX_LENGTH_KEY}, which is ${longest}`
      : null;
  }
  if (key === AUTH_PASSWORD_MAX_LENGTH_KEY) {
    const length = wholeNumber(value);
    const shortest = passwordMinLengthFrom(other);
    return length !== null && length < shortest
      ? `must not be shorter than ${AUTH_PASSWORD_MIN_LENGTH_KEY}, which is ${shortest}`
      : null;
  }
  return null;
}

export interface SignInMethod {
  key: string;
  enabled: boolean;
  /** The one-time code only: which identifiers a code is sent to. */
  identifiers?: string[];
  /** The one-time code only: how many digits the next code will have. */
  codeLength?: number;
  /** Where a one-time code can be sent. Absent for methods with no channel. */
  channels?: string[];
}

export interface SignInDescriptor {
  /** What a person may type in the "who are you" box. */
  identifiers: { key: string; enabled: boolean }[];
  /** What an account must have here, so a sign-up screen knows what to ask for. */
  requiredIdentifiers: RequiredIdentifier[];
  methods: SignInMethod[];
  /** Whether a new account can be created by signing in for the first time. */
  registrationOpen: boolean;
  /** Enough for a client to HINT. Never enough to reconstruct a check. */
  passwordPolicy: { minLength: number };
  /**
   * What an automated client will run into. The provider NAME only — its secret
   * lives in the same settings group and must never leave the server.
   */
  antiAutomation: { captchaProvider: string | null; powAfterFailures: number };
}

function boolValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Describe this instance's sign-in surface.
 *
 * `googleConfigured` comes from the environment rather than a setting, because
 * that is where the credential is: an instance that has not been given a client
 * id cannot offer Google however enthusiastically a setting says otherwise. A
 * setting may still turn it OFF — describing something as available when it is
 * not configured is the failure this endpoint exists to prevent.
 */
export async function resolveSignInDescriptor(
  options: {
    googleConfigured: boolean;
  },
  organization?: OrganizationContext | null,
): Promise<SignInDescriptor> {
  const [byKey, antiAutomation, otp] = await Promise.all([
    resolveSettingValues(
      [
        AUTH_PASSWORD_MIN_LENGTH_KEY,
        AUTH_REGISTRATION_OPEN_KEY,
        AUTH_GOOGLE_ENABLED_KEY,
        AUTH_IDENTIFIERS_KEY,
        AUTH_METHODS_KEY,
        AUTH_REQUIRED_IDENTIFIERS_KEY,
      ],
      organization,
    ),
    getAntiAutomationConfig(organization),
    otpPolicy(organization),
  ]);

  const googleEnabled =
    options.googleConfigured && boolValue(byKey.get(AUTH_GOOGLE_ENABLED_KEY), true);

  const identifiers = csvValue(
    byKey.get(AUTH_IDENTIFIERS_KEY),
    IDENTIFIER_TYPES,
    DEFAULT_IDENTIFIERS,
  );
  const methods = csvValue(byKey.get(AUTH_METHODS_KEY), SIGN_IN_METHODS, DEFAULT_METHODS);

  return {
    // Every identifier the server can read, flagged rather than omitted — the
    // same choice the permission matrix made for developer-tier rows. A client
    // that cannot see why something is absent is a client that files a bug.
    identifiers: IDENTIFIER_TYPES.map((key) => ({ key, enabled: identifiers.includes(key) })),
    requiredIdentifiers: csvValue(
      byKey.get(AUTH_REQUIRED_IDENTIFIERS_KEY),
      REQUIRABLE_IDENTIFIERS,
      DEFAULT_REQUIRED_IDENTIFIERS,
    ),
    methods: [
      {
        key: "otp",
        enabled: methods.includes("otp"),
        // What the instance sends a code to, and so through what (M80 T80.9).
        channels: otp.identifiers.map((kind) => (kind === "email" ? "email" : "sms")),
        identifiers: otp.identifiers,
        codeLength: otp.codeLength,
      },
      // Google needs BOTH: an instance that offers it and a credential to offer
      // it with. Enthusiasm in a setting cannot conjure a client id.
      { key: "google", enabled: googleEnabled && methods.includes("google") },
      { key: "password", enabled: methods.includes("password") },
    ],
    registrationOpen: boolValue(byKey.get(AUTH_REGISTRATION_OPEN_KEY), true),
    passwordPolicy: {
      // The reader the policy enforces by (the M81 review's Q5): never below eight.
      minLength: passwordMinLengthFrom(byKey.get(AUTH_PASSWORD_MIN_LENGTH_KEY)),
    },
    antiAutomation: {
      // The NAME, never the secret. `getAntiAutomationConfig` returns both, and
      // this is the seam where forgetting which is which would publish one.
      captchaProvider: antiAutomation.captchaProvider,
      powAfterFailures: antiAutomation.powAfterFailures,
    },
  };
}

/**
 * Whether a person who proves two accounts are theirs may have them merged
 * without an operator (M81 T81.12, D81.10): `off`, or `on_verified_identifier`.
 * Absent is `off`.
 *
 * 🔒 `on_verified_identifier` lets `identityApi.attachVerifiedPhone` absorb
 * the account a provider speaks for into the account that signs in with the
 * number the provider vouches for. That makes the provider's word about a
 * phone number a way into the account holding it, so it is an operator's
 * decision about the providers composed here, and about how far a number that
 * was once somebody's can be trusted still to be (numbers are reassigned).
 * An operator's own merge, behind `users:merge`, does not read this.
 */
export const AUTH_ACCOUNT_MERGE_KEY = "auth_account_merge";
export type AccountMergeMode = "off" | "on_verified_identifier";

/** An unreadable value is `off`: this setting only opens. */
export async function accountMergeMode(): Promise<AccountMergeMode> {
  const value = await resolveSettingValue(AUTH_ACCOUNT_MERGE_KEY);
  return typeof value === "string" && value.trim() === "on_verified_identifier"
    ? "on_verified_identifier"
    : "off";
}

/**
 * How long a session lasts (M81 T81.21).
 *
 * Two numbers of days, and they answer different questions.
 * `auth_session_idle_days` is how long a session nobody uses stays good: each
 * refresh issues a token good for that long again. `auth_session_max_days` is
 * the longest a session lasts whatever the activity, counted from the sign-in
 * that began it; `0` is no such end.
 *
 * ## Absent is what the instance did before
 *
 * Neither is seeded, as no `auth_*` key is. With no idle lifetime saved a
 * token lasts what `REFRESH_TOKEN_TTL` says, which an operator may have set to
 * something other than its default; a seeded number would have replaced that
 * on upgrade. With no maximum saved there is none, as before.
 *
 * ## The access token is not here
 *
 * `ACCESS_TOKEN_TTL` stays the environment's. It is how long a revocation the
 * guard cannot see would take to bite, and how often a client refreshes: an
 * operations number, not a product's.
 *
 * ## The descriptor says neither
 *
 * `GET /auth/config` does not carry them. A client learns how long its session
 * is good for from the session it is issued (`refreshExpiresInSeconds`, the
 * cookie's own age), and how long sessions last is nothing to tell somebody
 * who has not signed in.
 *
 * ## A maximum ends the sessions already older than it
 *
 * Saving a maximum holds every open session from its own start, so one
 * shorter than sessions already open ends those at their next refresh. That
 * is T81.21's AC5, and the owner kept it (the M81 review's Q6): a maximum that
 * counted from the save would give every old session its whole length again.
 *
 * The save does not first say how many it ends. The count is every live token
 * whose family began before the cutoff, and nothing indexes that: measured on
 * two million tokens it is a full read of the table at 140 ms warm, over the
 * back office's 100 ms, on a table every refresh grows. The settings routes
 * have no preview to put it in either. So the operator is told in the
 * document they read before saving one: the upgrade note
 * `session-lifetime-settings.md` says what it does and gives the query that
 * counts them.
 */
export const AUTH_SESSION_IDLE_DAYS_KEY = "auth_session_idle_days";
export const AUTH_SESSION_MAX_DAYS_KEY = "auth_session_max_days";

/** Each number's bounds. The maximum also takes `0`, which is "no absolute end". */
export const SESSION_LIFETIME_BOUNDS = {
  idleDays: { min: 1, max: 365 },
  maxDays: { min: 1, max: 3650 },
} as const;

export interface SessionLifetime {
  /** Days an unused session lasts, or null where the instance never said: the environment's. */
  idleDays: number | null;
  /** Days a session lasts whatever the activity. Zero: no absolute end. */
  maxDays: number;
}

function wholeNumber(value: unknown): number | null {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : NaN;
  return Number.isInteger(parsed) ? parsed : null;
}

/** A stored value as the reader takes it: inside its bounds, or as if it were not saved. */
function sessionLifetimeFrom(idle: unknown, max: unknown): SessionLifetime {
  const { idleDays, maxDays } = SESSION_LIFETIME_BOUNDS;
  const idleValue = wholeNumber(idle);
  const maxValue = wholeNumber(max);
  return {
    idleDays:
      idleValue !== null && idleValue >= idleDays.min && idleValue <= idleDays.max
        ? idleValue
        : null,
    maxDays: maxValue !== null && maxValue >= maxDays.min && maxValue <= maxDays.max ? maxValue : 0,
  };
}

/**
 * How many seconds after a refresh token is rotated a replay of it is answered
 * with the same successor rather than read as theft; 0 is off. See
 * `refresh-reuse.ts` for what it keeps and D-014 for why it is 30.
 */
export const AUTH_REFRESH_REUSE_SECONDS_KEY = "auth_refresh_reuse_seconds";
export const REFRESH_REUSE_SECONDS_MAX = 60;
export const REFRESH_REUSE_SECONDS_DEFAULT = 30;

export async function refreshReuseSeconds(): Promise<number> {
  const raw = await resolveSettingValue(AUTH_REFRESH_REUSE_SECONDS_KEY);
  // Never saved: the default. Saved and unreadable: no window.
  if (raw === null || raw === undefined) return REFRESH_REUSE_SECONDS_DEFAULT;
  const parsed = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isInteger(parsed) || parsed < 0) return 0;
  return Math.min(parsed, REFRESH_REUSE_SECONDS_MAX);
}

/**
 * The two lifetimes, read as the other sign-in settings are: one query for
 * both keys, by their unique key. Asked once per sign-in and once per refresh,
 * which is once per access-token lifetime per session, and never on an
 * ordinary request. For the instance, never for an organisation, as the whole
 * `auth` group is.
 */
export async function sessionLifetime(): Promise<SessionLifetime> {
  const byKey = await resolveSettingValues([AUTH_SESSION_IDLE_DAYS_KEY, AUTH_SESSION_MAX_DAYS_KEY]);
  return sessionLifetimeFrom(
    byKey.get(AUTH_SESSION_IDLE_DAYS_KEY),
    byKey.get(AUTH_SESSION_MAX_DAYS_KEY),
  );
}

/**
 * Why a value for one of the two is refused, or null. Read by the settings
 * save, which hands it the OTHER setting's stored value: an idle lifetime
 * longer than a maximum is a setting that looks saved and does nothing, since
 * a token never outlives the session's end.
 *
 * Where no idle lifetime is saved the maximum is checked against nothing: the
 * environment's lifetime is simply cut short at the session's end.
 */
export function sessionSettingProblem(key: string, value: unknown, other: unknown): string | null {
  const { idleDays, maxDays } = SESSION_LIFETIME_BOUNDS;
  if (key === AUTH_SESSION_IDLE_DAYS_KEY) {
    const days = wholeNumber(value);
    if (days === null || days < idleDays.min || days > idleDays.max) {
      return `must be a whole number of days from ${idleDays.min} to ${idleDays.max}`;
    }
    const { maxDays: saved } = sessionLifetimeFrom(null, other);
    return saved !== 0 && days > saved
      ? `must not be longer than ${AUTH_SESSION_MAX_DAYS_KEY}, which is ${saved}`
      : null;
  }
  if (key === AUTH_SESSION_MAX_DAYS_KEY) {
    const days = wholeNumber(value);
    if (days === null || (days !== 0 && (days < maxDays.min || days > maxDays.max))) {
      return `must be 0, or a whole number of days from ${maxDays.min} to ${maxDays.max}`;
    }
    const { idleDays: saved } = sessionLifetimeFrom(other, null);
    return days !== 0 && saved !== null && saved > days
      ? `must not be shorter than ${AUTH_SESSION_IDLE_DAYS_KEY}, which is ${saved}`
      : null;
  }
  return null;
}
