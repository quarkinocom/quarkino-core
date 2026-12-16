import { randomBytes } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import { resolveSettingValues } from "../settings/setting-resolution.js";
import { hashPassword, verifyPassword } from "../../utils/password.js";
import { ValidationError } from "../../utils/app-error.js";
import {
  AUTH_PASSWORD_MAX_LENGTH_KEY,
  AUTH_PASSWORD_MIN_LENGTH_KEY,
  PASSWORD_MAX_LENGTH_BOUNDS,
  passwordMaxLengthFrom,
  passwordMinLengthFrom,
} from "../settings/auth-settings.js";
import { COMMON_PASSWORDS } from "./common-passwords.js";

/**
 * One password policy, enforced server-side, described to the client
 * (M34 T34.4c).
 *
 * The admin path had a `minLength: 8` in a request schema and nothing else.
 * That is a rule, but it is not a policy: it cannot be changed without a
 * deploy, it cannot say WHICH rule was broken, and nothing else that writes a
 * password goes near it. This is the object, and every write goes through it.
 *
 * ## A keyed error naming the rule, not a generic refusal
 *
 * "Password invalid" makes somebody guess. Each rule has its own message key,
 * so a client can say exactly what is wrong in the person's own language — and
 * the test asserts one refusal per rule rather than one refusal for all of
 * them, because a check that only ever fired for length would pass a single
 * combined assertion.
 *
 * ## The breach check is OFFLINE, and that is the recorded decision
 *
 * AC5 asks what happens when the breach check is unavailable. The answer is
 * that it cannot be: the list is bundled, so there is no network call in the
 * password-change path and no availability question to answer. That is the
 * decision — an online service in this path would be a latency dependency on
 * every password change and an outage that stops people moving to a SAFER
 * password.
 *
 * If an online provider is ever added, it must fail **OPEN** for the same
 * reason: refusing to let somebody change their password because a
 * breach-checking service is down leaves them on the password that prompted
 * them to change it.
 */

export const PASSWORD_MAX_LENGTH_KEY = AUTH_PASSWORD_MAX_LENGTH_KEY;
export const PASSWORD_REQUIRE_CLASSES_KEY = "auth_password_require_classes";
export const PASSWORD_REUSE_WINDOW_KEY = "auth_password_reuse_window";
export const PASSWORD_EXPIRY_DAYS_KEY = "auth_password_expiry_days";
export const PASSWORD_BREACH_CHECK_KEY = "auth_password_breach_check";

/**
 * Safe defaults, and "safe" here means "what the instance already did".
 *
 * Only the minimum length is on. Character classes, a reuse window and expiry
 * are all OFF by default: switching them on for every existing deployment at
 * upgrade would lock people out of accounts to enforce a rule nobody chose.
 * The breach check is on, because it costs nothing and refuses only passwords
 * that are already public.
 */
export interface PasswordPolicy {
  minLength: number;
  maxLength: number;
  /** Require an upper case letter, a lower case letter, a digit and a symbol. */
  requireClasses: boolean;
  /** How many previous passwords may not be reused. 0 disables the check. */
  reuseWindow: number;
  /** Days before a password must be changed. 0 disables expiry. */
  expiryDays: number;
  breachCheck: boolean;
}

const DEFAULTS: Omit<PasswordPolicy, "minLength"> = {
  maxLength: PASSWORD_MAX_LENGTH_BOUNDS.fallback,
  requireClasses: false,
  reuseWindow: 0,
  expiryDays: 0,
  breachCheck: true,
};

function intOf(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.floor(parsed), min), max);
}

