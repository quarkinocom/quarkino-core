import { randomBytes } from "node:crypto";
import argon2 from "argon2";

/**
 * Password hashing, for an operator's account and for a customer's where the
 * instance offers password sign-in (M81 T81.14). We use argon2id, the memory-hard variant recommended by OWASP,
 * which resists both GPU and side-channel attacks. The salt is generated and
 * embedded in the encoded hash by the library, so callers store a single
 * string and never manage salts themselves.
 */
const ARGON2_OPTIONS: argon2.HashOptions = {
  type: argon2.argon2id,
  // Sensible interactive-login cost. Tuned to be comfortably above the
  // OWASP floor without making a login request feel slow.
  memoryCost: 19_456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
};

export function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, ARGON2_OPTIONS);
}

/**
 * Verifies a plaintext password against a stored encoded hash. Returns false
 * (never throws) on a malformed/empty hash so a corrupt or absent credential
 * reads as "wrong password" rather than crashing the login handler.
 */
export async function verifyPassword(
  hash: string | null | undefined,
  plain: string,
): Promise<boolean> {
  if (!hash) {
    return false;
  }
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

/**
 * A hash of a password nobody knows, made once per process with the same
 * parameters as a real one, so a comparison against it costs what a real
 * comparison costs.
 */
let decoyHash: Promise<string> | undefined;

/**
 * `verifyPassword`, at one cost whether or not there is a hash (M81 T81.14).
 *
 * `verifyPassword` answers at once for an account with no password, and for no
 * account at all. At a sign-in door that is a stopwatch's answer to "does this
 * identifier name an account that has a password": the refusal is the same
 * sentence, and one arrives after an argon2 comparison while the other does
 * not. Operators were the only accounts with a password, so the door told
 * apart "an operator" and "nobody"; with customers holding passwords it would
 * tell apart every account that has set one. So the door compares against a
 * decoy where there is nothing to compare against, and the answer is false
 * either way.
 */
export async function verifyPasswordAtOneCost(
  hash: string | null | undefined,
  plain: string,
): Promise<boolean> {
  if (hash) return verifyPassword(hash, plain);
  decoyHash ??= hashPassword(randomBytes(32).toString("base64url"));
  await verifyPassword(await decoyHash, plain);
  return false;
}
