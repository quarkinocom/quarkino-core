import type { FastifyInstance } from "fastify";
import { getAntiAutomationConfig } from "../settings/security-settings.js";
import {
  signPowChallenge,
  verifyPowChallenge,
  verifyPowSolution,
  type PowChallenge,
} from "../../lib/security/pow.js";
import { verifyCaptcha } from "./captcha.js";

/**
 * Anti-automation gate (M20 T20.12). Once an (email, IP) has accumulated a few
 * recent failures — but before the hard lockout — a login must clear a
 * proof-of-work puzzle (or a CAPTCHA, when configured) before the password is
 * even checked. Self-contained: PoW needs no external infra; CAPTCHA is opt-in.
 */

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export interface AntiAutomationChallenge {
  challengeRequired: true;
  powChallenge?: PowChallenge;
  captcha?: { provider: string };
}

export interface AntiAutomationInput {
  email: string;
  ip: string;
  /** Recent failure count for (email, IP) — from the same window as the lockout. */
  failures: number;
  powPrefix?: string;
  powSolution?: string;
  captchaToken?: string;
}

export type AntiAutomationResult = { satisfied: true } | AntiAutomationChallenge;

/**
 * Decide whether a login may proceed. Returns `{ satisfied: true }` when below
 * the threshold or when the supplied PoW/CAPTCHA solution is valid; otherwise a
 * challenge for the client to solve and retry.
 */
export async function evaluateAntiAutomation(
  fastify: FastifyInstance,
  input: AntiAutomationInput,
): Promise<AntiAutomationResult> {
  const config = await getAntiAutomationConfig();
  if (input.failures < config.powAfterFailures) {
    return { satisfied: true };
  }

  if (config.captchaProvider && config.captchaSecret) {
    const ok = await verifyCaptcha(
      config.captchaProvider,
      config.captchaSecret,
      input.captchaToken,
    );
    return ok
      ? { satisfied: true }
      : { challengeRequired: true, captcha: { provider: config.captchaProvider } };
  }

  // Proof-of-work path (the self-contained default).
  const secret = fastify.config.JWT_SECRET;
  if (input.powPrefix && input.powSolution) {
    const verified = verifyPowChallenge(input.powPrefix, secret);
    if (
      verified &&
      verified.email === input.email &&
      verified.ip === input.ip &&
      verifyPowSolution(input.powPrefix, input.powSolution, verified.difficulty)
    ) {
      return { satisfied: true };
    }
  }

  const challenge = signPowChallenge(
    { email: input.email, ip: input.ip, difficulty: config.difficulty, ttlMs: CHALLENGE_TTL_MS },
    secret,
  );
  return { challengeRequired: true, powChallenge: challenge };
}
