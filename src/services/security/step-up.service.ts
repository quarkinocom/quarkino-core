import { proofFor } from "./proof-lockout.js";
import { AuditAction, recordAudit } from "../audit/audit.service.js";
import { smsTestCodeFor } from "../../config/sms-test-numbers.js";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { findUserById } from "../../repositories/user/user.repository.js";
import {
  bumpLastStep,
  consumeRecoveryCode,
} from "../../repositories/security/two-factor.repository.js";
import { decryptSecret } from "../../lib/crypto/secret-box.js";
import { verifyTotp } from "../../lib/security/totp.js";
import { hashRecoveryCode } from "../../lib/security/recovery-codes.js";
import { verifyPassword } from "../../utils/password.js";
import {
  getLockoutPolicy,
  getStepUpMaxAgeMinutes,
  getStepUpPhoneCooldownHours,
} from "../settings/security-settings.js";
import {
  beginWebAuthnAuthentication,
  verifyWebAuthnAssertion,
  type AuthenticationOptionsResult,
} from "./webauthn.service.js";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { userRequiresSecondFactor } from "./two-factor-login.service.js";
import {
  BadRequestError,
  LimitReachedError,
  ServiceUnavailableError,
  UnauthorizedError,
} from "../../utils/app-error.js";
import type { User } from "../../generated/prisma/client.js";
import { phoneChangedSince } from "../../repositories/user/user.repository.js";
import { otpPolicy } from "../settings/auth-settings.js";
import { generateNumericCode, hashOtpCode } from "../../utils/crypto.js";
import { requireEnv } from "../../config/load-env.js";
import { countAndRead } from "./degradable-counter.js";
import { kindStoppedBecause } from "../notifications/limits.js";
import { channelsForKind } from "../notifications/channels/for-kind.js";
import { notify } from "../notifications/notify.js";
import { storeStepUpPhoneCode, tryStepUpPhoneCode } from "./step-up-phone-code.js";

/**
 * Step-up (recent re-authentication) for sensitive actions (M20 T20.11). A
 * short-lived, purpose-scoped token proves the user re-authenticated recently;
 * it's minted on a fresh login and by POST /me/security/step-up, and checked by
 * the admin step-up guard. Like every challenge token it can never act as a
 * session (the auth guards reject any token carrying a purpose).
 */

export interface MintedStepUp {
  token: string;
  maxAgeSeconds: number;
}

export async function mintStepUpToken(
  fastify: FastifyInstance,
  userId: string,
): Promise<MintedStepUp> {
  const minutes = await getStepUpMaxAgeMinutes();
  const token = fastify.jwt.sign({ userId, purpose: "step-up" }, { expiresIn: `${minutes}m` });
  return { token, maxAgeSeconds: minutes * 60 };
}

/** True iff `token` is a live step-up token bound to `userId`. */
export function verifyStepUpToken(
  fastify: FastifyInstance,
  token: string | undefined,
  userId: string,
): boolean {
  if (!token) return false;
  let payload: { purpose?: string; userId?: string };
  try {
    payload = fastify.jwt.verify(token);
  } catch {
    return false;
  }
  return payload.purpose === "step-up" && payload.userId === userId;
}

export interface StepUpInput {
  code?: string;
  password?: string;
  /** The code `requestStepUpPhoneCode` sent to the account's own phone. */
  phoneCode?: string;
  /** A passkey assertion, with the token `beginStepUpWebAuthn` returned. */
  webauthn?: { authToken: string; response: AuthenticationResponseJSON };
}

/**
 * The assertion challenge for a step-up with a passkey. The same options and
 * challenge token the sign-in's second step uses; the assertion is verified
 * and its challenge spent by `verifyWebAuthnAssertion`.
 */
export async function beginStepUpWebAuthn(
  fastify: FastifyInstance,
  userId: string,
): Promise<AuthenticationOptionsResult> {
  return beginWebAuthnAuthentication(fastify, userId);
}

