import { firstNameOf } from "../user/addressee.js";
import type { FastifyBaseLogger } from "fastify";
import { contactAddressOf } from "../notifications/contact-address.js";
import { notify } from "../notifications/notify.js";
import { AuditAction, recordAudit } from "../audit/audit.service.js";
import { recordAttempt } from "../security/login-attempt.service.js";
import { revokeOtherSessions } from "../security/session.service.js";
import { countRecentFailures } from "../../repositories/security/login-attempt.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { writeCustomerPassword } from "../../repositories/user/customer-password.repository.js";
import { getLockoutPolicy } from "../settings/security-settings.js";
import { enabledMethods, otpPolicy } from "../settings/auth-settings.js";
import { verifyPassword } from "../../utils/password.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  StepUpRequiredError,
  UnauthorizedError,
  ValidationError,
} from "../../utils/app-error.js";
import { acceptPassword } from "./password-policy.js";
import { signInNameOf } from "./sign-in-name.js";

/**
 * A customer's own password (M81 T81.14).
 *
 * `POST /auth/password` has taken a customer's identifier since M34 and no
 * customer could hold a password: the hash was written for operators only.
 * This is the customer's write, and its removal.
 *
 * ## What proves the person, which is not the same for the two cases
 *
 * - **An account that has a password** proves it. A step-up does not stand in:
 *   the current password is the thing being retired, and knowing it is the
 *   point, exactly as on the operator's own route (#804).
 * - **An account that has none** has nothing to prove by knowing, so it proves
 *   it is recently signed in: a live step-up, which a completed sign-in by a
 *   code opens (M34 T34.6b). A session alone is not enough. A session is what
 *   somebody who took a device or a cookie has, and a password set from one
 *   would be a way in that outlives the session and that its owner does not
 *   know exists.
 *
 * That is also the whole of recovery: a forgotten password is replaced by
 * removing it, or by signing in with a code. There is no reset link, so there
 * is no unauthenticated endpoint that says whether an account exists.
 *
 * ## The guesses are counted where the sign-in door counts them
 *
 * A wrong current password is a failed attempt in the sign-in ledger, under
 * the account's sign-in name and the address it came from, and the instance's
 * lockout (`security_max_failures`, `security_lockout_minutes`) is read before
 * the comparison. Otherwise this route would be a second place to guess the
 * password of a session somebody took, with no limit but the route's own.
 * A locked-out attempt answers what a wrong one answers.
 *
 * ## An operator's password is not changed here
 *
 * The operator's own route asks different questions (an initial password that
 * must be replaced, the panel's step-up policy) and a second writer of the
 * same column would be a way around them. Refused before anything is compared.
 *
 * ## What is never written down
 *
 * The password, its hash and its length are in no log line, no audit entry and
 * no notification. The request's `newPassword` and `currentPassword` are
 * redacted by the logger's own list (`src/config/log-redact.ts`).
 */

type UserRecord = NonNullable<Awaited<ReturnType<typeof findUserById>>>;

/** Whether this instance offers password sign-in at all. The routes are 404 where it does not. */
export async function assertPasswordSignInOffered(): Promise<void> {
  if (!(await enabledMethods()).includes("password")) {
    throw new NotFoundError({ messageKey: "auth.password_sign_in_is_not_offered" });
  }
}

