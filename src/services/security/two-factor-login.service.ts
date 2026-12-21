import { signInNameOf } from "../auth/sign-in-name.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { findUserById, recordSuccessfulLogin } from "../../repositories/user/user.repository.js";
import {
  bumpLastStep,
  consumeRecoveryCode,
} from "../../repositories/security/two-factor.repository.js";
import { countRecentFailures } from "../../repositories/security/login-attempt.repository.js";
import { issueTokenPair, type IssuedTokenPair, type TokenMeta } from "../auth/token.service.js";
import { accountMaySignIn } from "../auth/sign-in-gate.js";
import { spendChallenge } from "./challenge-spend.js";
import { decryptSecret } from "../../lib/crypto/secret-box.js";
import { verifyTotp } from "../../lib/security/totp.js";
import { hashRecoveryCode } from "../../lib/security/recovery-codes.js";
import { recordAttempt } from "./login-attempt.service.js";
import { getLockoutPolicy } from "../settings/security-settings.js";
import {
  beginWebAuthnAuthentication,
  userHasWebAuthn,
  verifyWebAuthnAssertion,
  type AuthenticationOptionsResult,
} from "./webauthn.service.js";
import { rememberDevice, type MintedTrustedDevice } from "./trusted-device.service.js";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { notify } from "../notifications/notify.js";
import { UnauthorizedError } from "../../utils/app-error.js";
import { verifyOtp } from "../auth/otp.service.js";
import { consumeOtpToken } from "../../repositories/auth/otp-token.repository.js";

/**
 * The second step of a two-step login (M20 T20.7). When a 2FA-enabled user
 * passes the first factor (admin password / customer OTP), the caller mints a
 * short-lived *challenge* token instead of a session, and the frontend redeems
 * it here at `POST /auth/2fa` with a TOTP or recovery code. Generic across both
 * surfaces — the challenge carries the userId + context, so one endpoint serves
 * admins and customers alike.
 */

const CHALLENGE_TTL = "5m";
/** The same five minutes, in seconds, for the spend marker's TTL (#838). */
const CHALLENGE_TTL_SECONDS = 5 * 60;

export type LoginSurface = "admin" | "customer";

/** Why a second-factor attempt failed. Precise, because it is for the log. */
type TwoFactorFailure = "twofa_failed" | "locked" | "challenge_reused" | null;

export interface TwoFactorChallenge {
  twoFactorRequired: true;
  challengeToken: string;
}

/** Mint the purpose-scoped challenge token (never a session token — see the auth guards). */
export function mintTwoFactorChallenge(
  fastify: FastifyInstance,
  userId: string,
  surface: LoginSurface,
  options: { risk?: boolean } = {},
): string {
  // 🔴 `jti` is what makes the challenge spendable (#838). Without an identity
  // two challenges for one user were indistinguishable, and a challenge was
  // indistinguishable from itself a second time — so T30.14's AC4, "refuse a
  // challenge token that belongs to a different login attempt", could not be met
  // as built rather than merely failing.
  return fastify.jwt.sign(
    {
      userId,
      purpose: "2fa",
      ctx: surface,
      jti: randomUUID(),
      ...(options.risk ? { risk: true } : {}),
    },
    { expiresIn: CHALLENGE_TTL },
  );
}

/**
 * Whether an account must present a second factor at login — a TOTP secret OR
 * at least one registered passkey. Keeps WebAuthn-only accounts (no TOTP) behind
 * the second step too.
 */
export async function userRequiresSecondFactor(user: {
  id: string;
  twoFactorEnabledAt: Date | null;
  twoFactorSecret: string | null;
}): Promise<boolean> {
  if (user.twoFactorEnabledAt && user.twoFactorSecret) {
    return true;
  }
  return userHasWebAuthn(user.id);
}

/** Resolve a 2FA challenge token to WebAuthn assertion options (login step). */
export async function startWebAuthnLogin(
  fastify: FastifyInstance,
  challengeToken: string,
): Promise<AuthenticationOptionsResult> {
  const invalid = new UnauthorizedError({ messageKey: "security.invalid_two_factor_challenge" });
  let payload: { userId?: string; purpose?: string };
  try {
    payload = fastify.jwt.verify(challengeToken);
  } catch {
    throw invalid;
  }
  if (payload.purpose !== "2fa" || !payload.userId) {
    throw invalid;
  }
  return beginWebAuthnAuthentication(fastify, payload.userId);
}

export interface CompleteTwoFactorParams {
  challengeToken: string;
  /** A TOTP or recovery code. Omit when supplying a `webauthn` assertion. */
  code?: string;
  /** A WebAuthn assertion (with its own challenge token) as an alternative factor. */
  webauthn?: { authToken: string; response: AuthenticationResponseJSON };
  /** Opt in to "remember this browser" — mints a trusted-device token on success. */
  rememberDevice?: boolean;
  ipAddress?: string;
  userAgent?: string;
}

export interface CompleteTwoFactorResult {
  userId: string;
  tokens: IssuedTokenPair;
  surface: LoginSurface;
  /** Present only when `rememberDevice` was requested — set it as the cookie. */
  trustedDevice?: MintedTrustedDevice;
}