/**
 * Re-verify the acting user and mint a fresh step-up token. A 2FA-enrolled user
 * must present a TOTP or recovery code, or a passkey assertion (a password alone is not enough); a
 * non-2FA admin proves their password. A failed attempt is recorded.
 */
export async function performStepUp(
  fastify: FastifyInstance,
  userId: string,
  input: StepUpInput,
  meta: { ipAddress?: string; userAgent?: string },
  logger?: FastifyBaseLogger,
): Promise<MintedStepUp> {
  const user = await findUserById(userId);
  if (!user || user.deletedAt || user.status !== "ACTIVE") {
    throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  }

  // Counted AND limited as the sign-in door is (F-007). Failures were recorded
  // and never asked, so the open session was an unthrottled oracle for the
  // second factor the door protects.
  const proof = proofFor(user, { ...meta, logger });
  const requiresSecond = await userRequiresSecondFactor(user);
  // A locked-out proof is answered as a wrong one of the kind the account
  // gives; for one with no password that is its phone code, not a password.
  await proof.assertNotLockedOut(() =>
    requiresSecond
      ? new BadRequestError({ messageKey: "security.code_invalid" })
      : user.passwordHash
        ? new BadRequestError({ messageKey: "security.password_incorrect" })
        : new BadRequestError({ messageKey: "security.step_up_phone_code_expired" }),
  );

  if (input.webauthn) {
    // The phishing-resistant proof: counted and limited like any other.
    try {
      await verifyWebAuthnAssertion(fastify, {
        authToken: input.webauthn.authToken,
        response: input.webauthn.response,
        expectedUserId: user.id,
      });
    } catch {
      throw await proof.failed(
        "twofa_failed",
        "webauthn",
        () => new BadRequestError({ messageKey: "security.webauthn_verification_failed" }),
      );
    }
    return mintStepUpToken(fastify, userId);
  }

  if (requiresSecond) {
    // A second factor is required — password alone is never sufficient here.
    if (user.twoFactorSecret && input.code) {
      const totp = verifyTotp(decryptSecret(user.twoFactorSecret), input.code, {
        lastStep: user.twoFactorLastStep ?? undefined,
      });
      if (totp.ok) {
        await bumpLastStep(user.id, totp.step);
        return mintStepUpToken(fastify, userId);
      }
    }
    if (input.code && (await consumeRecoveryCode(user.id, hashRecoveryCode(input.code)))) {
      return mintStepUpToken(fastify, userId);
    }
    // A person whose second step is a passkey has no authenticator code to
    // give: a recovery code is what they can present here, and "that code is
    // invalid" would send them looking for an app they do not have (F-275).
    const passkeyOnly = !user.twoFactorSecret;
    throw await proof.failed(
      "twofa_failed",
      "totp",
      () =>
        new BadRequestError({
          messageKey: passkeyOnly ? "security.step_up_passkey_only" : "security.code_invalid",
        }),
    );
  }

  // Non-2FA — the account password is the step-up proof. An account that has
  // none (a customer who signs in by code) has nothing to give: say so, rather
  // than that a password nobody has is incorrect, and count nothing (F-275).
  if (!user.passwordHash) {
    // A code to the account's own verified phone is the proof it can give,
    // where it may give one (see `assertPhoneStepUpAllowed`).
    await assertPhoneStepUpAllowed(user);
    const phone = user.phone as string;
    if (!input.phoneCode) {
      throw new BadRequestError({ messageKey: "security.step_up_phone_code_required" });
    }
    const tried = await tryStepUpPhoneCode(user.id, {
      codeHash: hashOtpCode(input.phoneCode.trim(), requireEnv("OTP_PEPPER")),
      phone,
      maxAttempts: (await otpPolicy()).maxAttempts,
    });
    if (tried.kind === "right") return mintStepUpToken(fastify, userId);
    if (tried.kind === "wrong" && tried.attemptsLeft > 0) {
      throw await proof.failed(
        "twofa_failed",
        "otp",
        () =>
          new BadRequestError({
            messageKey: "security.step_up_phone_code_invalid",
            params: { attemptsLeft: tried.attemptsLeft },
            details: { attemptsLeft: tried.attemptsLeft },
          }),
      );
    }
    // No live code: never sent, expired, or its tries are spent (the last
    // wrong one included). A new one must be asked for.
    throw await proof.failed(
      "twofa_failed",
      "otp",
      () => new BadRequestError({ messageKey: "security.step_up_phone_code_expired" }),
    );
  }
  const ok = await verifyPassword(user.passwordHash, input.password ?? "");
  if (!ok) {
    throw await proof.failed(
      "bad_password",
      "password",
      () => new BadRequestError({ messageKey: "security.password_incorrect" }),
    );
  }
  return mintStepUpToken(fastify, userId);
}

