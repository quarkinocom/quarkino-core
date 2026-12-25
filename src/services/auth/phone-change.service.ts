import { addresseeOf } from "../user/addressee.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { OTP_CODE_LENGTH, PENDING_PHONE_CHANGE_MINUTES } from "../../config/constants.js";
import { notify } from "../notifications/notify.js";
import { channelsForKind } from "../notifications/channels/for-kind.js";
import { kindStoppedBecause } from "../notifications/limits.js";
import {
  applyPendingPhoneChange,
  clearPendingPhoneChange,
  findUserById,
  findUserByPendingPhoneCode,
  findUserByPhone,
  setPendingPhoneChange,
} from "../../repositories/user/user.repository.js";
import { generateNumericCode, hashOtpCode } from "../../utils/crypto.js";
import { requireEnv } from "../../config/load-env.js";
import { isExpired } from "../authz/grant-expiry.js";
import { normalise } from "./identifiers.js";
import { UnauthorizedError, ValidationError } from "../../utils/app-error.js";
import type { User } from "../../generated/prisma/client.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * Claiming the OTHER sign-in identifier, in two phases (#1086).
 *
 * 🔴 `PATCH /me/profile` wrote `User.phone` straight onto the account. That
 * column is a login identifier — `identifiers.ts` resolves a typed phone number
 * to an account through it, and `password-login.ts` signs that account in — and
 * the note on `UserPhone` states the rule in as many words: *"an identifier
 * must be unique and verified"*. The uniqueness was the column's. The
 * verification was nobody's: `phoneVerifiedAt` is read by the privacy export
 * and by the admin mapper and was set by no flow in the tree.
 *
 * So a signed-in person could claim a mobile number that was not theirs,
 * provided no account held it yet, and nothing ever asked them to prove they
 * could receive a message on it. Two costs, and the second is the one that
 * grows: a squatter takes a number before its owner registers, and the owner
 * then gets `account.phone_in_use` for their own number and no way to appeal
 * it; and an instance that later turns on an SMS second factor inherits a
 * population of unproved numbers — a second factor weaker than the password it
 * protects, which looks stronger.
 *
 * This is the email change's shape ({@link ../auth/email-change.service.js})
 * applied to the phone. The account's current number stays authoritative; the
 * new one is held PENDING until a code sent to it comes back.
 *
 * ## Where it differs from the email change, and why
 *
 * A **code**, not a link: it travels by SMS and a person types it back.
 * Peppered with `hashOtpCode` rather than plain-hashed, for the reason
 * `crypto.ts` gives — six digits is a million possibilities, and a bare hash
 * would be trivially reversible offline. The window is minutes rather than a
 * day for the same reason: with a guessable secret, the window is part of the
 * secret.
 *
 * The **notice** goes to the account's EMAIL, not to the old number. The email
 * is the address every account has and the one every recovery flow already
 * uses; the old phone may be absent entirely, and on an account whose number
 * was squatted in the first place it is not the owner's. "Tell the owner"
 * resolves to the mailbox.
 *
 * ## A number nothing can reach is refused before anything is stored
 *
 * SMS is a metered channel and a gateway declares which dialing codes it
 * carries, so "can a code reach this number" is a real question with a real
 * answer — {@link channelsForKind} is the one the send path itself asks. An
 * instance with no SMS gateway, or none that reaches this prefix, cannot prove
 * a number, and the honest answer is to say so. So is an instance whose SMS
 * is switched off, by its feature or by the kill switch (M72 T72.9): the send
 * path records the code SKIPPED, and the person would wait for nothing.
 *
 * The alternative was to open the pending change anyway and let it lapse. That
 * is the same outcome fifteen minutes later with no explanation, and it is the
 * shape that produces a support ticket: the person is told their change was
 * requested, and then nothing ever happens. It also depends only on the dialing
 * code and the instance's own configuration — never on whether an account
 * exists — so it discloses nothing.
 *
 * ## A number somebody else holds is refused without saying so
 *
 * Exactly as the email change is: the pending state is stored, the notice is
 * sent, the same response comes back, and only the CODE is not sent — so the
 * change can never complete and expires the way a typo would. Refusing, or
 * silently not storing, would make `GET /me/profile` answer differently for a
 * taken number than for a free one, and this flow would become the enumeration
 * oracle that a rate limit could only meter.
 */

export interface PendingPhoneChange {
  phone: string;
  expiresAt: Date;
}

/** The live pending change on a user row, or null when there is none or it lapsed. */
export function pendingPhoneChangeOf(
  user: Pick<User, "pendingPhone" | "pendingPhoneExpiresAt">,
): PendingPhoneChange | null {
  if (!user.pendingPhone || !user.pendingPhoneExpiresAt) return null;
  if (isExpired(user.pendingPhoneExpiresAt)) return null;
  return { phone: user.pendingPhone, expiresAt: user.pendingPhoneExpiresAt };
}

/**
 * Open a pending change. Returns the pending state, never the code.
 *
 * Called from `PATCH /me/profile` rather than from an endpoint of its own, so
 * the request contract does not lose a property it has always accepted: a
 * client that sends `phone` still gets a change started. What it no longer gets
 * is the number committed unproved.
 */