/**
 * Redeem a challenge + second factor for a real session. A single generic 401
 * covers every failure (bad/expired challenge, wrong code, locked) so nothing
 * about the account leaks; the attempt log records the precise reason.
 */
export async function completeTwoFactorLogin(
  fastify: FastifyInstance,
  params: CompleteTwoFactorParams,
): Promise<CompleteTwoFactorResult> {
  const invalid = new UnauthorizedError({ messageKey: "security.invalid_two_factor_challenge" });

  let payload: { userId?: string; purpose?: string; ctx?: string; risk?: boolean; jti?: string };
  try {
    payload = fastify.jwt.verify(params.challengeToken);
  } catch {
    throw invalid;
  }
  if (payload.purpose !== "2fa" || !payload.userId) {
    throw invalid;
  }
  /**
   * Whether this challenge was raised by SUSPICION rather than by policy
   * (M64 T64.5).
   *
   * Two things differ, and both are 🔒 rules rather than conveniences.
   *
   * An emailed one-time code satisfies it (AC 5). Without that, the feature
   * locks a legitimate person out of their own account on a new phone — and a
   * security feature that does that gets turned off, after which the account is
   * less safe than before it existed. If an attacker holds the mailbox the code
   * is worthless, but they could already reset the password, so it makes
   * nothing worse.
   *
   * And the soft lockout does NOT apply (AC 8). A challenge is not a rate
   * limiter, and conflating them hands an attacker a denial-of-service against
   * any account whose email they know: fail the challenge enough times and the
   * owner is locked out of a sign-in they were entitled to. The lockout still
   * bounds the FIRST factor, which is where password guessing happens.
   */
  const bySuspicion = payload.risk === true;

  const surface: LoginSurface = payload.ctx === "admin" ? "admin" : "customer";
  const user = await findUserById(payload.userId);
  // 🔴 The shared rule, and it is STRICTER here than the copy it replaces
  // (#835, W4.1). The three columns were written out inline and the
  // admin-surface clause was not among them, so an account demoted between the
  // challenge being minted and redeemed still completed an `admin` challenge.
  // The challenge carries the surface it was raised for; this now asks the same
  // question the first factor asked.
  //
  // 🔴 `!user ||` stays in front of the shared call, and it is not redundant:
  // the inline check this replaces was doing two jobs, and only one of them was
  // the rule. The other was narrowing `user` to non-null for the ninety lines
  // below. `accountMaySignIn` returns a boolean and narrows nothing — on
  // purpose, because its failing branch is where each door's
  // enumeration-blunting comparison needs the row it may or may not have — so
  // the null test has to be written where the narrowing is wanted.
  if (!user || !accountMaySignIn(user, surface)) {
    throw invalid;
  }

  /**
   * 🔒 A failed SUSPICION challenge is recorded under its own reason (AC 8).
   *
   * Not to hide it — the log stays precise — but so the soft lockout can
   * exclude it. Lifting the lockout CHECK inside this function was not enough
   * and the guard caught it: the failed rows were still written as ordinary
   * failures, so failing the challenge five times locked the account out of the
   * password sign-in. That is exactly the denial-of-service AC 8 names, one
   * layer further down than where it was being defended.
   */
  // 🔴 `challenge_reused` is in the union, and only in the LOG (#838). The
  // answer a reused challenge gets is the same `invalid` everything else gets —
  // telling a caller "that challenge was already spent" confirms it was real and
  // was redeemed, which is a fact about somebody else's session. The
  // login-attempt row is precise; the response is not. `password-login.ts` draws
  // exactly this line and says so.
  const reasonFor = (reason: TwoFactorFailure) =>
    reason === "twofa_failed" && bySuspicion ? "risk_challenge_failed" : reason;

  const record = (
    success: boolean,
    failureReason: TwoFactorFailure,
    method: "totp" | "recovery" | "webauthn" | "email_code",
  ) =>
    recordAttempt(
      {
        email: signInNameOf(user),
        userId: user.id,
        success,
        failureReason: reasonFor(failureReason),
        method,
        context: surface,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      fastify.log,
    );

  // The same soft lockout as the first factor (T20.3), keyed by (email, IP) —
  // so brute-forcing the 6-digit code is bounded too.
  //
  // 🔒 Except for a suspicion challenge, which must never lock (AC 8). See
  // `bySuspicion` above: the account holder failing a challenge they did not
  // ask for must not cost them the account.
  if (params.ipAddress && !bySuspicion) {
    const policy = await getLockoutPolicy();
    const since = new Date(Date.now() - policy.windowMs);
    const failures = await countRecentFailures(signInNameOf(user), params.ipAddress, since);
    if (failures >= policy.maxFailures) {
      await record(false, "locked", "totp");
      throw invalid;
    }
  }

  let method: "totp" | "recovery" | "webauthn" | "email_code";

  if (params.webauthn) {
    // Phishing-resistant path — verify the assertion (clone-checked inside).
    try {
      await verifyWebAuthnAssertion(fastify, {
        authToken: params.webauthn.authToken,
        response: params.webauthn.response,
        expectedUserId: user.id,
      });
    } catch {
      await record(false, "twofa_failed", "webauthn");
      throw invalid;
    }
    method = "webauthn";
  } else if (params.code && (user.twoFactorSecret || (await userHasWebAuthn(user.id)))) {
    /**
     * 🔴 The guard used to be `user.twoFactorSecret && params.code`, and the
     * `&&` was the whole of #856.
     *
     * A passkey-only account has no `twoFactorSecret`, so it fell past this
     * branch to the final `else` and a generic 401 — a recovery code could not
     * even be ATTEMPTED. Combined with there being no codes to attempt and no
     * way to mint any, one lost device ended the account permanently.
     *
     * The condition now asks whether the account has a second factor at all,
     * which is the same question `userRequiresSecondFactor` asked to raise this
     * challenge in the first place. TOTP is still tried first when it exists;
     * what changed is that a typed code reaches the recovery path for an account
     * whose only other factor is a passkey.
     *
     * The `bySuspicion` branch below is unaffected: it is reached only by an
     * account with NO second factor, which this condition still excludes.
     */
    const totp = user.twoFactorSecret
      ? verifyTotp(decryptSecret(user.twoFactorSecret), params.code, {
          lastStep: user.twoFactorLastStep ?? undefined,
        })
      : { ok: false as const, step: 0 };
    if (totp.ok) {
      await bumpLastStep(user.id, totp.step);
      method = "totp";
    } else {
      const consumed = await consumeRecoveryCode(user.id, hashRecoveryCode(params.code));
      if (!consumed) {
        await record(false, "twofa_failed", "totp");
        throw invalid;
      }
      method = "recovery";
      await notify(
        "auth.recovery_code_used",
        { at: new Date().toISOString() },
        { user: contactAddressOf(user) },
      );
    }
  } else if (bySuspicion && params.code) {
    /**
     * 🔴 The door that must stay open (AC 5).
     *
     * This branch is reached only when the challenge came from SUSPICION and
     * the account has no second factor to present — a person on a new phone
     * who has never enrolled a code. The emailed one-time code is what they
     * have, and it is issued through the same OTP machinery that already signs
     * customers in, so nothing new is minted, stored or verified here.
     *
     * Ordered LAST deliberately. An account that HAS a second factor reaches
     * one of the branches above and is never offered this instead — otherwise
     * a suspicion challenge would be satisfiable by mail on an account whose
     * owner deliberately turned on something stronger.
     */
    try {
      // The code was sent to an email address, so an account with none (M80
      // T80.16) was sent nothing and has nothing to present here.
      if (!user.email) throw invalid;
      const tokenId = await verifyOtp({
        email: user.email,
        code: params.code,
        log: fastify.log,
      });
      // Losing the claim is a failed second factor, not a silent pass (#1018):
      // the `catch` below records it and throws the same `invalid` everybody
      // else gets, so a raced code cannot satisfy a suspicion challenge.
      if (!(await consumeOtpToken(tokenId, user.id))) throw invalid;
    } catch {
      await record(false, "twofa_failed", "email_code");
      throw invalid;
    }
    method = "email_code";
  } else {
    // No usable factor supplied (e.g. a code for a WebAuthn-only account).
    await record(false, "twofa_failed", "totp");
    throw invalid;
  }

  // 🔴 Spent AFTER the factor verified and BEFORE any session exists (#838).
  //
  // Both halves of that ordering are the rule. Spending it earlier would burn a
  // challenge the legitimate person is still using every time they mistype a
  // code — turning a typo into "start again" and making the fix worse than the
  // defect. Spending it later would leave the window open across the one
  // statement that matters.
  //
  // A challenge minted before this shipped carries no `jti`; it is treated as
  // unspendable-but-valid for its remaining five minutes rather than refused, so
  // deploying this does not sign everybody mid-login out.
  if (payload.jti && !(await spendChallenge(payload.jti, CHALLENGE_TTL_SECONDS))) {
    await record(false, "challenge_reused", method);
    throw invalid;
  }

  await record(true, null, method);
  await recordSuccessfulLogin(user.id, Boolean(user.emailVerifiedAt));

  const meta: TokenMeta = { ipAddress: params.ipAddress, userAgent: params.userAgent };
  const tokens = await issueTokenPair(fastify, user.id, meta);

  // F-024: the notice a password sign-in to the back office sends. It was sent
  // only where no second step was asked, so the best protected accounts were
  // the ones nobody heard about.
  if (surface === "admin") {
    await notify(
      "admin.login.succeeded",
      {
        email: user.email ?? "",
        ip: params.ipAddress ?? "unknown",
        at: new Date().toISOString(),
      },
      { dedupeKey: `admin-login-ok-${user.id}-${Date.now()}` },
    );
  }

  const trustedDevice = params.rememberDevice
    ? await rememberDevice(user.id, { ipAddress: params.ipAddress, userAgent: params.userAgent })
    : undefined;

  return { userId: user.id, tokens, surface, trustedDevice };
}
