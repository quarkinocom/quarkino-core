import { signInNameOf } from "../auth/sign-in-name.js";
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
import { userRequiresSecondFactor } from "./two-factor-login.service.js";
import { recordAttempt } from "./login-attempt.service.js";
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
}

/**
 * Re-verify the acting user and mint a fresh step-up token. A 2FA-enrolled user
 * must present a TOTP or recovery code (a password alone is not enough); a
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

  const fail = (reason: "twofa_failed" | "bad_password", method: "totp" | "password") =>
    recordAttempt(
      {
        email: signInNameOf(user),
        userId: user.id,
        success: false,
        failureReason: reason,
        method,
        context: user.role === "ADMIN" ? "admin" : "customer",
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
      logger,
    );

  const requiresSecond = await userRequiresSecondFactor(user);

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
    await fail("twofa_failed", "totp");
    throw new BadRequestError({ messageKey: "security.code_invalid" });
  }

  // Non-2FA admin — the account password is the step-up proof.
  const ok = await verifyPassword(user.passwordHash, input.password ?? "");
  if (!ok) {
    await fail("bad_password", "password");
    throw new BadRequestError({ messageKey: "security.password_incorrect" });
  }
  return mintStepUpToken(fastify, userId);
}
