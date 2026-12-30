import { randomBytes } from "node:crypto";
import { smsTestCodeFor } from "../../config/sms-test-numbers.js";
import type { FastifyBaseLogger } from "fastify";
import { generateNumericCode, hashOtpCode, verifyOtpCodeHash } from "../../utils/crypto.js";
import { requireEnv } from "../../config/load-env.js";
import {
  InvalidOtpError,
  OtpLockedError,
  OtpTooSoonError,
  TooManyOtpRequestsError,
  ValidationError,
} from "../../utils/app-error.js";
import {
  countRecentOtpRequests,
  createOtpToken,
  findActiveOtpToken,
  findOtpTokenByChallenge,
  tryOtpCode,
  isOtpRequestLimitReached,
  lastOtpRequestAt,
  type OtpIdentifier,
} from "../../repositories/auth/otp-token.repository.js";
import { completePhoneNumber } from "../../utils/phone.js";
import { normalise } from "./identifiers.js";
import { otpPolicy, type OtpPolicy } from "../settings/auth-settings.js";

export type { OtpIdentifier } from "../../repositories/auth/otp-token.repository.js";

/** The length every code had before it was a setting, and the length of a row that records none. */
const LEGACY_CODE_LENGTH = 6;

/**
 * Read what somebody typed as the identifier a code is sent to (M80 T80.9).
 *
 * An `@` makes it an email address. Otherwise it is a phone number, and a
 * DESTINATION, so it is held to the storage form (`utils/phone.ts`) and not to
 * the loose lookup form: a code is about to be sent to it. A number written
 * with its country code is taken as written. One in its national form
 * (`0912…`) is completed with the instance's default calling code, and where
 * the instance has none it is not a phone number here: guessing a country sends
 * a stranger somebody's code.
 */
export function readOtpIdentifier(
  raw: string,
  defaultCallingCode: string | null,
): OtpIdentifier | null {
  const typed = raw.trim();
  if (typed.includes("@")) {
    const email = normalise("email", typed);
    return email ? { kind: "email", value: email } : null;
  }
  const phone = completePhoneNumber(typed, defaultCallingCode);
  return phone ? { kind: "phone", value: phone } : null;
}

export interface IssueOtpParams {
  /** Whom the code is for. `email` is the same thing said the way 1.0 said it. */
  identifier?: OtpIdentifier;
  email?: string;
  /** Read once by the caller, so the answer and the code agree on it. */
  policy?: OtpPolicy;
  ipAddress?: string;
  userAgent?: string;
}

export interface IssueOtpResult {
  /** Raw code — the caller sends it and never logs it in production. */
  code: string;
  expiresAt: Date;
  /** What the client presents with the code. */
  challengeId: string;
  codeLength: number;
  /** The number is on `SMS_TEST_NUMBERS`: the code is its fixed one, and no text is sent. */
  testNumber?: boolean;
}

export async function issueOtp(params: IssueOtpParams): Promise<IssueOtpResult> {
  const policy = params.policy ?? (await otpPolicy());
  const identifier: OtpIdentifier = params.identifier ?? {
    kind: "email",
    value: (params.email ?? "").trim().toLowerCase(),
  };

  // The wait first: it is the more specific answer, and it says how long.
  if (policy.resendAfterSeconds > 0) {
    const last = await lastOtpRequestAt(identifier);
    if (last) {
      const left = policy.resendAfterSeconds - Math.floor((Date.now() - last.getTime()) / 1000);
      if (left > 0) {
        throw new OtpTooSoonError(left, {
          messageKey: "auth.otp.too_soon",
          params: { seconds: left },
        });
      }
    }
  }

  const recentRequestCount = await countRecentOtpRequests(identifier);
  if (isOtpRequestLimitReached(recentRequestCount)) {
    throw new TooManyOtpRequestsError();
  }

  // A listed test number's code is its fixed one (`sms-test-numbers.ts`);
  // everything else about the challenge is the real one.
  const fixed = identifier.kind === "phone" ? smsTestCodeFor(identifier.value) : null;
  const code = fixed ?? generateNumericCode(policy.codeLength);
  const codeLength = code.length;
  const codeHash = hashOtpCode(code, requireEnv("OTP_PEPPER"));
  const expiresAt = new Date(Date.now() + policy.codeTtlSeconds * 1000);
  const challengeId = randomBytes(24).toString("base64url");

  await createOtpToken({
    identifier,
    challengeId,
    codeLength,
    codeHash,
    expiresAt,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });

  return { code, expiresAt, challengeId, codeLength, ...(fixed ? { testNumber: true } : {}) };
}

export interface VerifyOtpParams {
  /**
   * How the code is named: by the challenge the request answered with, or — as
   * 1.0 did — by the email address it was sent to.
   */
  challengeId?: string;
  email?: string;
  code: string;
  /**
   * Where the precise reason goes (#836).
   *
   * Optional, because a caller that has no logger still gets the right ANSWER —
   * the one thing that must not depend on wiring. What it loses is the record,
   * and that is visible in the absence of a line rather than in a body that
   * says too much.
   */
  log?: FastifyBaseLogger;
}

