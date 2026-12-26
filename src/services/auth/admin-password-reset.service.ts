import { firstNameOf } from "../user/addressee.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import {
  ADMIN_PASSWORD_RESET_COOLDOWN_MINUTES,
  ADMIN_PASSWORD_RESET_TTL_MINUTES,
} from "../../config/constants.js";
import { acceptPassword, generatePassword, resolvePasswordPolicy } from "./password-policy.js";
import { AuditAction, recordAudit } from "../audit/audit.service.js";
import { BadRequestError } from "../../utils/app-error.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../utils/crypto.js";
import { isExpired } from "../authz/grant-expiry.js";
import { normalise } from "./identifiers.js";
import { notify } from "../notifications/notify.js";
import {
  consumePasswordReset,
  findUserByEmail,
  findUserByPasswordResetToken,
  giveAdminInitialPassword,
  setPasswordReset,
} from "../../repositories/user/user.repository.js";
import { revokeAllRefreshTokensForUser } from "../../repositories/auth/refresh-token.repository.js";
import type { FastifyBaseLogger } from "fastify";

/**
 * Password recovery for an administrator (#803).
 *
 * The whole admin authentication surface was four endpoints, every one of them
 * assuming a live session. An admin who forgot their password had no path back
 * in: another admin edited the row, or somebody opened the database. On a
 * single-admin white-label instance — the deployment shape this backend exists
 * for — there was no path at all, and #804 made that a permanent lockout rather
 * than an inconvenience, because a borrowed cookie could move the login address
 * to somewhere the owner could not read.
 *
 * ## Two endpoints, and the first one tells you nothing
 *
 * `POST /admin/auth/password-reset` answers identically for an address with an
 * account and one without: same status, same body, same work. This is the same
 * rule the OTP sign-in path follows, and the reason is that the endpoint is
 * unauthenticated — a caller who could tell the two apart would have a
 * directory of every administrator on the instance, which is a better starting
 * point for an attack than any password guess.
 *
 * "Same timing class" is defined in §9.4 of the wave document and it is not a
 * claim of constant time: neither branch does anything whose cost is visible
 * above ordinary request noise. Specifically, NOTHING here hashes a password —
 * the argon2 call happens only on completion, where the caller already holds the
 * token — and the mail is enqueued rather than sent. Both branches are one
 * indexed lookup; the eligible one adds one small write.
 *
 * ## What is deliberately NOT here
 *
 * **The M64 first-factor lockout is neither read nor cleared.** Not reading it
 * is what makes a reset a way back in rather than a second door that is also
 * locked. Not clearing it is what stops the reset becoming a way AROUND it: a
 * lockout is a statement about a stream of guesses from somewhere, and it
 * expires on its own. A failed completion does NOT call `recordAttempt` either,
 * which is the other half — otherwise anybody could lock an administrator out of
 * sign-in by posting nonsense tokens at this endpoint, turning a recovery path
 * into a denial of service. Recorded in §9.5.
 */

/** How the request endpoint answers. It is the same object either way. */
export interface AdminPasswordResetRequestResult {
  /** Always true. Present so the response body is a statement, not an empty 200. */
  accepted: true;
}

export interface RequestAdminPasswordResetParams {
  email: string;
  /** Base URL of the PANEL, so the link lands on the screen that takes a password. */
  resetUrlBase: string;
  ipAddress?: string;
  userAgent?: string;
}

export async function requestAdminPasswordReset(
  params: RequestAdminPasswordResetParams,
  logger?: FastifyBaseLogger,
): Promise<AdminPasswordResetRequestResult> {
  // The same normalisation every lookup and every write uses (T34.4b). An
  // address normalised one way here and another way at sign-in is an account
  // nobody can reach.
  const email = normalise("email", params.email);
  if (email) {
    await openResetIfEligible(email, params, logger);
  }

  // One return, on every path, reached whether or not anything was done.
  return { accepted: true };
}

/**
 * Everything that happens only for an address that HAS an eligible admin —
 * kept in one function so the caller above has a single, obviously
 * shape-preserving return.
 */
async function openResetIfEligible(
  email: string,
  params: RequestAdminPasswordResetParams,
  logger?: FastifyBaseLogger,
): Promise<void> {
  const user = await findUserByEmail(email);
  if (!user || user.deletedAt || user.status !== "ACTIVE" || user.role !== "ADMIN") {
    return;
  }

  // Per-ADDRESS floor, silent. The route's own ceiling is keyed by IP, which is
  // no defence against somebody rotating addresses to bury the real mail among
  // twenty others.
  if (withinCooldown(user.passwordResetRequestedAt)) {
    return;
  }

  const rawToken = generateOpaqueToken();
  const tokenHash = hashOpaqueToken(rawToken);
  const requestedAt = new Date();
  const expiresAt = new Date(requestedAt.getTime() + ADMIN_PASSWORD_RESET_TTL_MINUTES * 60 * 1000);

  // One write, so a second request supersedes the first and there is never a
  // window in which two links work.
  await setPasswordReset(user.id, { tokenHash, expiresAt, requestedAt });

  await notify(
    "auth.admin_password_reset",
    {
      firstName: firstNameOf(user),
      resetUrl: `${params.resetUrlBase}/${rawToken}`,
      expiresAt: expiresAt.toISOString(),
    },
    // Keyed on THIS token, so a replayed producer collapses to one send while a
    // genuine second request is a different message.
    { user: contactAddressOf(user), dedupeKey: `admin-password-reset-${tokenHash.slice(0, 12)}` },
  );

  await recordAudit(
    {
      actorId: user.id,
      action: AuditAction.AccountPasswordResetRequest,
      targetType: "user",
      targetId: user.id,
      // No address and no token material: the audit log has a wider readership
      // than the person it is about.
      metadata: { ipAddress: params.ipAddress ?? null },
    },
    logger,
  );
}

