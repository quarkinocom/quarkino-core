import {
  resolveSettingValue,
  resolveSettingValues,
  type OrganizationContext,
} from "./setting-resolution.js";
import { openOperatorSecret } from "./secret-settings.js";
import { NEUTRAL_SITE_NAME } from "./site-identity.js";
import { DATA_EXPORT_TTL_HOURS } from "../../config/constants.js";

/**
 * Admin-editable account-security policy (M20). Thresholds live in Settings — no
 * env var, no redeploy to tune. Values are clamped to safe minimums so a
 * misconfiguration (e.g. 0) can never disable the protection. Defaults follow
 * OWASP guidance: a short, temporary, self-healing lockout — never permanent.
 */

export const SECURITY_MAX_FAILURES_KEY = "security_max_failures";
export const SECURITY_LOCKOUT_MINUTES_KEY = "security_lockout_minutes";
export const TWO_FACTOR_ISSUER_KEY = "two_factor_issuer";
export const TRUSTED_DEVICE_DAYS_KEY = "security_trusted_device_days";
export const STEP_UP_MAX_AGE_MINUTES_KEY = "security_step_up_max_age_minutes";
/**
 * How long after an account's phone number changes a code to that number is
 * not accepted as a step-up. A number that just moved is the number an
 * attacker would have moved it to: a bank's cooling-off period after a phone
 * change is the same rule.
 */
export const STEP_UP_PHONE_COOLDOWN_HOURS_KEY = "security_step_up_phone_cooldown_hours";
export const POW_AFTER_FAILURES_KEY = "security_pow_after_failures";
export const POW_DIFFICULTY_KEY = "security_pow_difficulty";
export const CAPTCHA_PROVIDER_KEY = "security_captcha_provider";
/** How long a built data export stays collectable, in hours (#547 T547.3b). */
export const DATA_EXPORT_TTL_HOURS_KEY = "security_data_export_ttl_hours";
export const CAPTCHA_SECRET_KEY = "security_captcha_secret";
export const LOG_RETENTION_DAYS_KEY = "security_log_retention_days";
/**
 * How long the record of a support operator's READ survives (M64 T64.3).
 *
 * Its own key rather than the security log's, because they answer to different
 * people: the security log is evidence of an attack from outside, and this is
 * evidence of a look from inside. An instance that wants a long window on one
 * of those very often wants a short one on the other.
 */
export const SUPPORT_READ_RETENTION_DAYS_KEY = "support_read_retention_days";

export const DEFAULT_MAX_FAILURES = 5;
export const DEFAULT_LOCKOUT_MINUTES = 15;
/**
 * Shown in a customer's authenticator app. Falls back to the instance's own
 * `site_title` rather than a literal (#121) — an authenticator entry naming
 * another client's brand is both wrong and alarming to the person scanning it.
 */
export const DEFAULT_TWO_FACTOR_ISSUER = NEUTRAL_SITE_NAME;
export const DEFAULT_TRUSTED_DEVICE_DAYS = 30;
export const DEFAULT_STEP_UP_MAX_AGE_MINUTES = 10;
export const DEFAULT_STEP_UP_PHONE_COOLDOWN_HOURS = 24;
export const DEFAULT_POW_AFTER_FAILURES = 3;
export const DEFAULT_POW_DIFFICULTY = 16;
export const DEFAULT_LOG_RETENTION_DAYS = 180;
/** How long an `Idempotency-Key` and its stored answer are remembered (M80 T80.8). */
export const IDEMPOTENCY_RETENTION_DAYS_KEY = "security_idempotency_retention_days";
export const DEFAULT_IDEMPOTENCY_RETENTION_DAYS = 7;

const MIN_MAX_FAILURES = 3;
const MIN_LOCKOUT_MINUTES = 1;

export interface LockoutPolicy {
  maxFailures: number;
  lockoutMinutes: number;
  windowMs: number;
}

function toClampedInt(value: unknown, fallback: number, min: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(Math.floor(n), min);
}

