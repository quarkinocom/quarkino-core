import { addresseeOf } from "../user/addressee.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { PENDING_EMAIL_CHANGE_TTL_HOURS } from "../../config/constants.js";
import { linkVerifiedAddressHistory } from "../notifications/history-linking.js";
import { notify } from "../notifications/notify.js";
import {
  applyPendingEmailChange,
  clearPendingEmailChange,
  findUserByEmail,
  findUserById,
  findUserByPendingEmailToken,
  setPendingEmailChange,
} from "../../repositories/user/user.repository.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../utils/crypto.js";
import { isExpired } from "../authz/grant-expiry.js";
import { normalise } from "./identifiers.js";
import { UnauthorizedError, ValidationError } from "../../utils/app-error.js";
import type { User } from "../../generated/prisma/client.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";

/**
 * Changing the address an account is reached at, in two phases (M34 T34.6b).
 *
 * The address is the recovery channel, so moving it is an account-takeover
 * vector at both ends: a typo hands the channel to nobody, and a hijacked
 * session hands it to somebody. The old path did it in one write — the new
 * address landed on the account immediately and a verification link went after
 * it — which means a mistyped address had already taken over the account by the
 * time anyone could notice.
 *
 * Here the request is a PENDING state. The current address stays authoritative
 * and fully functional; the swap happens only when the link sent to the new
 * address is followed, and it happens in one statement.
 *
 * ## Both addresses hear about it, and they hear different things
 *
 * The NEW one is asked to prove it can be read. The OLD one is told a change
 * was requested, that nothing has changed yet, and how to stop it — because the
 * old address is where the real owner still is, and a change they did not ask
 * for is the visible half of a takeover. A flow that only mailed the new
 * address would be a takeover nobody is told about.
 *
 * ## An address that is already taken is refused without saying so
 *
 * A request naming somebody else's address behaves EXACTLY like one naming a
 * free address: the pending state is stored, the old address is notified, the
 * same response comes back. The only difference is that no confirmation link is
 * sent, so the change can never complete and expires like a typo would.
 *
 * Storing the pending state in that case is not an accident. If a taken address
 * were refused, or silently not stored, `GET /me/profile` would answer
 * differently for a taken address than for a free one — and the flow would be
 * an oracle for which addresses have accounts, which is exactly what AC6
 * forbids.
 */

export interface PendingEmailChange {
  email: string;
  expiresAt: Date;
}

/**
 * The pending change on a user row, or null when there is none.
 *
 * Expiry is applied at READ time rather than by a sweep, so a request that has
 * lapsed stops existing the moment it lapses — the same rule #150 settled for
 * time-bounded grants, and `isExpired` is the same function, so "expired" means
 * one thing in this codebase.
 */
export function pendingEmailChangeOf(
  user: Pick<User, "pendingEmail" | "pendingEmailExpiresAt">,
  now: Date = new Date(),
): PendingEmailChange | null {
  if (!user.pendingEmail || !user.pendingEmailExpiresAt) return null;
  if (isExpired(user.pendingEmailExpiresAt, now)) return null;
  return { email: user.pendingEmail, expiresAt: user.pendingEmailExpiresAt };
}

export interface RequestEmailChangeParams {
  userId: string;
  email: string;
  /** Base URL of THIS API — the confirmation link points back at us. */
  baseUrl: string;
}