export interface PasswordRequestContext {
  /** Derived by the controller from the proof the request presented, never from the body. */
  stepUpVerified: boolean;
  /** The acting session, which a change keeps while it ends every other. */
  currentSessionId?: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface OwnPasswordState {
  hasPassword: boolean;
}

/** The account behind the session, or the 401 a session whose account is gone gets. */
async function liveAccount(userId: string): Promise<UserRecord> {
  const user = await findUserById(userId);
  if (!user || user.deletedAt || user.status !== "ACTIVE") {
    throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  }
  return user;
}

function assertNotAnOperator(user: UserRecord): void {
  if (user.role !== "CUSTOMER") {
    throw new ForbiddenError({ messageKey: "auth.operator_password_is_changed_in_the_panel" });
  }
}

/** `GET /me/security`: what the account is protected by, as far as this task goes. */
export async function ownPasswordState(userId: string): Promise<OwnPasswordState> {
  const user = await liveAccount(userId);
  return { hasPassword: user.passwordHash !== null };
}

/**
 * Prove the current password, counted and limited as a sign-in is.
 *
 * One refusal for a wrong password and for a locked-out attempt, as the door
 * gives one: an answer that said "locked" would tell whoever is guessing that
 * the next guesses are not being compared at all.
 */
async function assertCurrentPassword(
  user: UserRecord,
  currentPassword: string,
  context: PasswordRequestContext,
  logger?: FastifyBaseLogger,
): Promise<void> {
  const name = signInNameOf(user);
  const refuse = async (reason: "locked" | "bad_password") => {
    await recordAttempt(
      {
        email: name,
        userId: user.id,
        success: false,
        failureReason: reason,
        method: "password",
        context: "customer",
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      },
      logger,
    );
    return new UnauthorizedError({ messageKey: "auth.current_password_incorrect" });
  };

  if (context.ipAddress) {
    const policy = await getLockoutPolicy();
    const since = new Date(Date.now() - policy.windowMs);
    if ((await countRecentFailures(name, context.ipAddress, since)) >= policy.maxFailures) {
      throw await refuse("locked");
    }
  }
  if (!(await verifyPassword(user.passwordHash, currentPassword))) {
    throw await refuse("bad_password");
  }
}

export interface SetOwnPasswordInput {
  newPassword: string;
  currentPassword?: string;
}

export interface SetOwnPasswordResult extends OwnPasswordState {
  /** How many other sessions of the account the change ended. */
  sessionsRevoked: number;
}

/**
 * Set a first password, or replace the one the account has.
 *
 * In order: who may (not an operator), the proof, the policy, one conditional
 * write, then the consequences. Nothing is written before the policy has
 * accepted the password, and the consequences follow only a write that
 * happened.
 */
export async function setOwnPassword(
  userId: string,
  input: SetOwnPasswordInput,
  context: PasswordRequestContext,
  logger?: FastifyBaseLogger,
): Promise<SetOwnPasswordResult> {
  const user = await liveAccount(userId);
  assertNotAnOperator(user);

  const previousHash = user.passwordHash;
  if (previousHash !== null) {
    if (input.currentPassword === undefined) {
      throw new ValidationError(
        { currentPassword: "auth.current_password_required" },
        { messageKey: "auth.current_password_required" },
      );
    }
    await assertCurrentPassword(user, input.currentPassword, context, logger);
  } else if (!context.stepUpVerified) {
    throw new StepUpRequiredError();
  }

  // Through the policy, not around it: the one door every password write
  // takes (`password-writes.test.ts`). 422 with the key of the rule it broke.
  const passwordHash = await acceptPassword(input.newPassword, user.id);

  if (!(await writeCustomerPassword(user.id, previousHash, passwordHash))) {
    throw new ConflictError({ messageKey: "auth.password_changed_meanwhile" });
  }

  // Every OTHER session, at once (#805, #864): changing a password is what a
  // person does when they think somebody else has it, and setting a first one
  // from a session nobody else should have is the same moment. This one stays:
  // a person signed out by their own change learns not to make it.
  const sessionsRevoked = await revokeOtherSessions(user.id, context.currentSessionId);

  await notify(
    "account.password_changed",
    {
      firstName: firstNameOf(user),
      at: new Date().toISOString(),
      sessionsEnded: String(sessionsRevoked),
    },
    { user: contactAddressOf(user), dedupeKey: `password-changed-${user.id}-${Date.now()}` },
  );

  await recordAudit(
    {
      actorId: user.id,
      action:
        previousHash === null ? AuditAction.AccountPasswordSet : AuditAction.AccountPasswordChange,
      targetType: "user",
      targetId: user.id,
      metadata: { ipAddress: context.ipAddress ?? null, sessionsRevoked },
    },
    logger,
  );

  return { hasPassword: true, sessionsRevoked };
}

/**
 * Whether a sign-in code could reach this account: the instance signs people
 * in by code, and the account has an address or a number of a kind it sends
 * codes to.
 *
 * Asked of the settings as they are now. An outside identity does not count
 * (M81 T81.11): it is a way in only through the system that vouches for it,
 * and it is not something a person can ask this instance to send a code to.
 */
async function aCodeCouldReach(user: UserRecord): Promise<boolean> {
  if (!(await enabledMethods()).includes("otp")) return false;
  const { identifiers } = await otpPolicy();
  return (
    (user.email !== null && identifiers.includes("email")) ||
    (user.phone !== null && identifiers.includes("phone"))
  );
}

/**
 * Remove the password: back to codes only.
 *
 * Behind a fresh step-up at the route. Refused where a code could not reach
 * the account, because the password is then the only thing the person can
 * sign in with from memory, and removing it would be closing the account
 * without saying so. An account with no password answers what it would have
 * answered after a removal, and nothing is recorded or sent.
 *
 * ## The account is told, and nobody is signed out
 *
 * The owner's answer to the M81 review's Q4. A removal is what a person does
 * after forgetting a password, from the one session they have; ending their
 * other sessions would punish that. It is also what somebody does from a
 * session they took, so the account hears of it: `account.password_removed`,
 * a security notice its holder cannot switch off, addressed by ACCOUNT so that
 * one with a phone and no email is reached by a kind that needs no address.
 * After the write and only for a write that happened.
 */
export async function removeOwnPassword(
  userId: string,
  context: PasswordRequestContext,
  logger?: FastifyBaseLogger,
): Promise<OwnPasswordState> {
  const user = await liveAccount(userId);
  assertNotAnOperator(user);
  if (user.passwordHash === null) return { hasPassword: false };

  if (!(await aCodeCouldReach(user))) {
    throw new ConflictError({ messageKey: "auth.password_is_the_only_way_in" });
  }
  if (!(await writeCustomerPassword(user.id, user.passwordHash, null))) {
    throw new ConflictError({ messageKey: "auth.password_changed_meanwhile" });
  }

  await notify(
    "account.password_removed",
    { firstName: firstNameOf(user), at: new Date().toISOString() },
    { accounts: user.id, dedupeKey: `password-removed-${user.id}-${Date.now()}` },
  );

  await recordAudit(
    {
      actorId: user.id,
      action: AuditAction.AccountPasswordRemove,
      targetType: "user",
      targetId: user.id,
      metadata: { ipAddress: context.ipAddress ?? null },
    },
    logger,
  );

  return { hasPassword: false };
}