/** How many days a "remember this browser" trusted device lasts (min 1). */
export async function getTrustedDeviceDays(
  organization?: OrganizationContext | null,
): Promise<number> {
  const value = await resolveSettingValue(TRUSTED_DEVICE_DAYS_KEY, organization);
  return toClampedInt(value, DEFAULT_TRUSTED_DEVICE_DAYS, 1);
}

/**
 * How long a built data export stays collectable (#547 T547.3b).
 *
 * A setting rather than a constant because it is a CONTROL an instance tunes:
 * the stored object is one person's entire account, and how long it sits in a
 * bucket is exactly the kind of thing a security review changes. Clamped, and
 * instance-only (#153) for the same reason `gated_download_ttl_hours` is.
 */
export async function getDataExportTtlHours(
  organization?: OrganizationContext | null,
): Promise<number> {
  const value = await resolveSettingValue(DATA_EXPORT_TTL_HOURS_KEY, organization);
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return DATA_EXPORT_TTL_HOURS;
  // An hour is the shortest window somebody could realistically act inside; a
  // fortnight is long enough that anything beyond it is somebody forgetting a
  // copy of an account exists.
  return Math.min(Math.max(Math.floor(parsed), 1), 336);
}

/** How long a step-up (recent re-auth) proof stays valid, in minutes (min 1). */
export async function getStepUpMaxAgeMinutes(
  organization?: OrganizationContext | null,
): Promise<number> {
  const value = await resolveSettingValue(STEP_UP_MAX_AGE_MINUTES_KEY, organization);
  return toClampedInt(value, DEFAULT_STEP_UP_MAX_AGE_MINUTES, 1);
}

/**
 * Hours from when the number was confirmed, or last changed if later, before a
 * code to it counts as a step-up (min 1: never zero).
 */
export async function getStepUpPhoneCooldownHours(
  organization?: OrganizationContext | null,
): Promise<number> {
  const value = await resolveSettingValue(STEP_UP_PHONE_COOLDOWN_HOURS_KEY, organization);
  return toClampedInt(value, DEFAULT_STEP_UP_PHONE_COOLDOWN_HOURS, 1);
}

/** How many days login-attempt rows are kept before the retention sweep prunes them (min 1, GDPR). */
export async function getLogRetentionDays(
  organization?: OrganizationContext | null,
): Promise<number> {
  const value = await resolveSettingValue(LOG_RETENTION_DAYS_KEY, organization);
  return toClampedInt(value, DEFAULT_LOG_RETENTION_DAYS, 1);
}

export interface AntiAutomationConfig {
  powAfterFailures: number;
  difficulty: number;
  captchaProvider: string | null;
  captchaSecret: string | null;
}

/**
 * Anti-automation thresholds (T20.12). Below `powAfterFailures` recent failures
 * login is untouched; at/above it a proof-of-work (or, when a CAPTCHA provider
 * is configured, a CAPTCHA) is demanded before the password is even checked.
 */
export async function getAntiAutomationConfig(
  organization?: OrganizationContext | null,
): Promise<AntiAutomationConfig> {
  const values = await resolveSettingValues(
    [POW_AFTER_FAILURES_KEY, POW_DIFFICULTY_KEY, CAPTCHA_PROVIDER_KEY, CAPTCHA_SECRET_KEY],
    organization,
  );
  const trimmed = (raw: unknown): string | null =>
    typeof raw === "string" && raw.trim() ? raw.trim() : null;
  return {
    powAfterFailures: toClampedInt(
      values.get(POW_AFTER_FAILURES_KEY),
      DEFAULT_POW_AFTER_FAILURES,
      1,
    ),
    // Clamp difficulty to a humane band so a misconfig can't wedge every login.
    difficulty: Math.min(
      toClampedInt(values.get(POW_DIFFICULTY_KEY), DEFAULT_POW_DIFFICULTY, 4),
      24,
    ),
    captchaProvider: trimmed(values.get(CAPTCHA_PROVIDER_KEY)),
    // Opened, not read (#1108): the column holds an envelope, or — on an
    // instance upgraded from before — the bare key, and the provider must be
    // handed the plaintext either way. Still the one overlay read above.
    captchaSecret: openOperatorSecret(values.get(CAPTCHA_SECRET_KEY), CAPTCHA_SECRET_KEY),
  };
}

