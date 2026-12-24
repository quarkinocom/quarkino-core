import type { FastifyBaseLogger, FastifyRequest } from "fastify";
import { countRecentFailures } from "../../repositories/security/login-attempt.repository.js";
import { getLockoutPolicy } from "../settings/security-settings.js";
import { recordAttempt } from "./login-attempt.service.js";
import { signInNameOf } from "../auth/sign-in-name.js";

/**
 * A secret asked of somebody who is already signed in, counted and limited
 * exactly as the sign-in door counts and limits it (F-005, F-007).
 *
 * The password and the codes a signed-in person types to turn off their second
 * step, replace their recovery codes, step up or change their own credentials
 * are the same secrets the door protects. Asked without a count, an open session
 * was a guessing oracle at the speed of the write tier: about a hundred guesses
 * a minute against a six-digit code. Here every wrong answer is a failed attempt
 * in the one ledger, under the same (account, address) key, so a guess spent on
 * a proof and a guess spent at the door draw from the same allowance.
 *
 * One refusal for a wrong answer and for a locked-out one, chosen by the caller:
 * an answer that said "locked" would tell whoever is guessing that the next
 * guesses are not being compared at all.
 */

export interface ProofRequest {
  ipAddress?: string;
  userAgent?: string;
  logger?: FastifyBaseLogger;
}

/** What a proof needs to know about the request, read where the request is. */
export function proofRequestOf(request: FastifyRequest): ProofRequest {
  return { ipAddress: request.ip, userAgent: request.headers["user-agent"], logger: request.log };
}

export interface ProofSubject {
  id: string;
  email: string | null;
  phone: string | null;
  role: string;
}

export interface Proof {
  readonly subject: ProofSubject;
  readonly request: ProofRequest;
  /** Throw when the allowance is spent, after recording the refused try. */
  assertNotLockedOut(refusal: () => Error): Promise<void>;
  /** Record a wrong answer and return the refusal to throw. */
  failed(
    reason: "bad_password" | "twofa_failed",
    method: "password" | "totp" | "webauthn" | "otp",
    refusal: () => Error,
  ): Promise<Error>;
}

export function proofFor(subject: ProofSubject, request: ProofRequest): Proof {
  const name = signInNameOf(subject);
  const record = (reason: string, method: "password" | "totp" | "webauthn" | "otp") =>
    recordAttempt(
      {
        email: name,
        userId: subject.id,
        success: false,
        failureReason: reason,
        method,
        context: subject.role === "CUSTOMER" ? "customer" : "admin",
        ipAddress: request.ipAddress,
        userAgent: request.userAgent,
      },
      request.logger,
    );

  return {
    subject,
    request,
    async assertNotLockedOut(refusal) {
      // No address, no key to count under: the same latitude the door gives a
      // caller it cannot place (a direct service call in a test, a script).
      if (!request.ipAddress) return;
      const policy = await getLockoutPolicy();
      const since = new Date(Date.now() - policy.windowMs);
      if ((await countRecentFailures(name, request.ipAddress, since)) >= policy.maxFailures) {
        await record("locked", "password");
        throw refusal();
      }
    },
    async failed(reason, method, refusal) {
      await record(reason, method);
      return refusal();
    },
  };
}
