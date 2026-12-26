import { firstNameOf } from "../user/addressee.js";
import {
  deletePushSubscriptionsForSession,
  deletePushSubscriptionsForUser,
} from "../../repositories/notifications/notification.repository.js";
import { AuditAction, recordAudit } from "../audit/audit.service.js";
import { smsTestCodeFor } from "../../config/sms-test-numbers.js";
import { acceptancesForRegistration, type AcceptedDocument } from "../documents/terms.service.js";
import { assertDoorMayCreateBy } from "./required-identifiers.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import type { FastifyInstance } from "fastify";
import { issueOtp, readOtpIdentifier, verifyOtpFor, type OtpIdentifier } from "./otp.service.js";
import { otpPolicy, registrationOpen, requiredIdentifiers } from "../settings/auth-settings.js";
import { kindStoppedBecause } from "../notifications/limits.js";
import { channelsForKind } from "../notifications/channels/for-kind.js";
import { accountMaySignIn } from "./sign-in-gate.js";
import { issueTokenPair, rotateRefreshToken as rotateTokenPair } from "./token.service.js";
import type { IssuedTokenPair, TokenMeta } from "./token.service.js";
import {
  createUser,
  createUserByPhone,
  findUserByEmail,
  findUserById,
  findUserByPhone,
  recordSuccessfulLogin,
  recordSuccessfulPhoneLogin,
} from "../../repositories/user/user.repository.js";
import {
  consumeOtpToken,
  findOtpTokenByChallenge,
} from "../../repositories/auth/otp-token.repository.js";
import { recordAttempt } from "../security/login-attempt.service.js";
import { signInNameOf } from "./sign-in-name.js";
import {
  InvalidOtpError,
  OtpLockedError,
  ServiceUnavailableError,
  ValidationError,
} from "../../utils/app-error.js";
import { provisionAccount } from "./account-points.js";
import {
  findRefreshTokenByHash,
  revokeAllRefreshTokensForUser,
  endRefreshTokenChain,
} from "../../repositories/auth/refresh-token.repository.js";
import { hashOpaqueToken } from "../../utils/crypto.js";
import { toAuthenticatedUser } from "../../utils/user-view.js";
import { notify } from "../notifications/notify.js";
import { linkVerifiedAddressHistory } from "../notifications/history-linking.js";
import {
  mintTwoFactorChallenge,
  userRequiresSecondFactor,
  type TwoFactorChallenge,
} from "../security/two-factor-login.service.js";
import { isTrustedDevice } from "../security/trusted-device.service.js";
import type { AuthenticatedUser } from "../../models/auth/auth.types.js";

// ---------------------------------------------------------------------
// Request a code
// ---------------------------------------------------------------------

export interface RequestOtpParams {
  /** What was typed: an email address or a phone number. */
  identifier: string;
  ipAddress?: string;
  userAgent?: string;
  /** The request's negotiated locale — pins the message's language even before
   * a user row exists (M27 T27.11). */
  locale?: string;
}

/** What a client needs to ask for the code and to send it back (M80 T80.9). */
export interface OtpChallenge {
  challengeId: string;
  channel: "email" | "sms";
  codeLength: number;
  validForSeconds: number;
  resendAfterSeconds: number;
}

const accountFor = (identifier: OtpIdentifier) =>
  identifier.kind === "email"
    ? findUserByEmail(identifier.value)
    : findUserByPhone(identifier.value);

/**
 * Issue a sign-in code and send it where its identifier lives.
 *
 * The answer is the same in shape and status whether or not an account exists:
 * a challenge. Where no account may be made (`auth_registration_open` off, or a
 * door this instance does not make accounts through) and there is none, a
 * challenge is still stored and still answered, and **nothing is sent**: the
 * code in it is one nobody was told, so it can never be presented. That keeps
 * the wait, the limit and the timing identical for an identifier that has an
 * account and one that does not.
 */
