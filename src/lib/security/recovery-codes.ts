import { createHash, randomInt } from "node:crypto";

/**
 * Recovery codes — the offline fallback when a user loses their authenticator.
 * A fixed set is generated once (at enable / regenerate), shown to the user a
 * single time, and only ever stored as sha256 hashes. Each code is single-use;
 * consuming one flips its `usedAt` (see the two-factor repository).
 *
 * Plain sha256 (no slow KDF, no pepper) is sufficient here: unlike a 6-digit OTP
 * the codes carry ~49 bits of entropy each, so brute-forcing a leaked hash is
 * infeasible — the same reasoning as `hashOpaqueToken` for refresh tokens.
 */

const DEFAULT_COUNT = 10;
const GROUP_LENGTH = 5; // formatted as `xxxxx-xxxxx`

// Crockford-style alphabet: no 0/O/1/I/L/U so a code is unambiguous to read and
// retype. Digits and letters only, so normalization is a simple strip.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";

export interface GeneratedRecoveryCodes {
  /** The human-facing codes — surfaced to the user exactly once. */
  plain: string[];
  /** sha256 hashes to persist, index-aligned with {@link plain}. */
  hashes: string[];
}

/**
 * Canonicalizes a code so it hashes identically however the user typed it —
 * case-insensitive and ignoring the dash / any stray whitespace.
 */
export function hashRecoveryCode(code: string): string {
  const normalized = code.toUpperCase().replace(/[^0-9A-Z]/g, "");
  return createHash("sha256").update(normalized).digest("hex");
}

function randomGroup(): string {
  let group = "";
  for (let i = 0; i < GROUP_LENGTH; i += 1) {
    // randomInt draws from the platform CSPRNG with rejection sampling — never Math.random.
    group += ALPHABET[randomInt(0, ALPHABET.length)];
  }
  return group;
}

/** Generates `n` unique `xxxxx-xxxxx` codes plus their sha256 hashes. */
export function generateRecoveryCodes(n: number = DEFAULT_COUNT): GeneratedRecoveryCodes {
  const plain: string[] = [];
  const seen = new Set<string>();
  while (plain.length < n) {
    const code = `${randomGroup()}-${randomGroup()}`;
    if (seen.has(code)) {
      continue; // collisions are vanishingly unlikely, but guarantee uniqueness
    }
    seen.add(code);
    plain.push(code);
  }
  return { plain, hashes: plain.map(hashRecoveryCode) };
}
