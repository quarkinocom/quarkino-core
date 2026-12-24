import {
  DEFAULT_IDEMPOTENCY_RETENTION_DAYS,
  DEFAULT_LOCKOUT_MINUTES,
  DEFAULT_LOG_RETENTION_DAYS,
  DEFAULT_MAX_FAILURES,
  DEFAULT_POW_AFTER_FAILURES,
  DEFAULT_POW_DIFFICULTY,
  DEFAULT_STEP_UP_MAX_AGE_MINUTES,
  DEFAULT_STEP_UP_PHONE_COOLDOWN_HOURS,
  DEFAULT_TRUSTED_DEVICE_DAYS,
  DEFAULT_TWO_FACTOR_ISSUER,
} from "../settings/security-settings.js";
import { DATA_EXPORT_TTL_HOURS } from "../../config/constants.js";
import {
  DEFAULT_SIGN_IN_RISK,
  SIGN_IN_RISK_ADMIN_KEY,
  SIGN_IN_RISK_CUSTOMER_KEY,
  SIGN_IN_RISK_LEVELS,
} from "../settings/sign-in-risk-settings.js";

import type { SettingSpec } from "../settings/setting-specs.js";
import { defineSettings } from "../settings/reference-data.js";

/** The closed set, as the panel's own vocabulary. */
const SIGN_IN_RISK_OPTIONS = SIGN_IN_RISK_LEVELS.map((value) => ({
  value,
  label:
    value === "OFF"
      ? "Off — signals are not evaluated"
      : value === "NOTIFY"
        ? "Notify — tell the account holder; never block"
        : "Challenge — a second factor when somebody was guessing",
}));

/**
 * The `security` settings group (M20; moved from `prisma/seed/security.ts` in
 * M71 T71.3): the admin-editable knobs for the account security engine. The
 * values match the code defaults, so the rows only make them visible and
 * tunable in the panel. `two_factor_policy` is JSON in a TEXT setting (a
 * setting has no JSON type), read by the policy resolver; a blank captcha
 * provider means proof of work is used.
 */
type Declared = Omit<SettingSpec, "group" | "sortOrder" | "isPublic">;

export function securitySettingSpecs(): SettingSpec[] {
  const specs: Declared[] = [
    {
      key: "two_factor_policy",
      label: "Two-factor policy per role (JSON: off | optional | required)",
      type: "TEXT",
      // Keyed by ROLE KEY since #537; the two upper-case keys are `UserRole`
      // values and answer the broader "any admin" / "any customer" question.
      // The developer tier defaults to `required` — the highest-privilege
      // account always carries a second factor.
      value: JSON.stringify({
        developer: "required",
        super_admin: "optional",
        ADMIN: "optional",
        CUSTOMER: "off",
      }),
    },
    {
      key: "two_factor_issuer",
      label: "2FA issuer (authenticator label)",
      type: "TEXT",
      value: DEFAULT_TWO_FACTOR_ISSUER,
    },
    {
      key: "security_max_failures",
      label: "Lockout: failures before lock",
      type: "NUMBER",
      value: DEFAULT_MAX_FAILURES,
    },
    {
      key: "security_lockout_minutes",
      label: "Lockout: window (minutes)",
      type: "NUMBER",
      value: DEFAULT_LOCKOUT_MINUTES,
    },
    {
      key: "security_log_retention_days",
      label: "Login-attempt retention (days, GDPR)",
      type: "NUMBER",
      value: DEFAULT_LOG_RETENTION_DAYS,
    },
    {
      key: "security_data_export_ttl_hours",
      label: "Data export: how long the file stays collectable (hours)",
      type: "NUMBER",
      value: DATA_EXPORT_TTL_HOURS,
    },
    {
      key: "security_trusted_device_days",
      label: "Trusted device lifetime (days)",
      type: "NUMBER",
      value: DEFAULT_TRUSTED_DEVICE_DAYS,
    },
    {
      key: "security_step_up_max_age_minutes",
      label: "Step-up proof lifetime (minutes)",
      type: "NUMBER",
      value: DEFAULT_STEP_UP_MAX_AGE_MINUTES,
    },
    {
      key: "security_step_up_phone_cooldown_hours",
      label:
        "Step-up by a code to the phone: hours from when the number was confirmed, or last changed if later, before it counts",
      type: "NUMBER",
      value: DEFAULT_STEP_UP_PHONE_COOLDOWN_HOURS,
    },
    // M64 T64.5 (D64.5, D64.5a) — how hard the instance looks at a sign-in that
    // does not resemble the account's own past. One key per context, because
    // the owner's requirement is that an instance may want this for operators
    // and not for customers.
    //
    // 🔴 The customer default is OFF, and it is a volume decision rather than a
    // timid one: a weak signal fires for almost every user at least once — a
    // first device is what every first sign-in is — so a shop that turns this on
    // blind mails a large fraction of its customers in week one, they learn to
    // ignore it, and the notification is then worth nothing while still costing
    // money. See `sign-in-risk-settings.ts` for the whole argument.
    {
      key: SIGN_IN_RISK_ADMIN_KEY,
      label: "Suspicious sign-in: operators",
      type: "SELECT",
      value: DEFAULT_SIGN_IN_RISK.admin,
      config: { options: SIGN_IN_RISK_OPTIONS },
    },
    {
      key: SIGN_IN_RISK_CUSTOMER_KEY,
      label: "Suspicious sign-in: customers",
      type: "SELECT",
      value: DEFAULT_SIGN_IN_RISK.customer,
      config: { options: SIGN_IN_RISK_OPTIONS },
    },
    {
      key: "security_pow_after_failures",
      label: "Anti-automation: failures before PoW",
      type: "NUMBER",
      value: DEFAULT_POW_AFTER_FAILURES,
    },
    {
      key: "security_pow_difficulty",
      label: "Anti-automation: PoW difficulty (leading zero bits)",
      type: "NUMBER",
      value: DEFAULT_POW_DIFFICULTY,
    },
    {
      key: "security_captcha_provider",
      label: "CAPTCHA provider (blank = use PoW)",
      type: "TEXT",
      value: "",
    },
    { key: "security_captcha_secret", label: "CAPTCHA provider secret", type: "TEXT", value: "" },
    {
      key: "security_webauthn_rp_id",
      label: "WebAuthn RP-ID (this instance's domain)",
      type: "TEXT",
      value: "",
    },
    {
      key: "security_webauthn_origin",
      label: "WebAuthn origin (https://your-domain)",
      type: "TEXT",
      value: "",
    },
    // Last, so no setting an instance already has changes its place.
    {
      key: "security_idempotency_retention_days",
      label: "Idempotency-Key: how long a key and its answer are remembered (days)",
      type: "NUMBER",
      value: DEFAULT_IDEMPOTENCY_RETENTION_DAYS,
    },
  ];
  return specs.map((spec, sortOrder) => ({
    ...spec,
    group: "security",
    isPublic: false,
    sortOrder,
  }));
}

/** The security settings, as the kernel's reference data. */
export const securitySettings = defineSettings({
  key: "security.settings",
  owner: "kernel",
  description: "The account security engine's settings, at the code's defaults.",
  since: "1.0.0",
  rows: () => securitySettingSpecs().map((spec) => ({ spec, value: spec.value })),
});
