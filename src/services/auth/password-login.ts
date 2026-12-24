import { contactAddressOf } from "../notifications/contact-address.js";
import type { FastifyInstance } from "fastify";
import type { User } from "../../generated/prisma/client.js";
import {
  OtpTooSoonError,
  ServiceUnavailableError,
  TooManyOtpRequestsError,
  UnauthorizedError,
} from "../../utils/app-error.js";
import { verifyPasswordAtOneCost } from "../../utils/password.js";
import { recordAttempt } from "../security/login-attempt.service.js";
import { countRecentFailures } from "../../repositories/security/login-attempt.repository.js";
import { getLockoutPolicy } from "../settings/security-settings.js";
import {
  evaluateAntiAutomation,
  type AntiAutomationChallenge,
} from "../security/anti-automation.service.js";
import { isTrustedDevice } from "../security/trusted-device.service.js";
import {
  mintTwoFactorChallenge,
  userRequiresSecondFactor,
} from "../security/two-factor-login.service.js";
import { notify } from "../notifications/notify.js";
import { enabledIdentifiers, otpPolicy } from "../settings/auth-settings.js";
import { findUserByIdentifier } from "./identifiers.js";
import { passwordExpired, resolvePasswordPolicy } from "./password-policy.js";
import { assessSignIn, notifySuspiciousSignIn } from "../security/sign-in-risk.js";
import { issueOtp } from "./otp.service.js";
import { accountMaySignIn } from "./sign-in-gate.js";

/**
 * ONE password sign-in, used by the admin surface and the customer one
 * (M34 T34.4b).
 *
 * There were two paths and there is now one, which is the point of the
 * sub-task: an admin password check and a customer password check that drifted
 * apart would drift in exactly the places nobody looks — the lockout window, the
 * timing-blunt on an unknown account, whether a second factor is composed on
 * top. Every one of those is a security property, and the cheapest way to keep
 * two copies of a security property in step is to have one.
 *
 * ## What the CONTEXT decides, and what it does not
 *
 * The context decides who is eligible — an admin sign-in requires an ADMIN
 * account — and which ops notifications fire, because "a failed attempt against
 * a known admin" is a signal an ops inbox wants and "a failed customer attempt"
 * is background noise at any real volume.
 *
 * It decides NOTHING about the checks themselves. The lockout, the
 * anti-automation gate, the enumeration-blunting comparison and the second
 * factor apply identically, because a customer account is not a less important
 * account — it is the one with the order history in it.
 *
 * ## The second factor composes on top of every method (AC6)
 *
 * It is asked here, after the password and before the session, exactly as the
 * one-time-code path asks it after the code. A method that skipped it would be
 * a way around a policy the account holder switched on.
 */

export type SignInContext = "admin" | "customer";

export interface PasswordSignInParams {
  /** What the person typed: an email, a phone number, or a username. */
  identifier: string;
  password: string;
  context: SignInContext;
  ipAddress?: string;
  userAgent?: string;
  trustedDeviceToken?: string;
  powPrefix?: string;
  powSolution?: string;
  captchaToken?: string;
}

export type PasswordSignInResult =
  | { kind: "ok"; user: User }
  | { kind: "twoFactor"; challengeToken: string }
  | { kind: "antiAutomation"; challenge: AntiAutomationChallenge };

/**
 * Verify a password and compose the second factor, for either surface.
 *
 * Throws the SAME `auth.invalid_credentials` for every failure — unknown
 * identifier, wrong password, ineligible account, locked out — so no response
 * distinguishes them. The login-attempt LOG is precise; the answer is not.
 */