export async function requestOtp(params: RequestOtpParams): Promise<OtpChallenge> {
  const policy = await otpPolicy();
  const identifier = readOtpIdentifier(params.identifier, policy.defaultCallingCode);
  if (!identifier) {
    throw new ValidationError(
      { identifier: "auth.otp.identifier_invalid" },
      { messageKey: "auth.otp.identifier_invalid" },
    );
  }
  if (!policy.identifiers.includes(identifier.kind)) {
    throw new ValidationError(
      { identifier: "auth.otp.identifier_not_allowed" },
      { messageKey: "auth.otp.identifier_not_allowed" },
    );
  }

  // A text message is metered and may have nowhere to go: no gateway, none that
  // reaches this prefix, or the kind stopped. Said before a code is stored.
  if (identifier.kind === "phone" && !smsTestCodeFor(identifier.value)) {
    const reachable = (await kindStoppedBecause("sms"))
      ? []
      : await channelsForKind("sms", identifier.value);
    if (reachable.length === 0) {
      throw new ServiceUnavailableError({ messageKey: "auth.otp.channel_unavailable" });
    }
  }

  const issued = await issueOtp({
    identifier,
    policy,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });
  const { code, expiresAt, challengeId, codeLength } = issued;

  if (issued.testNumber) {
    // No text for a listed test number: its code is the fixed one. Said in
    // the audit log every time, so a test number used anywhere is seen.
    await recordAudit({
      action: AuditAction.AuthOtpTestNumber,
      targetType: "otp_challenge",
      targetId: challengeId,
      metadata: { stage: "issued" },
    });
  }
  const deliverable =
    !issued.testNumber &&
    ((await accountFor(identifier)) !== null || (await mayCreateBy(identifier)));
  if (deliverable) {
    const minutes = Math.max(1, Math.round((expiresAt.getTime() - Date.now()) / 60_000));
    // Each request is its own message — deliberately a fresh dedupeKey so it
    // never de-duplicates against a previous request. The code is in no log
    // line, in any environment.
    await notify(
      identifier.kind === "email" ? "auth.otp_code" : "auth.otp_code_sms",
      { code, expiresAt: `in ${minutes} minutes` },
      { user: identifier.value, dedupeKey: challengeId, locale: params.locale },
    );
  }

  return {
    challengeId,
    channel: identifier.kind === "email" ? "email" : "sms",
    codeLength,
    validForSeconds: policy.codeTtlSeconds,
    resendAfterSeconds: policy.resendAfterSeconds,
  };
}

/** Whether a first sign-in by this kind of identifier may make an account here. */
async function mayCreateBy(identifier: OtpIdentifier): Promise<boolean> {
  if (!(await registrationOpen())) return false;
  return (await requiredIdentifiers()).includes(identifier.kind);
}

// ---------------------------------------------------------------------
// Verify a code and log in (creating the User if this is their first time)
// ---------------------------------------------------------------------

export interface VerifyOtpAndLoginParams {
  /** The challenge the request answered with, or — as 1.0 did — the email address. */
  challengeId?: string;
  email?: string;
  code: string;
  ipAddress?: string;
  userAgent?: string;
  /** The request's negotiated locale — captured as `preferredLocale` for a
   * brand-new user (M27 T27.10). Ignored for an existing account. */
  signupLocale?: string;
  /** The `trusted_device` cookie value, if any — may skip the 2FA step. */
  trustedDeviceToken?: string;
  /**
   * The documents the person accepts, read on a FIRST sign-in only (#1377): a
   * new account is refused while a document required at registration is
   * missing here. Ignored for an existing account.
   */
  acceptedDocuments?: readonly AcceptedDocument[];
  /** What the client called its device (`X-Device-Id`), kept with an acceptance. */
  deviceId?: string;
}

export interface VerifyOtpAndLoginResult {
  user: AuthenticatedUser;
  tokens: IssuedTokenPair;
  isNewUser: boolean;
}

