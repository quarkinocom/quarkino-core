import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** Generates a cryptographically secure numeric code, zero-padded to `length` digits. */
export function generateNumericCode(length: number): string {
  const max = 10 ** length;
  const code = randomInt(0, max);
  return code.toString().padStart(length, "0");
}

/**
 * OTP codes are only 6 digits — 1,000,000 possibilities — which a plain hash
 * would make trivially brute-forceable offline if the database ever leaked.
 * HMAC with a server-side pepper (OTP_PEPPER, never stored in the database)
 * closes that gap without needing a slow KDF like bcrypt, which isn't
 * warranted for a code that's only valid for a few minutes anyway.
 */
export function hashOtpCode(code: string, pepper: string): string {
  return createHmac("sha256", pepper).update(code).digest("hex");
}

/** Constant-time comparison so response timing can't leak how close a guess was. */
export function verifyOtpCodeHash(code: string, pepper: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashOtpCode(code, pepper), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  if (actual.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(actual, expected);
}

/**
 * High-entropy opaque token used for refresh tokens — intentionally NOT a
 * JWT (see the architecture notes: refresh tokens are compared by hash
 * against the database, not decoded/verified like an access token).
 */
export function generateOpaqueToken(): string {
  return randomBytes(48).toString("base64url");
}

/**
 * Plain SHA-256 is sufficient here (unlike the OTP code) because the input
 * space is 384 bits — brute-forcing the hash offline is computationally
 * infeasible regardless of pepper.
 */
export function hashOpaqueToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