export async function signInWithPassword(
  fastify: FastifyInstance,
  params: PasswordSignInParams,
): Promise<PasswordSignInResult> {
  const [identifiers, { defaultCallingCode }] = await Promise.all([
    enabledIdentifiers(),
    otpPolicy(),
  ]);
  const match = await findUserByIdentifier(params.identifier, identifiers, { defaultCallingCode });
  const user = match?.user ?? null;
  // The log is keyed by what was TYPED, normalised. An attempt against an
  // identifier no account holds still has to be recorded against something, and
  // the raw input is the only honest key.
  const attemptKey = match?.value ?? params.identifier.trim().toLowerCase();

  const record = (success: boolean, failureReason: string | null, signals?: readonly string[]) =>
    recordAttempt(
      {
        email: attemptKey,
        userId: user?.id ?? null,
        success,
        failureReason,
        signals,
        method: "password",
        context: params.context,
        ipAddress: params.ipAddress,
        userAgent: params.userAgent,
      },
      fastify.log,
    );

  const invalid = new UnauthorizedError({ messageKey: "auth.invalid_credentials" });

  if (params.ipAddress) {
    const policy = await getLockoutPolicy();
    const since = new Date(Date.now() - policy.windowMs);
    const failures = await countRecentFailures(attemptKey, params.ipAddress, since);
    if (failures >= policy.maxFailures) {
      await record(false, "locked");
      // Only a real admin's lock alerts ops — bot spray at random addresses
      // must not be able to flood the inbox or confirm which ones exist.
      if (params.context === "admin" && accountMaySignIn(user, "admin")) {
        await notify(
          "auth.login.locked",
          { email: attemptKey, ip: params.ipAddress ?? "—", at: new Date().toISOString() },
          {
            dedupeKey: `auth-login-locked-${attemptKey}-${Math.floor(Date.now() / policy.windowMs)}`,
          },
        );
      }
      throw invalid;
    }

    const gate = await evaluateAntiAutomation(fastify, {
      email: attemptKey,
      ip: params.ipAddress,
      failures,
      powPrefix: params.powPrefix,
      powSolution: params.powSolution,
      captchaToken: params.captchaToken,
    });
    if ("challengeRequired" in gate) return { kind: "antiAutomation", challenge: gate };
  }

  if (!accountMaySignIn(user, params.context)) {
    // A hash comparison against a decoy where there is no hash, so an unknown
    // identifier costs the same time as a known one. Enumeration by stopwatch
    // is still enumeration.
    await verifyPasswordAtOneCost(user?.passwordHash, params.password);
    await record(false, user ? "inactive" : "unknown_account");
    throw invalid;
  }

  // `eligible` returned true, so the row exists — asserted rather than assumed,
  // because the narrowing is a human claim and this is the password check.
  if (!user) throw invalid;
  // At one cost for an account with no password too (M81 T81.14): most
  // customers of an instance that offers passwords will never have set one.
  if (!(await verifyPasswordAtOneCost(user.passwordHash, params.password))) {
    await record(false, "bad_password");
    if (params.context === "admin") {
      await notify(
        "admin.login.failed",
        { email: attemptKey, ip: params.ipAddress ?? "—", at: new Date().toISOString() },
        { dedupeKey: `admin-login-failed-${attemptKey}-${Date.now()}` },
      );
    }
    throw invalid;
  }

  // The password was right and stale (M34 T34.4c). Refused rather than
  // waved through with a warning: "you must change it" that still hands over a
  // session is a policy nobody has to obey.
  //
  // Checked AFTER the password, never before: an expired password must not be
  // discoverable without knowing it, or expiry becomes an oracle for which
  // accounts exist. And BEFORE the second step (F-017): asked after its early
  // return, an account with a second step never met expiry at all.
  if (passwordExpired(user, await resolvePasswordPolicy())) {
    await record(false, "expired");
    throw new UnauthorizedError({ messageKey: "auth.password_has_expired" });
  }

  // M64 T64.5: does this sign-in look like this account's own past?
  //
  // Placed after every refusal, so a suspicious sign-in is judged on a password
  // that was right and an account that was entitled to it. Judged earlier it
  // would be a second, worse oracle: a challenge for an address nobody has used
  // tells an attacker their guess reached a real account. And, like expiry,
  // before the second step (F-017), whose early return used to skip it.
  const risk = await assessSignIn({
    userId: user.id,
    context: params.context,
    success: true,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
    // 🔒 AC 6: an account with no password signs in BY email code, so the
    // "second" factor is the first factor and there is no second door. Asked of
    // the row rather than resolved twice: this function has just used the
    // password, so it knows.
    hasSecondDoor: Boolean(user.passwordHash),
  });

  // AC6. The password was right; the policy may still want a second factor, and
  // a method that skipped it would be a way around something the account holder
  // switched on. The second factor IS the challenge a suspicious sign-in would
  // get, so it is the one asked; the holder is still told (F-017), as a
  // sign-in that was stopped at the second step.
  const requiresSecond = await userRequiresSecondFactor(user);
  if (requiresSecond && !(await isTrustedDevice(user.id, params.trustedDeviceToken))) {
    if (risk.action !== "allow") {
      await notifySuspiciousSignIn({
        address: contactAddressOf(user),
        userId: user.id,
        signals: risk.signals,
        ipAddress: params.ipAddress,
        challenged: true,
      });
    }
    return {
      kind: "twoFactor",
      challengeToken: mintTwoFactorChallenge(fastify, user.id, params.context),
    };
  }

  if (risk.action === "challenge") {
    // The code is issued BEFORE the challenge is returned, so the person is
    // never shown a prompt for something that has not been sent. An account
    // holding a real second factor (on a trusted device here) uses it instead;
    // this is what an account with none has (AC 5).
    // The code goes to an email address. An account with none (M80 T80.16), or
    // one the code could not be sent to, has nothing to answer the challenge
    // with: it is still stopped and recorded, and told what it is told when a
    // code cannot reach an account at the code door, and never to type a code
    // that was not sent (F-276).
    const undeliverable =
      !requiresSecond && !(user.email && (await sendSuspicionCode(user.email, params)));
    // 🔴 F-003: NOT a success. Recorded as one, it ended the run of failures
    // the challenge was raised on, so posting the same password again found a
    // clean history and walked in without the code. The success is recorded
    // when the code is answered (`two-factor-login.service.ts`).
    await record(false, "risk_challenged", risk.signals);
    await notifySuspiciousSignIn({
      address: contactAddressOf(user),
      userId: user.id,
      signals: risk.signals,
      ipAddress: params.ipAddress,
      challenged: true,
    });
    if (undeliverable) {
      throw new ServiceUnavailableError({ messageKey: "auth.otp.channel_unavailable" });
    }
    return {
      kind: "twoFactor",
      challengeToken: mintTwoFactorChallenge(fastify, user.id, params.context, { risk: true }),
    };
  }

  await record(true, null);

  if (risk.action === "notify") {
    // The sign-in PROCEEDS. Nothing is ever blocked at this level, and a weak
    // signal is never blocked at any level: that is what keeps the feature
    // switched on (D64.5).
    await notifySuspiciousSignIn({
      address: contactAddressOf(user),
      userId: user.id,
      signals: risk.signals,
      ipAddress: params.ipAddress,
      challenged: false,
    });
  }

  return { kind: "ok", user };
}

/**
 * Send the one-time code that satisfies a suspicion challenge (AC 5).
 *
 * Says whether the code was sent. A mail failure must not turn a suspicious
 * sign-in into a 500, but nor may the person be told to type a code that never
 * left (F-276). The code goes through the OTP machinery that already signs
 * customers in, so nothing new is minted or stored.
 */
async function sendSuspicionCode(email: string, params: PasswordSignInParams): Promise<boolean> {
  try {
    const { code, expiresAt } = await issueOtp({
      email,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    });
    await notify(
      "auth.otp_code",
      { code, expiresAt: expiresAt.toISOString() },
      { user: email, dedupeKey: `suspicion-code-${email}-${Date.now()}` },
    );
    return true;
  } catch (error) {
    // A code asked for again too soon, or too often, is one already sent: the
    // person has one to type, and a refusal here would lock them out of their
    // own sign-in for as long as they keep trying.
    if (error instanceof OtpTooSoonError || error instanceof TooManyOtpRequestsError) return true;
    // Not a 500 on a correct password: the caller refuses the sign-in with the
    // code door's own "cannot be sent" answer (F-276).
    return false;
  }
}
