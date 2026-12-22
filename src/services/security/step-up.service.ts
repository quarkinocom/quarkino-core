import { proofFor } from "./proof-lockout.js";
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
import { getStepUpMaxAgeMinutes } from "../settings/security-settings.js";
import {
  beginWebAuthnAuthentication,
  verifyWebAuthnAssertion,
  type AuthenticationOptionsResult,
} from "./webauthn.service.js";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { userRequiresSecondFactor } from "./two-factor-login.service.js";
import { BadRequestError, UnauthorizedError } from "../../utils/app-error.js";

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
  await proof.assertNotLockedOut(() =>
    requiresSecond
      ? new BadRequestError({ messageKey: "security.code_invalid" })
      : new BadRequestError({ messageKey: "security.password_incorrect" }),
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
    throw new BadRequestError({ messageKey: "security.step_up_nothing_to_prove" });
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