export interface VerifiedOtp {
  tokenId: string;
  identifier: OtpIdentifier;
}

/**
 * Verifies a submitted code. Returns the id of the token that was matched —
 * the caller (see auth.service.ts) marks it consumed, since that also needs the
 * resolved User id, which this function doesn't know.
 *
 * ## Two ways to name the code, and two sets of answers
 *
 * By **email**, the answer to everything but a lock is one body (#836): an
 * address is public, so "there is a code waiting for this person" is a fact
 * about them that an unauthenticated caller must not be told.
 *
 * By **challenge**, each failure has its own key (M80 T80.9). A challenge id is
 * random and was handed to whoever asked for the code, so the caller holding it
 * is told what they already could work out: that the code is wrong, that it is
 * too old, that they have tried too often.
 */
export async function verifyOtp(params: VerifyOtpParams): Promise<string> {
  return (await verifyOtpFor(params)).tokenId;
}

/** The same check, also saying whom the code was for: what a sign-in needs to find the account. */
export async function verifyOtpFor(params: VerifyOtpParams): Promise<VerifiedOtp> {
  const pepper = requireEnv("OTP_PEPPER");
  const policy = await otpPolicy();

  if (params.challengeId !== undefined) {
    const token = await findOtpTokenByChallenge(params.challengeId);
    if (!token || token.consumedAt || token.expiresAt.getTime() <= Date.now()) {
      throw new InvalidOtpError({ messageKey: "auth.otp.expired" });
    }
    // Spent already: said before the length is judged, as it always was. The
    // count that decides is the one read under the lock below.
    if (token.attempts >= policy.maxAttempts) {
      throw new OtpLockedError({ messageKey: "auth.otp.too_many_attempts" });
    }
    // The length this challenge was issued with, whatever the setting says now.
    const length = token.codeLength ?? LEGACY_CODE_LENGTH;
    if (params.code.length !== length) {
      // Not an attempt: nobody guesses a code by sending the wrong number of digits.
      throw new ValidationError(
        { code: "auth.otp.code_length" },
        { messageKey: "auth.otp.code_length", params: { length } },
      );
    }
    // Counted under a lock on the code's row (F-023), so parallel guesses
    // cannot all be compared against one count.
    const tried = await tryOtpCode(token.id, policy.maxAttempts, (hash) =>
      verifyOtpCodeHash(params.code, pepper, hash),
    );
    if (tried.kind === "locked") {
      throw new OtpLockedError({ messageKey: "auth.otp.too_many_attempts" });
    }
    if (tried.kind === "wrong") {
      params.log?.info(
        { challenge: token.id, reason: "auth.otp.wrong_code" },
        "otp verify refused: wrong code",
      );
      // The last try burns the challenge, and says so: the right code no longer works.
      if (tried.attempts >= policy.maxAttempts) {
        throw new OtpLockedError({ messageKey: "auth.otp.too_many_attempts" });
      }
      // How many tries are left, so the screen can say so before the last one
      // burns the code. Told only to the holder of the challenge, who could
      // count the refusals themselves; the email path below stays uniform.
      throw new InvalidOtpError({
        messageKey: "auth.otp.wrong_code",
        details: { attemptsLeft: policy.maxAttempts - tried.attempts },
      });
    }
    return { tokenId: token.id, identifier: identifierOf(token) };
  }

  const email = (params.email ?? "").trim().toLowerCase();
  const token = email ? await findActiveOtpToken({ kind: "email", value: email }) : null;
  if (!token) {
    // \u{1F534} The SAME body a wrong code gets (#836).
    //
    // It used to say "No active code for this email. Request a new one.", which
    // is a better message and the wrong answer: one unauthenticated request per
    // address told anybody whether a sign-in was IN FLIGHT for that person
    // right now. That is not an account-existence oracle — S10 of the endpoint
    // test proves addresses with and without a `User` row are byte-identical,
    // and they still are — but "they are signing in at this moment" is a fact
    // about a person, and it is what times a phishing message to arrive while
    // somebody is already expecting a code.
    //
    // `password-login.ts` draws this line first and states it: the attempt LOG
    // is precise, and the answer is not. `auth.otp_no_active_code` stays in the
    // catalogue for exactly that — the log line below — and is deliberately no
    // longer reachable in a response.
    params.log?.info({ reason: "auth.otp_no_active_code" }, "otp verify refused: no active code");
    throw new InvalidOtpError();
  }

  // Counted under a lock on the code's row, as above (F-023).
  const tried = await tryOtpCode(token.id, policy.maxAttempts, (hash) =>
    verifyOtpCodeHash(params.code, pepper, hash),
  );
  if (tried.kind === "locked") {
    throw new OtpLockedError();
  }
  if (tried.kind === "wrong") {
    params.log?.info(
      { challenge: token.id, reason: "auth.otp_invalid_code" },
      "otp verify refused: wrong code",
    );
    throw new InvalidOtpError();
  }

  return { tokenId: token.id, identifier: { kind: "email", value: email } };
}

function identifierOf(token: { email: string | null; phone: string | null }): OtpIdentifier {
  if (token.phone) return { kind: "phone", value: token.phone };
  return { kind: "email", value: token.email ?? "" };
}