function boolOf(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export async function resolvePasswordPolicy(): Promise<PasswordPolicy> {
  const rows = await resolveSettingValues([
    AUTH_PASSWORD_MIN_LENGTH_KEY,
    PASSWORD_MAX_LENGTH_KEY,
    PASSWORD_REQUIRE_CLASSES_KEY,
    PASSWORD_REUSE_WINDOW_KEY,
    PASSWORD_EXPIRY_DAYS_KEY,
    PASSWORD_BREACH_CHECK_KEY,
  ]);
  const byKey = rows;

  return {
    // Never below eight, whatever the row holds (the M81 review's Q5): the
    // setting raises the minimum and cannot lower it.
    minLength: passwordMinLengthFrom(byKey.get(AUTH_PASSWORD_MIN_LENGTH_KEY)),
    maxLength: passwordMaxLengthFrom(byKey.get(PASSWORD_MAX_LENGTH_KEY)),
    requireClasses: boolOf(byKey.get(PASSWORD_REQUIRE_CLASSES_KEY), DEFAULTS.requireClasses),
    // Bounded: a window nobody can satisfy is a lock-out with a policy's name on
    // it, and every entry costs one argon2 comparison per change.
    reuseWindow: intOf(byKey.get(PASSWORD_REUSE_WINDOW_KEY), DEFAULTS.reuseWindow, 0, 24),
    expiryDays: intOf(byKey.get(PASSWORD_EXPIRY_DAYS_KEY), DEFAULTS.expiryDays, 0, 3650),
    breachCheck: boolOf(byKey.get(PASSWORD_BREACH_CHECK_KEY), DEFAULTS.breachCheck),
  };
}

/** Which rule a password broke, as a message key. Null means it broke none. */
export function ruleViolated(password: string, policy: PasswordPolicy): string | null {
  if (password.length < policy.minLength) return "auth.password_too_short";
  if (password.length > policy.maxLength) return "auth.password_too_long";
  if (policy.requireClasses) {
    if (!/[a-z]/.test(password)) return "auth.password_needs_lower_case";
    if (!/[A-Z]/.test(password)) return "auth.password_needs_upper_case";
    if (!/\d/.test(password)) return "auth.password_needs_a_digit";
    if (!/[^A-Za-z0-9]/.test(password)) return "auth.password_needs_a_symbol";
  }
  if (policy.breachCheck && COMMON_PASSWORDS.has(password.toLowerCase())) {
    return "auth.password_is_known_to_be_breached";
  }
  return null;
}

/** A generated password's length: 192 random bits, whatever the policy's floor. */
const GENERATED_LENGTH = 32;

/**
 * A password the instance's policy accepts, for an account nobody typed one
 * for: bootstrap's first owner, a demo recipe's staff (M71 T71.6, T71.8).
 * Checked against the policy rather than assumed to pass it: an instance whose
 * operator requires character classes would otherwise have `acceptPassword`
 * refuse bootstrap's own password, and the install would stop at its last step.
 */
export function generatePassword(policy: PasswordPolicy): string {
  const length = Math.min(Math.max(GENERATED_LENGTH, policy.minLength), policy.maxLength);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const candidate = randomBytes(Math.ceil((length * 3) / 4))
      .toString("base64url")
      .slice(0, length);
    if (!ruleViolated(candidate, policy)) return candidate;
  }
  throw new Error("No generated password met the password policy in 100 attempts.");
}

/**
 * Refuse a password that breaks the policy, or that the account used recently.
 *
 * `userId` is optional because a password can be set for an account that does
 * not exist yet — an operator creating an admin. There is no history to check
 * in that case, and pretending otherwise would be a query for nothing.
 */