/** The current soft-lockout thresholds (Settings-driven, clamped, with defaults). */
export async function getLockoutPolicy(
  organization?: OrganizationContext | null,
): Promise<LockoutPolicy> {
  const values = await resolveSettingValues(
    [SECURITY_MAX_FAILURES_KEY, SECURITY_LOCKOUT_MINUTES_KEY],
    organization,
  );
  const maxFailures = toClampedInt(
    values.get(SECURITY_MAX_FAILURES_KEY),
    DEFAULT_MAX_FAILURES,
    MIN_MAX_FAILURES,
  );
  const lockoutMinutes = toClampedInt(
    values.get(SECURITY_LOCKOUT_MINUTES_KEY),
    DEFAULT_LOCKOUT_MINUTES,
    MIN_LOCKOUT_MINUTES,
  );
  return { maxFailures, lockoutMinutes, windowMs: lockoutMinutes * 60_000 };
}

/**
 * The issuer label embedded in the `otpauth://` URI — what the authenticator app
 * shows next to the account. Settings-driven so each white-label instance brands
 * its own; falls back to the default when unset or blank.
 */
export async function getTwoFactorIssuer(
  organization?: OrganizationContext | null,
): Promise<string> {
  const raw = await resolveSettingValue(TWO_FACTOR_ISSUER_KEY, organization);
  const value = typeof raw === "string" ? raw.trim() : "";
  return value.length > 0 ? value : DEFAULT_TWO_FACTOR_ISSUER;
}

export const WEBAUTHN_RP_ID_KEY = "security_webauthn_rp_id";
export const WEBAUTHN_ORIGIN_KEY = "security_webauthn_origin";

export interface WebauthnConfig {
  rpID: string;
  rpName: string;
  origin: string;
}

/**
 * WebAuthn relying-party identity. RP-ID + origin come from Settings (never env)
 * because this white-label backend serves multiple domains — each instance sets
 * its own. Dev/test defaults keep the flow runnable on localhost.
 */
export async function getWebauthnConfig(
  organization?: OrganizationContext | null,
): Promise<WebauthnConfig> {
  const [values, rpName] = await Promise.all([
    resolveSettingValues([WEBAUTHN_RP_ID_KEY, WEBAUTHN_ORIGIN_KEY], organization),
    getTwoFactorIssuer(organization),
  ]);
  const trimmed = (raw: unknown): string | null =>
    typeof raw === "string" && raw.trim() ? raw.trim() : null;
  const rpID = trimmed(values.get(WEBAUTHN_RP_ID_KEY)) ?? "localhost";
  const origin = trimmed(values.get(WEBAUTHN_ORIGIN_KEY)) ?? "http://localhost";
  return { rpID, origin, rpName };
}

/**
 * Whether the customer is told when support signs in as them (M34 T34.1d).
 *
 * A POLICY, not a constant, and default ON. An instance may have a legitimate
 * reason to turn it off — a support desk whose customers have already consented
 * in another channel — and the honest way to express that is a setting somebody
 * decided about, rather than a notification quietly never wired up.
 *
 * When it is off the DECISION is recorded on the audit row, so "the customer was
 * not told" is a fact with a reason attached rather than a silence.
 */
export const IMPERSONATION_NOTIFY_KEY = "impersonation_notify_customer";

export async function shouldNotifyOnSupportAccess(
  organization?: OrganizationContext | null,
): Promise<boolean> {
  const value = await resolveSettingValue(IMPERSONATION_NOTIFY_KEY, organization);
  // Absent means ON. A fresh instance tells its customers.
  return value !== false;
}