/** How many step-up codes one account may be sent in a window, and the window. */
const PHONE_CODES_PER_WINDOW = 3;
const PHONE_CODE_WINDOW_SECONDS = 15 * 60;

/**
 * Refuse an account that may not step up by a code to its phone.
 *
 * Built narrow on purpose. It is the proof of last resort, for the account
 * that has nothing else to give, and it is only as strong as the number:
 *
 * - **Only an account with no password and no second factor.** One with
 *   either proves that instead, so a stolen session plus a SIM swap is never a
 *   way around a password the owner set.
 * - **Only a customer.** A step-up token also opens the back office's write
 *   wall, and an operator's proof is their password and second factor.
 * - **Only the account's own verified login number**, never a contact number
 *   or one typed in the request.
 * - **Not a number verified recently** (`security_step_up_phone_cooldown_hours`,
 *   measured from `phoneVerifiedAt`): the number an attacker moved the account
 *   to is the one they hold. The moment that counts is the one the number was
 *   PROVED, not the one it was typed or changed: a number support set stays
 *   unverified until a code to it is typed back, and a cooldown counted from
 *   the change would already have run out by then.
 *   A number that ARRIVED recently with an older proof is refused too: an
 *   account merge moves a verified number, with its proof's time, onto the
 *   surviving account, and that is a tracked change of `phone`. So the
 *   window is open while either moment is recent: the proof, or the last
 *   change of the number.
 *   The number the account was made with, proved by the sign-up's own code
 *   and never changed since, is not a change and has no cooldown.
 */
async function assertPhoneStepUpAllowed(user: User): Promise<void> {
  if (user.role !== "CUSTOMER" || !user.phone || !user.phoneVerifiedAt) {
    throw new BadRequestError({ messageKey: "security.step_up_nothing_to_prove" });
  }
  const hours = await getStepUpPhoneCooldownHours();
  const since = Date.now() - hours * 60 * 60 * 1000;
  const verifiedAt = user.phoneVerifiedAt;
  const provedRecently = verifiedAt.getTime() >= since && !(await provedAtSignUp(user, verifiedAt));
  if (provedRecently || (await phoneChangedSince(user.id, new Date(since)))) {
    throw new BadRequestError({ messageKey: "security.step_up_phone_changed_recently" });
  }
}

/** How close to the account's creation a proof still counts as the sign-up's own. */
const SIGN_UP_PROOF_MS = 60 * 1000;

/**
 * Whether the verified number is the one the account was made with: proved as
 * the account was made (a first sign-in by phone writes both at once,
 * `createUserByPhone`), and never written since, by any tracked change.
 */
async function provedAtSignUp(user: User, verifiedAt: Date): Promise<boolean> {
  if (Math.abs(verifiedAt.getTime() - user.createdAt.getTime()) > SIGN_UP_PROOF_MS) {
    return false;
  }
  return !(await phoneChangedSince(user.id, new Date(0)));
}

