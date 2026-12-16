import type { FastifyInstance } from "fastify";
import { getUgcPowBits } from "../settings/ugc-settings.js";
import {
  signPowChallenge,
  verifyPowChallenge,
  verifyPowSolution,
  type PowChallenge,
} from "../../lib/security/pow.js";

/**
 * Optional proof-of-work gate on UGC posting (M24 T24.4), reusing the M20 PoW
 * primitives. Off by default (`ugc_pow_bits = 0`); when a project turns it on,
 * a post must carry a valid PoW solution bound to the caller's IP or it's
 * refused with a fresh challenge to solve and retry — a cheap, infra-free brake
 * on headless spam floods that already respect the rate limit.
 */

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const POW_BINDING = "ugc"; // the pow lib binds to an "email"; UGC has none, so a constant tag

export interface UgcPowInput {
  powPrefix?: string;
  powSolution?: string;
}

export type UgcPowResult =
  { satisfied: true } | { challengeRequired: true; powChallenge: PowChallenge };

export async function ensureUgcPow(
  fastify: FastifyInstance,
  ip: string,
  input: UgcPowInput,
): Promise<UgcPowResult> {
  const bits = await getUgcPowBits();
  if (bits <= 0) return { satisfied: true };

  const secret = fastify.config.JWT_SECRET;
  if (input.powPrefix && input.powSolution) {
    const verified = verifyPowChallenge(input.powPrefix, secret);
    if (
      verified &&
      verified.email === POW_BINDING &&
      verified.ip === ip &&
      verifyPowSolution(input.powPrefix, input.powSolution, verified.difficulty)
    ) {
      return { satisfied: true };
    }
  }

  const powChallenge = signPowChallenge(
    { email: POW_BINDING, ip, difficulty: bits, ttlMs: CHALLENGE_TTL_MS },
    secret,
  );
  return { challengeRequired: true, powChallenge };
}
