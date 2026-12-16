import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * A hashcash-style proof-of-work (M20 T20.12) that slows bots before the hard
 * lockout without blocking humans. The server issues a signed, expiring
 * *challenge prefix* bound to (email, IP); the client finds a nonce so that
 * `sha256(prefix + ":" + nonce)` has at least `difficulty` leading zero bits.
 * Pure + secret-injected, so it's unit-testable and free of I/O.
 */

interface PowPayload {
  email: string;
  ip: string;
  d: number; // difficulty (leading zero bits)
  exp: number; // epoch ms
  n: string; // random nonce so each challenge prefix is unique
}

export interface PowChallenge {
  prefix: string;
  difficulty: number;
}

export function signPowChallenge(
  params: { email: string; ip: string; difficulty: number; ttlMs: number },
  secret: string,
): PowChallenge {
  const payload: PowPayload = {
    email: params.email,
    ip: params.ip,
    d: params.difficulty,
    exp: Date.now() + params.ttlMs,
    n: randomBytes(9).toString("base64url"),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return { prefix: `${body}.${sig}`, difficulty: params.difficulty };
}

interface VerifiedPow {
  email: string;
  ip: string;
  difficulty: number;
}

/** Verify a challenge prefix's signature + expiry (not the solution). */
export function verifyPowChallenge(
  prefix: string,
  secret: string,
  now = Date.now(),
): VerifiedPow | null {
  const dot = prefix.indexOf(".");
  if (dot <= 0) return null;
  const body = prefix.slice(0, dot);
  const sig = prefix.slice(dot + 1);

  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let payload: PowPayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as PowPayload;
  } catch {
    return null;
  }
  if (
    typeof payload.email !== "string" ||
    typeof payload.ip !== "string" ||
    typeof payload.d !== "number" ||
    typeof payload.exp !== "number"
  ) {
    return null;
  }
  if (payload.exp <= now) return null;
  return { email: payload.email, ip: payload.ip, difficulty: payload.d };
}

/** Number of leading zero bits in a byte buffer. */
export function leadingZeroBits(buffer: Buffer): number {
  let bits = 0;
  for (const byte of buffer) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    for (let mask = 0x80; mask > 0; mask >>= 1) {
      if ((byte & mask) === 0) bits += 1;
      else return bits;
    }
    return bits;
  }
  return bits;
}

/** True iff `nonce` solves the prefix at the given difficulty. */
export function verifyPowSolution(prefix: string, nonce: string, difficulty: number): boolean {
  if (typeof nonce !== "string" || nonce.length === 0) return false;
  const hash = createHash("sha256").update(`${prefix}:${nonce}`).digest();
  return leadingZeroBits(hash) >= difficulty;
}

/** Brute-force a solving nonce — for tests / reference clients only. */
export function solvePow(prefix: string, difficulty: number): string {
  for (let n = 0; ; n += 1) {
    const nonce = n.toString(36);
    if (verifyPowSolution(prefix, nonce, difficulty)) return nonce;
  }
}

/**
 * A nonce that is guaranteed NOT to solve — for tests / reference clients only.
 *
 * The obvious way to test a rejected challenge is a hardcoded wrong answer like
 * `"nope"`, and it is wrong 255 times out of 256 at difficulty 8. The 256th time
 * it is right: a challenge prefix carries an expiry, so it differs on every run,
 * and `sha256(prefix + ":nope")` therefore lands in the accepted band about
 * `1 / 2^difficulty` of the time. That is not a hypothetical — it is what
 * #546 turned out to be, measured at exactly the theoretical rate.
 *
 * So a test that means "a wrong solution" asks for one instead of assuming it.
 */
export function unsolvingNonce(prefix: string, difficulty: number): string {
  for (let n = 0; ; n += 1) {
    const nonce = `nope${n}`;
    if (!verifyPowSolution(prefix, nonce, difficulty)) return nonce;
  }
}