export async function verifyOtpAndLogin(
  fastify: FastifyInstance,
  params: VerifyOtpAndLoginParams,
): Promise<VerifyOtpAndLoginResult | TwoFactorChallenge> {
  // F-020: both ways out are written to the sign-in ledger, as every other
  // door's are: the history shows them, a first sign-in from a device is
  // announced, and a wrong code counts against the address.
  const recordOtp = (
    who: { email: string; userId: string | null },
    success: boolean,
    failureReason: string | null,
  ) =>
    recordAttempt(
      {
        email: who.email,
        userId: who.userId,
        success,
        failureReason,
        method: "otp",
        context: "customer",
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      fastify.log,
      "auth.otp_verify",
    );

  let verified: Awaited<ReturnType<typeof verifyOtpFor>>;
  try {
    verified = await verifyOtpFor({
      ...(params.challengeId !== undefined
        ? { challengeId: params.challengeId }
        : { email: params.email }),
      code: params.code,
      log: fastify.log,
    });
  } catch (err) {
    if (err instanceof InvalidOtpError || err instanceof OtpLockedError) {
      await recordOtp(await otpLedgerKey(params), false, "otp_failed");
    }
    throw err;
  }
  const { tokenId: otpTokenId, identifier } = verified;

  let user = await accountFor(identifier);
  const isNewUser = !user;
  if (!user) {
    // A code proves one identifier and nothing else (M80 T80.16), and a first
    // sign-in makes an account only where the instance lets one be made.
    await assertDoorMayCreateBy(identifier.kind);
    if (!(await registrationOpen())) throw new InvalidOtpError();
    // 🔴 Asked BEFORE the code is spent (#1377). The person who is refused
    // here holds a good code; they read what is owed and send the same code
    // again with it. Spent here, the refusal would cost them a new code, and
    // the code proves who they are and nothing about whether an account
    // exists, so leaving it alive tells nobody else anything.
    const acceptances = await acceptancesForRegistration(params.acceptedDocuments, {
      ipAddress: params.ipAddress,
      deviceId: params.deviceId,
    });
    try {
      user =
        identifier.kind === "email"
          ? await createUser(identifier.value, acceptances, params.signupLocale)
          : await createUserByPhone(identifier.value, acceptances, params.signupLocale);
    } catch (err) {
      // Two simultaneous verifies for the same brand-new identifier (e.g. a
      // double-click) can both pass the lookup above before either creates the
      // row. The unique constraint means only one create() actually wins; the
      // loser just re-reads the row the winner created instead of failing.
      user = await accountFor(identifier);
      if (!user) {
        throw err;
      }
    }
  }

  // 🔴 The code is SPENT here, and losing that race ends the request (#1018).
  //
  // A user row may legitimately have been created by a concurrent verify — the
  // `catch` above says so and is correct. The CODE is different: it is a
  // one-time secret, and the only caller entitled to a session is the one whose
  // write moved it out of `consumedAt: null`. Everybody else is told the code
  // is invalid, which is true by then.
  //
  // This is deliberately AFTER the user is resolved: the row carries `userId`
  // for audit, and a claim that could not record who spent it would be a
  // narrower audit trail than the defect it repairs.
  if (!(await consumeOtpToken(otpTokenId, user.id))) {
    throw new InvalidOtpError();
  }
  if (identifier.kind === "phone" && smsTestCodeFor(identifier.value)) {
    await recordAudit({
      actorId: user.id,
      action: AuditAction.AuthOtpTestNumber,
      targetType: "user",
      targetId: user.id,
      metadata: { stage: "verified" },
    });
  }

  // 🔴 Eligibility is asked HERE, after the code is spent, and the order is the
  // rule rather than a detail (#835).
  //
  // The password door has refused disabled and tombstoned accounts since M34
  // T34.4b; this door and the Google one never asked, so "is this account
  // allowed in" had two answers depending on which one you used. A banned person
  // got a 200, the profile of a suspended account came back in the body, and for
  // a GDPR tombstone that is personal data served out of a record the deletion
  // was supposed to end.
  //
  // After the consume, because a refusal must not leave a live code behind: a
  // disabled account whose code survived the attempt is a code an attacker can
  // keep trying. And the refusal is `InvalidOtpError` — the same answer a wrong
  // code gives — so this does not become an oracle for which accounts are
  // banned.
  if (!accountMaySignIn(user, "customer")) {
    await recordOtp({ email: signInNameOf(user), userId: user.id }, false, "inactive");
    throw new InvalidOtpError();
  }

  // The code proved the address it was sent to: whatever a guest left under it is
  // now this account's (F-263). Before the second-factor gate, since what was
  // proved is the address and not a session.
  if (identifier.kind === "email") await linkVerifiedAddressHistory(user.id, identifier.value);

  // A brand-new account is given what the modules keep for every account right
  // away: commerce's wallets (M29 T29.17), never leaving a registered user
  // without one. Best-effort and idempotent; the lazy ensure on read is the
  // backstop if this ever misses (M76 T76.2: the kernel's point, which commerce
  // wraps, so this door names no wallet).
  if (isNewUser) await provisionAccount({ userId: user.id, logger: fastify.log });

  // OTP was the first factor. If the (existing) account has a second factor
  // enrolled (TOTP or a passkey), require it — unless this browser is a valid
  // trusted device (which skips only the second step). A brand-new account can't
  // have one, so this only ever fires for isNewUser=false.
  if (await userRequiresSecondFactor(user)) {
    const trusted = await isTrustedDevice(user.id, params.trustedDeviceToken);
    if (!trusted) {
      return {
        twoFactorRequired: true,
        challengeToken: mintTwoFactorChallenge(fastify, user.id, "customer"),
      };
    }
  }

  await recordOtp({ email: signInNameOf(user), userId: user.id }, true, null);

  // The code proved the identifier it was sent to, and only that one.
  if (identifier.kind === "email") {
    await recordSuccessfulLogin(user.id, Boolean(user.emailVerifiedAt));
  } else {
    await recordSuccessfulPhoneLogin(user.id, Boolean(user.phoneVerifiedAt));
  }

  const meta: TokenMeta = { ipAddress: params.ipAddress, userAgent: params.userAgent };
  const tokens = await issueTokenPair(fastify, user.id, meta);

  if (isNewUser) {
    // Deduped per user so a retried verify can't send two welcome emails.
    await notify(
      "account.welcome",
      { firstName: firstNameOf(user) },
      {
        user: contactAddressOf(user),
        dedupeKey: `welcome-${user.id}`,
        locale: params.signupLocale,
      },
    );
  }

  return { user: toAuthenticatedUser(user), tokens, isNewUser };
}

/**
 * Whose code a refused sign-in tried, for the ledger: the account the challenge
 * was issued for, else the address typed. Read only on a refusal.
 */
async function otpLedgerKey(params: {
  challengeId?: string;
  email?: string;
}): Promise<{ email: string; userId: string | null }> {
  if (params.challengeId !== undefined) {
    const token = await findOtpTokenByChallenge(params.challengeId);
    const value = token?.email ?? token?.phone;
    if (value) return { email: value, userId: token?.userId ?? null };
    return { email: "unknown", userId: null };
  }
  return { email: (params.email ?? "").trim().toLowerCase() || "unknown", userId: null };
}

// ---------------------------------------------------------------------
// Refresh / logout
// ---------------------------------------------------------------------

export async function refreshSession(
  fastify: FastifyInstance,
  refreshTokenRaw: string,
  meta: TokenMeta,
) {
  return rotateTokenPair(fastify, refreshTokenRaw, meta);
}

export async function logout(refreshTokenRaw: string | undefined): Promise<void> {
  if (!refreshTokenRaw) {
    return;
  }
  const tokenHash = hashOpaqueToken(refreshTokenRaw);
  const existing = await findRefreshTokenByHash(tokenHash);
  if (existing) {
    // The session, and not the row presented: a refresh at the same moment has
    // moved it to a new one, which stayed alive when only this row was ended (#349).
    const endedId = await endRefreshTokenChain(existing.id, existing.userId);
    // 🔒 The browser stops being this person's (F-064). Left registered, the
    // next person to use a shared computer was sent the first one's messages.
    // Delivery already skips a device whose session ended; this removes it.
    await deletePushSubscriptionsForSession(endedId ?? existing.id);
  }
}

export async function logoutAllDevices(userId: string): Promise<void> {
  await revokeAllRefreshTokensForUser(userId);
  // Every session ends, so every device they registered goes (F-064).
  await deletePushSubscriptionsForUser(userId);
}

// ---------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------

export async function getAuthenticatedUser(userId: string): Promise<AuthenticatedUser | null> {
  const user = await findUserById(userId);
  return user ? toAuthenticatedUser(user) : null;
}