export async function requestPhoneChange(params: {
  userId: string;
  phone: string;
  /**
   * Who asked (#252). `self`, the default: the person, who is told at their
   * email that a change is open. `support`: an operator, whose caller tells the
   * person in its own words, at the email AND the old number, and has already
   * refused a number another account holds.
   */
  by?: "self" | "support";
}): Promise<PendingPhoneChange> {
  const user = await findUserById(params.userId);
  if (!user || user.deletedAt) throw new UnauthorizedError({ messageKey: "auth.user_gone" });

  // The SAME normalisation every lookup uses. A number stored one way and
  // looked up another is an identifier nobody can sign in with — which is the
  // risk `identifiers.ts` was written to close, so this path may not reopen it.
  const phone = normalise("phone", params.phone);
  if (!phone) {
    throw new ValidationError(
      { phone: "account.phone_invalid" },
      { messageKey: "account.phone_invalid" },
    );
  }
  if (phone === user.phone) {
    // The caller's own current number: saying so discloses nothing they did not
    // already type.
    throw new ValidationError(
      { phone: "account.phone_unchanged" },
      { messageKey: "account.phone_unchanged" },
    );
  }

  const reachable = (await kindStoppedBecause("sms")) ? [] : await channelsForKind("sms", phone);
  if (reachable.length === 0) {
    throw new ValidationError(
      { phone: "account.phone_verification_unavailable" },
      { messageKey: "account.phone_verification_unavailable" },
    );
  }

  const code = generateNumericCode(OTP_CODE_LENGTH);
  const codeHash = hashOtpCode(code, requireEnv("OTP_PEPPER"));
  const expiresAt = new Date(Date.now() + PENDING_PHONE_CHANGE_MINUTES * 60 * 1000);
  // One write, so a second request supersedes the first with no window in which
  // both codes work.
  await setPendingPhoneChange(user.id, { phone, codeHash, expiresAt });

  const { firstName, locale } = addresseeOf(user);
  // The handle carries THIS request's hash, so a replayed producer collapses
  // onto one send while a genuine second request is a different message.
  const handle = `phone-change-${user.id}-${codeHash.slice(0, 12)}`;

  if (params.by !== "support") {
    await notify(
      "account.phone_change_requested",
      { firstName, newPhone: phone, expiresAt: expiresAt.toISOString() },
      { user: contactAddressOf(user), dedupeKey: `${handle}-notice` },
    );
  }

  // Only if nobody else holds it. Everything above and below is identical
  // either way; what differs is whether a code exists at all.
  const taken = await findUserByPhone(phone);
  if (!taken) {
    await notify(
      "account.phone_change_confirm",
      { firstName, code, expiresAt: expiresAt.toISOString() },
      // The new number is no account's yet, so the language is said (#214).
      { user: phone, dedupeKey: `${handle}-code`, locale },
    );
  }

  return { phone, expiresAt };
}

/** Drop a pending change. Idempotent: cancelling nothing is not an error. */
export async function cancelPhoneChange(userId: string): Promise<void> {
  const user = await findUserById(userId);
  if (!user || user.deletedAt) throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  if (!user.pendingPhone && !user.pendingPhoneCodeHash) return;
  await clearPendingPhoneChange(userId);
}

/** What submitting a code did. */
export type PhoneChangeOutcome = "changed" | "expired" | "unavailable";

/**
 * Complete a change from the code the person typed back.
 *
 * Looked up by the caller AND the code's hash. The column is not unique (two open
 * changes can hold the same six digits, F-286), so the lookup is scoped to the
 * caller, and a code that belongs to somebody else's pending change cannot
 * complete this one.
 */
export async function confirmPhoneChange(
  userId: string,
  code: string,
): Promise<PhoneChangeOutcome> {
  const codeHash = hashOtpCode(code.trim(), requireEnv("OTP_PEPPER"));
  const user = await findUserByPendingPhoneCode(userId, codeHash);
  // A code that names no pending change, or somebody else's, gets the same
  // answer: there is nothing here to complete. Never a response that says which.
  if (!user || user.deletedAt || !user.pendingPhone) {
    throw new ValidationError(
      { code: "account.phone_code_invalid" },
      { messageKey: "account.phone_code_invalid" },
    );
  }

  if (pendingPhoneChangeOf(user) === null) {
    // Lapsed. Cleared rather than left on the row implying a change is still in
    // flight.
    await clearPendingPhoneChange(user.id);
    return "expired";
  }

  const phone = user.pendingPhone;
  // Checked again HERE, not only at request time: the number may have been
  // claimed by somebody else while this change was open, and the unique index
  // below is the only thing that could be trusted to notice.
  const clash = await findUserByPhone(phone);
  if (clash && clash.id !== user.id) {
    await clearPendingPhoneChange(user.id);
    return "unavailable";
  }

  try {
    await applyPendingPhoneChange(user.id, phone);
  } catch (error) {
    if (isUniqueViolation(error)) {
      // Lost the race between the check above and the write. The account is
      // untouched — the update applied entirely or not at all.
      await clearPendingPhoneChange(user.id);
      return "unavailable";
    }
    throw error;
  }
  return "changed";
}