function withinCooldown(requestedAt: Date | null): boolean {
  if (!requestedAt) return false;
  return Date.now() - requestedAt.getTime() < ADMIN_PASSWORD_RESET_COOLDOWN_MINUTES * 60 * 1000;
}

export interface CompleteAdminPasswordResetParams {
  token: string;
  password: string;
  ipAddress?: string;
  userAgent?: string;
}

/**
 * Spend the link and set the new password.
 *
 * Every refusal is the same refusal. The token is a 256-bit secret, so there is
 * nothing to enumerate and no reason to distinguish "no such token" from
 * "expired" from "already used" — and one message means a client cannot build a
 * screen that leaks which.
 */
export async function completeAdminPasswordReset(
  params: CompleteAdminPasswordResetParams,
  logger?: FastifyBaseLogger,
): Promise<void> {
  const tokenHash = hashOpaqueToken(params.token);
  const user = await findUserByPasswordResetToken(tokenHash);

  if (
    !user ||
    user.deletedAt ||
    user.status !== "ACTIVE" ||
    user.role !== "ADMIN" ||
    !user.passwordResetExpiresAt ||
    isExpired(user.passwordResetExpiresAt)
  ) {
    throw new BadRequestError({ messageKey: "auth.password_reset_invalid" });
  }

  // Through the policy, not around it: the same call the signed-in password
  // change makes, so the length, complexity and reuse rules are one rule.
  const passwordHash = await acceptPassword(params.password, user.id);

  // 🔴 The single-use guarantee lives HERE and not in the read above. Two
  // requests carrying one token both pass that read; only one of them can win a
  // write that names the token in its WHERE clause.
  if (!(await consumePasswordReset(user.id, tokenHash, passwordHash))) {
    throw new BadRequestError({ messageKey: "auth.password_reset_invalid" });
  }

  // EVERY session, not "the others": the person completing this is not signed
  // in, so every live session belongs to somebody else or to a device they have
  // decided to stop trusting. This is the case the issue's AC4 names, and it is
  // the difference between a reset and a password change.
  await revokeAllRefreshTokensForUser(user.id);

  await notify(
    "account.password_changed",
    { firstName: firstNameOf(user), at: new Date().toISOString(), sessionsEnded: "all" },
    {
      user: contactAddressOf(user),
      dedupeKey: `password-reset-complete-${tokenHash.slice(0, 12)}`,
    },
  );

  await recordAudit(
    {
      actorId: user.id,
      action: AuditAction.AccountPasswordResetComplete,
      targetType: "user",
      targetId: user.id,
      metadata: { ipAddress: params.ipAddress ?? null },
    },
    logger,
  );
}

/**
 * A new password for an administrator, from the server's own console
 * (`quarkino account reset-password`, #190): the way back in where no mail is
 * sent, or the first password went by in a log nobody read.
 *
 * Whoever runs it already holds the database, so it asks for nothing more. The
 * password is generated, returned once and kept nowhere but as its hash; it
 * signs in once and must then be changed. Every session ends, the holder is
 * told, and the audit names no person, since a shell has none.
 *
 * Null where the address is no active administrator's. A customer's password is
 * not reset here: nothing would make them change it, and they have the code and
 * the link of the sign-in page.
 */
export async function resetAdminPasswordFromConsole(email: string): Promise<string | null> {
  const address = normalise("email", email);
  const user = address ? await findUserByEmail(address) : null;
  if (!user || user.deletedAt || user.status !== "ACTIVE" || user.role !== "ADMIN") return null;

  const password = generatePassword(await resolvePasswordPolicy());
  const passwordHash = await acceptPassword(password, user.id);
  if (!(await giveAdminInitialPassword(user.id, passwordHash))) return null;
  await revokeAllRefreshTokensForUser(user.id);

  const at = new Date().toISOString();
  await recordAudit({
    actorId: null,
    action: AuditAction.AccountPasswordResetConsole,
    targetType: "user",
    targetId: user.id,
    metadata: { sessionsEnded: "all" },
  });
  await notify(
    "account.password_changed",
    { firstName: firstNameOf(user), at, sessionsEnded: "all" },
    { user: contactAddressOf(user), dedupeKey: `password-reset-console-${user.id}-${at}` },
  );
  return password;
}
