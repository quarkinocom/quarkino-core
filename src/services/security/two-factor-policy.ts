import { liveGrantFilter } from "../authz/grant-expiry.js";
import type { UserRole } from "../../generated/prisma/enums.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { prisma } from "../../database/prisma.js";
import { userHasWebAuthn } from "./webauthn.service.js";
import { isFeatureEnabled } from "../features/feature-state.js";

/**
 * The role-based 2FA policy (M20 T20.5, re-keyed in #537).
 *
 * A single Settings entry (`two_factor_policy`) holds a JSON map of role → mode:
 *
 *     { "developer": "required", "super_admin": "optional",
 *       "ADMIN": "optional", "CUSTOMER": "off" }
 *
 * The keys used to be `AdminRole` enum values. Roles are rows now, so they are
 * **role keys**; the two upper-case keys are `UserRole` values and stay, because
 * they answer the broader "any admin" / "any customer" question. The two
 * namespaces cannot collide: role keys are lower-snake by construction.
 *
 * ## Several roles, one answer
 *
 * A user may hold more than one role, which the enum could not express, so the
 * combining rule is stated rather than inherited: **the strongest mode among
 * the roles that have an entry wins** (`required` > `optional` > `off`). A role
 * with no entry contributes nothing — it does not vote `off` — so a custom role
 * an operator invents never weakens the policy of a role they also hold. If no
 * role has an entry at all, the broader `UserRole` entry answers, and failing
 * that the default `off`.
 *
 * Strongest-wins is the conservative direction on purpose: the failure mode of
 * being too strict is an operator enrolling a second factor they did not have
 * to; the failure mode of being too lax is a privileged account without one.
 *
 * Crucially the policy is **only surfaced** — resolved and returned to the
 * frontend, never enforced as a server-side lock (owner decision "قفل نکن").
 */

export const TWO_FACTOR_POLICY_KEY = "two_factor_policy";

export type TwoFactorMode = "off" | "optional" | "required";

const MODES: readonly TwoFactorMode[] = ["off", "optional", "required"];
const DEFAULT_MODE: TwoFactorMode = "off";

export interface TwoFactorPrincipal {
  role: UserRole;
  /** The keys of the roles this principal holds. Empty for a customer. */
  roleKeys?: readonly string[];
}

export interface TwoFactorStatus {
  /** Whether the account has an active second factor enrolled: a TOTP or a passkey. */
  enabled: boolean;
  /** Whether at least one passkey is enrolled: when a passkey step-up can be offered (#172). */
  hasPasskey: boolean;
  /** The policy the frontend should apply for this account. */
  policy: TwoFactorMode;
}

function isMode(value: unknown): value is TwoFactorMode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

/**
 * Reads the policy map from Settings, tolerating either a JSON string (the
 * TEXT-typed setting) or an already-parsed object. Any malformed value degrades
 * to an empty map, i.e. everyone falls back to the `off` default — a missing or
 * broken policy can never accidentally demand 2FA.
 */
async function loadPolicyMap(): Promise<Record<string, TwoFactorMode>> {
  const row = await resolveSettingValue(TWO_FACTOR_POLICY_KEY);
  if (row === undefined || row === null) {
    return {};
  }

  let parsed: unknown = row;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return {};
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }

  const map: Record<string, TwoFactorMode> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (isMode(value)) {
      map[key] = value;
    }
  }
  return map;
}

/** Ordered weakest to strongest, so "strongest wins" is an index comparison. */
const STRENGTH: readonly TwoFactorMode[] = ["off", "optional", "required"];

/** The stronger of two modes. */
function strongest(a: TwoFactorMode, b: TwoFactorMode): TwoFactorMode {
  return STRENGTH.indexOf(a) >= STRENGTH.indexOf(b) ? a : b;
}

/**
 * The effective 2FA mode for a principal.
 *
 * Most-specific wins: the roles the principal holds decide, and among those the
 * strongest entry does. A role with no entry is silent, so it can never drag a
 * stronger sibling down. Only when NO role has an entry does the broader
 * `UserRole` key answer, and failing that the default.
 */
export async function resolvePolicyFor(principal: TwoFactorPrincipal): Promise<TwoFactorMode> {
  const map = await loadPolicyMap();

  let fromRoles: TwoFactorMode | null = null;
  for (const key of principal.roleKeys ?? []) {
    const mode = map[key];
    if (isMode(mode)) fromRoles = fromRoles === null ? mode : strongest(fromRoles, mode);
  }
  if (fromRoles !== null) return fromRoles;

  const byRole = map[principal.role];
  return isMode(byRole) ? byRole : DEFAULT_MODE;
}

/**
 * The role keys a user holds — what `resolvePolicyFor` needs about them.
 *
 * Expired assignments excluded (#150): a lapsed grant must not go on imposing
 * its role's 2FA requirement, which would be a person locked out of their own
 * account by a role they no longer hold.
 */
export async function roleKeysOf(userId: string): Promise<string[]> {
  const rows = await prisma.roleAssignment.findMany({
    where: { userId, ...liveGrantFilter() },
    select: { role: { select: { key: true } } },
  });
  return rows.map((r) => r.role.key);
}

/**
 * Combines the enrolment flag with the resolved policy — the exact shape
 * surfaced on `/me`-style and login responses.
 */
export async function resolveTwoFactorStatus(user: {
  id: string;
  role: UserRole;
  twoFactorEnabledAt?: Date | null;
}): Promise<TwoFactorStatus> {
  // A customer holds no roles, so skip the query rather than asking for an
  // answer that is always empty.
  const roleKeys = user.role === "ADMIN" ? await roleKeysOf(user.id) : [];
  const policy = await resolvePolicyFor({ role: user.role, roleKeys });
  // A passkey is a second factor as a TOTP is: the same question sign-in asks
  // (`userRequiresSecondFactor`), so a passkey-only account is not shown as
  // unprotected (#127).
  const hasPasskey = await userHasWebAuthn(user.id);
  const enabled = Boolean(user.twoFactorEnabledAt) || hasPasskey;
  // With `two_factor` off, enrolment answers 404 (M72 T72.9), so a policy that
  // asks an account with no factor to enrol is one it cannot meet: surfaced,
  // it would hold a person on a prompt whose every button fails. The toggle
  // refuses to switch 2FA off while a role requires it; a role set to require
  // it afterwards reaches here. An account that has a factor keeps its answer.
  if (!enabled && policy !== "off" && !(await isFeatureEnabled("two_factor"))) {
    return { enabled, hasPasskey, policy: "off" };
  }
  return { enabled, hasPasskey, policy };
}