/**
 * Newest first, with the id as tiebreaker (#697).
 *
 * Both queries below take the newest `reuseWindow` rows out of a table whose
 * only sort key is a timestamp, and a password change writes ONE row and then
 * prunes on the same instant. Two rows sharing a `createdAt` — which is what
 * `INSERT` then `SELECT` inside one request looks like, and what two writers
 * racing produce whenever ids are minted in the process rather than by the
 * database — leave Postgres free to return either order, and to return a
 * DIFFERENT order to the two callers.
 *
 * The consequences are not symmetrical. On the prune, an arbitrary tiebreak
 * evicts a row it meant to keep: recoverable, and visible afterwards as a
 * history one short. On the reuse check it decides whether a password the
 * person used last week is inside the window, and that check DELETES NOTHING
 * AND WRITES NOTHING — a wrong answer leaves no artefact at all, and no later
 * query can establish that it happened. The absence of the artefact is the
 * severity, which is why `password-reuse-window.test.ts` asserts on the refusal
 * rather than on a row count.
 *
 * `id` is a cuid, so ordering by it is total. `@@index([userId, createdAt])`
 * still serves the query: the tiebreak only sorts within a tied group.
 *
 * `visitor-salt.service.ts` reached the same conclusion for the same reason and
 * is the site somebody already got right.
 */
const NEWEST_FIRST = [{ createdAt: "desc" as const }, { id: "desc" as const }];

export async function assertPasswordAcceptable(
  password: string,
  userId?: string,
): Promise<PasswordPolicy> {
  const policy = await resolvePasswordPolicy();

  const broken = ruleViolated(password, policy);
  if (broken) {
    throw new ValidationError({ password: broken }, { messageKey: broken });
  }

  // The password the account holds now is never a new one, whatever the reuse
  // window says: the window may be 0, and the password bootstrap generated or a
  // promoter chose never entered the history. Without this, "changing" an
  // initial password to itself would let it become the long-term one
  // (IDEA-71.1, ASVS 5.0 6.4.1).
  if (userId) {
    const account = await prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    if (account?.passwordHash && (await verifyPassword(account.passwordHash, password))) {
      throw new ValidationError(
        { password: "auth.new_password_must_differ" },
        { messageKey: "auth.new_password_must_differ" },
      );
    }
  }

  if (userId && policy.reuseWindow > 0) {
    const recent = await prisma.passwordHistory.findMany({
      where: { userId },
      orderBy: NEWEST_FIRST,
      take: policy.reuseWindow,
      select: { hash: true },
    });
    for (const entry of recent) {
      if (await verifyPassword(entry.hash, password)) {
        throw new ValidationError(
          { password: "auth.password_was_used_recently" },
          { messageKey: "auth.password_was_used_recently" },
        );
      }
    }
  }

  return policy;
}

/**
 * Hash a password after checking it, and record it in the history.
 *
 * The single door. Every write goes through here, so a caller cannot set a
 * password that skipped the policy by reaching for `hashPassword` directly —
 * and `password-writes.test.ts` is the rule that says so.
 */
export async function acceptPassword(password: string, userId?: string): Promise<string> {
  const policy = await assertPasswordAcceptable(password, userId);
  const hash = await hashPassword(password);

  if (userId && policy.reuseWindow > 0) {
    await prisma.passwordHistory.create({ data: { userId, hash } });
    // Keep the window, not the archive. Rows beyond it answer no question and
    // are simply more hashes to hold.
    const keep = await prisma.passwordHistory.findMany({
      where: { userId },
      orderBy: NEWEST_FIRST,
      take: policy.reuseWindow,
      select: { id: true },
    });
    await prisma.passwordHistory.deleteMany({
      where: { userId, id: { notIn: keep.map((row) => row.id) } },
    });
  }

  return hash;
}

/**
 * Is this account's password overdue?
 *
 * An account with no password, or one whose age was never recorded, is not
 * overdue: it has nothing to be overdue about. Expiry off means never.
 */
export function passwordExpired(
  user: { passwordHash: string | null; passwordChangedAt: Date | null },
  policy: PasswordPolicy,
  now: Date = new Date(),
): boolean {
  if (policy.expiryDays <= 0) return false;
  if (!user.passwordHash || !user.passwordChangedAt) return false;
  const age = now.getTime() - user.passwordChangedAt.getTime();
  return age > policy.expiryDays * 24 * 60 * 60 * 1000;
}
