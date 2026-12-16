import { resolveSettingValue, type OrganizationContext } from "./setting-resolution.js";

/**
 * How hard an instance looks at a suspicious sign-in (M64 T64.5, D64.5).
 *
 * ## A setting, per CONTEXT, on a dimension that already exists
 *
 * The owner's requirement: one project wants none of this, a financial one
 * wants all of it, a third wants it for operators only. `LoginAttempt.context`
 * already records `admin` or `customer`, so the discrimination asked for is a
 * column the table has carried since M20 — no new dimension, no new record.
 *
 * ## 🔴 The defaults are asymmetric, and the reason is notification volume
 *
 * `admin` → `CHALLENGE`. Few accounts, high value, low volume, and operators
 * can reasonably be expected to hold a second factor. Challenging them by
 * default costs little and protects the accounts worth attacking.
 *
 * `customer` → `OFF`, and that is not timidity. **A weak signal fires for
 * almost every user at least once**: the first sign-in from a device is what
 * happens the first time anybody signs in at all, and again on every new phone.
 * Turned on blind, a busy shop sends "was this you?" to a large fraction of its
 * customers in week one, they learn to ignore it, and then the notification is
 * worth nothing while still costing money — the metered-provider policy applies
 * to every one of them.
 *
 * This is the rule T59.3 AC 4 and T63.3 both state in their own domains: **an
 * alert that arrives too often is turned off, and after that it is worse than
 * never having existed.** The shop's own numbers are the only way to know its
 * threshold, and nobody can supply them in advance. So: shipped off for
 * customers, turned on deliberately by an owner who has looked at their own
 * sign-in patterns.
 */

/** The closed set of levels. An operator selects one; they do not invent one. */
export const SIGN_IN_RISK_LEVELS = ["OFF", "NOTIFY", "CHALLENGE"] as const;
export type SignInRiskLevel = (typeof SIGN_IN_RISK_LEVELS)[number];

/** Which surface signed in. The dimension `LoginAttempt.context` already carries. */
export type SignInRiskContext = "admin" | "customer";

export const SIGN_IN_RISK_ADMIN_KEY = "sign_in_risk_admin";
export const SIGN_IN_RISK_CUSTOMER_KEY = "sign_in_risk_customer";

/** One key per context, so the two resolve independently (AC 11). */
export const SIGN_IN_RISK_KEYS: Readonly<Record<SignInRiskContext, string>> = {
  admin: SIGN_IN_RISK_ADMIN_KEY,
  customer: SIGN_IN_RISK_CUSTOMER_KEY,
};

/** 🔴 D64.5a. See the header for why the customer default is `OFF`. */
export const DEFAULT_SIGN_IN_RISK: Readonly<Record<SignInRiskContext, SignInRiskLevel>> = {
  admin: "CHALLENGE",
  customer: "OFF",
};

function parse(value: unknown, fallback: SignInRiskLevel): SignInRiskLevel {
  const candidate = typeof value === "string" ? value.toUpperCase() : "";
  return (SIGN_IN_RISK_LEVELS as readonly string[]).includes(candidate)
    ? (candidate as SignInRiskLevel)
    : fallback;
}

/**
 * The level for one context.
 *
 * An unset or unrecognised value falls back to the DEFAULT rather than to
 * `OFF`. That direction is deliberate: a typo in the settings table must not
 * quietly disable the protection on the admin surface, which is the one shipped
 * on. The closed set above is what makes the fallback rare enough to be safe.
 */
export async function signInRiskLevel(
  context: SignInRiskContext,
  organization?: OrganizationContext | null,
): Promise<SignInRiskLevel> {
  const value = await resolveSettingValue(SIGN_IN_RISK_KEYS[context], organization);
  return parse(value, DEFAULT_SIGN_IN_RISK[context]);
}