export async function requestEmailChange(
  params: RequestEmailChangeParams,
): Promise<PendingEmailChange> {
  const user = await findUserById(params.userId);
  if (!user || user.deletedAt) throw new UnauthorizedError({ messageKey: "auth.user_gone" });

  // The SAME normalisation the write path and every lookup use (T34.4b). An
  // address stored one way and looked up another is an account nobody can
  // reach, and this is the write that decides which.
  const email = normalise("email", params.email);
  if (!email) {
    throw new ValidationError(
      { email: "account.email_invalid" },
      { messageKey: "account.email_invalid" },
    );
  }
  if (email === user.email) {
    // Not an error worth hiding: it is the caller's own current address, so
    // saying so discloses nothing they did not type.
    throw new ValidationError(
      { email: "account.email_unchanged" },
      { messageKey: "account.email_unchanged" },
    );
  }

  const rawToken = generateOpaqueToken();
  const tokenHash = hashOpaqueToken(rawToken);
  const expiresAt = new Date(Date.now() + PENDING_EMAIL_CHANGE_TTL_HOURS * 60 * 60 * 1000);
  // One write, so a second request supersedes the first with no window in which
  // both links work.
  await setPendingEmailChange(user.id, { email, tokenHash, expiresAt });

  const { firstName, locale } = addresseeOf(user);
  // The dedupe key carries THIS request's token, so a replayed producer
  // collapses onto one send while a genuine second request is a different
  // message — a key of `email-change-${userId}` would silently swallow it.
  const handle = `email-change-${user.id}-${tokenHash.slice(0, 12)}`;

  await notify(
    "account.email_change_requested",
    { firstName, newEmail: email, expiresAt: expiresAt.toISOString() },
    { user: contactAddressOf(user), dedupeKey: `${handle}-old` },
  );

  // Only if nobody else has it. The response above and below is identical
  // either way; what differs is whether a link exists at all.
  const taken = await findUserByEmail(email);
  if (!taken) {
    await notify(
      "account.email_change_confirm",
      {
        firstName,
        verifyUrl: `${params.baseUrl}/auth/verify-email/${rawToken}`,
        expiresAt: expiresAt.toISOString(),
      },
      // The new address is no account's yet, so the language is said (#214).
      { user: email, dedupeKey: `${handle}-new`, locale },
    );
  }

  return { email, expiresAt };
}

/** Drop a pending change. Idempotent: cancelling nothing is not an error. */
export async function cancelEmailChange(userId: string): Promise<void> {
  const user = await findUserById(userId);
  if (!user || user.deletedAt) throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  if (!user.pendingEmailTokenHash && !user.pendingEmail) return;
  await clearPendingEmailChange(userId);
}

/** What following a confirmation link did. */
export type EmailChangeOutcome = "changed" | "expired" | "unavailable";

/** The outcome, and the account the link belongs to, which decides where its reader lands. */
export interface EmailChangeResult {
  status: EmailChangeOutcome;
  account: Pick<User, "id" | "role">;
}

/**
 * Complete a change from the token in the link.
 *
 * Returns null when the token names no pending change, so the caller can fall
 * through to the ordinary verification flow — the two token kinds live in
 * different columns and a link carries no hint of which it is.
 */
export async function confirmEmailChange(tokenHash: string): Promise<EmailChangeResult | null> {
  const user = await findUserByPendingEmailToken(tokenHash);
  if (!user || user.deletedAt || !user.pendingEmail) return null;

  if (pendingEmailChangeOf(user) === null) {
    // Lapsed. Clear it rather than leave a dead request on the row implying a
    // change is still in flight.
    await clearPendingEmailChange(user.id);
    return { status: "expired", account: user };
  }

  const email = user.pendingEmail;
  // Checked again HERE, not only at request time: the address may have been
  // registered by somebody else while this request was open, and the unique
  // index below is the only thing that could be trusted to notice.
  const clash = await findUserByEmail(email);
  if (clash && clash.id !== user.id) {
    await clearPendingEmailChange(user.id);
    return { status: "unavailable", account: user };
  }

  try {
    await applyPendingEmailChange(user.id, email);
  } catch (error) {
    if (isUniqueViolation(error)) {
      // Lost the race between the check above and the write. The account is
      // untouched — the update either applied entirely or not at all.
      await clearPendingEmailChange(user.id);
      return { status: "unavailable", account: user };
    }
    throw error;
  }
  // F-004: the move of a login address is in the audit log, by the account
  // that made it and with both addresses: the old one is the one the real
  // owner would come back with.
  await recordAudit({
    actorId: user.id,
    action: AuditAction.UserEmailChange,
    targetType: AuditTargetType.User,
    targetId: user.id,
    metadata: { from: user.email, to: email, confirmedByLink: true },
  });
  // The address is proved, as by a first verification: what a guest left under it
  // is the account's now (#341). Best effort, and never a reason to refuse the move.
  await linkVerifiedAddressHistory(user.id, email);
  return { status: "changed", account: user };
}