export interface SentStepUpPhoneCode {
  codeLength: number;
  expiresInSeconds: number;
}

/**
 * Send a step-up code to the account's own verified phone.
 *
 * Refused, before anything is paid for, for an account that may not step up
 * this way (400), past three codes in fifteen minutes (429 with
 * `Retry-After`), and where no gateway can reach the number or text messages
 * are switched off (503), as the phone change refuses. The text goes through
 * `notify()` as the sign-in code does (`auth.otp_code_sms`), so it is metered,
 * ledgered and stopped by the kill switch like every other text, and a gateway
 * that sends approved patterns sends the pattern already bound to it.
 */
export async function requestStepUpPhoneCode(
  userId: string,
  meta: { ipAddress?: string; userAgent?: string } = {},
  logger?: FastifyBaseLogger,
): Promise<SentStepUpPhoneCode> {
  const user = await findUserById(userId);
  if (!user || user.deletedAt || user.status !== "ACTIVE") {
    throw new UnauthorizedError({ messageKey: "auth.user_gone" });
  }
  if (user.passwordHash || (await userRequiresSecondFactor(user))) {
    throw new BadRequestError({ messageKey: "security.step_up_phone_not_offered" });
  }
  await assertPhoneStepUpAllowed(user);
  const phone = user.phone as string;
  // A locked-out step-up accepts no code, so none is paid for: the wait is
  // said, as for the send cap.
  const lockout = await getLockoutPolicy();
  await proofFor(user, { ...meta, logger }).assertNotLockedOut(
    () =>
      new LimitReachedError(Math.ceil(lockout.windowMs / 1000), {
        messageKey: "security.step_up_phone_code_too_often",
      }),
  );

  // A number on `SMS_TEST_NUMBERS` (never in production) is sent nothing and
  // its code is its fixed one, as at the sign-in door.
  const fixed = smsTestCodeFor(phone);
  if (!fixed) {
    const reachable = (await kindStoppedBecause("sms")) ? [] : await channelsForKind("sms", phone);
    if (reachable.length === 0) {
      throw new ServiceUnavailableError({ messageKey: "security.step_up_phone_unavailable" });
    }
  }

  const budget = await countAndRead(`step-up:phone-send:${user.id}`, {
    limit: PHONE_CODES_PER_WINDOW,
    windowSeconds: PHONE_CODE_WINDOW_SECONDS,
    expectedInstances: 1,
    failClosed: true,
  });
  if (!budget.verdict.allowed) {
    throw new LimitReachedError(budget.retryAfterSeconds || PHONE_CODE_WINDOW_SECONDS, {
      messageKey: "security.step_up_phone_code_too_often",
    });
  }

  const policy = await otpPolicy();
  const code = fixed ?? generateNumericCode(policy.codeLength);
  const codeHash = hashOtpCode(code, requireEnv("OTP_PEPPER"));
  const stored = await storeStepUpPhoneCode(user.id, {
    codeHash,
    phone,
    ttlSeconds: policy.codeTtlSeconds,
  });
  if (!stored) {
    throw new ServiceUnavailableError({ messageKey: "security.step_up_phone_unavailable" });
  }
  if (fixed) {
    await recordAudit(
      {
        actorId: user.id,
        action: AuditAction.AuthOtpTestNumber,
        targetType: "user",
        targetId: user.id,
        metadata: { stage: "step_up_issued" },
      },
      logger,
    );
    return { codeLength: code.length, expiresInSeconds: policy.codeTtlSeconds };
  }
  const expiresAt = new Date(Date.now() + policy.codeTtlSeconds * 1000);
  await notify(
    "auth.otp_code_sms",
    { code, expiresAt: expiresAt.toISOString() },
    { user: phone, dedupeKey: `step-up-phone-${user.id}-${codeHash.slice(0, 12)}` },
  );
  return { codeLength: policy.codeLength, expiresInSeconds: policy.codeTtlSeconds };
}
