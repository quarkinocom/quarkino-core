import { describe, expect, it } from "vitest";
import {
  unsolvingNonce,
  leadingZeroBits,
  signPowChallenge,
  solvePow,
  verifyPowChallenge,
  verifyPowSolution,
} from "../../src/lib/security/pow.js";

// T20.12 — the pure proof-of-work primitive.

const SECRET = "pow-secret-xyz";

describe("proof-of-work (T20.12)", () => {
  it("counts leading zero bits", () => {
    expect(leadingZeroBits(Buffer.from([0x00, 0xff]))).toBe(8);
    expect(leadingZeroBits(Buffer.from([0x0f]))).toBe(4);
    expect(leadingZeroBits(Buffer.from([0xff]))).toBe(0);
    expect(leadingZeroBits(Buffer.from([0x00, 0x00]))).toBe(16);
  });

  it("signs + verifies a challenge bound to (email, ip), honoring expiry", () => {
    const { prefix, difficulty } = signPowChallenge(
      { email: "a@x.com", ip: "1.2.3.4", difficulty: 12, ttlMs: 60_000 },
      SECRET,
    );
    expect(difficulty).toBe(12);
    const v = verifyPowChallenge(prefix, SECRET);
    expect(v).toMatchObject({ email: "a@x.com", ip: "1.2.3.4", difficulty: 12 });

    // wrong secret / expired / tampered → null
    expect(verifyPowChallenge(prefix, "other")).toBeNull();
    expect(verifyPowChallenge(prefix, SECRET, Date.now() + 120_000)).toBeNull();
    expect(verifyPowChallenge(`${prefix}x`, SECRET)).toBeNull();
  });

  it("accepts only a nonce that meets the difficulty", () => {
    const { prefix } = signPowChallenge(
      { email: "a@x.com", ip: "1.2.3.4", difficulty: 10, ttlMs: 60_000 },
      SECRET,
    );
    const nonce = solvePow(prefix, 10);
    expect(verifyPowSolution(prefix, nonce, 10)).toBe(true);
    // A wrong answer is asked for, not assumed (#546): the prefix differs on
    // every run, and a fixed string such as "definitely-wrong" solves it once
    // in 1 024 runs. It did, on main's pipeline 8111.
    expect(verifyPowSolution(prefix, unsolvingNonce(prefix, 10), 10)).toBe(false);
    expect(verifyPowSolution(prefix, "", 10)).toBe(false);
    // A solution for a lower difficulty does not have to meet a higher one:
    // some nonce solves 10 and not 24. (The first to solve 10 also solves 24
    // once in 16 384 runs, so the case looks for one that does not.)
    const lower = Array.from({ length: 200_000 }, (_, n) => n.toString(36)).find(
      (candidate) =>
        verifyPowSolution(prefix, candidate, 10) && !verifyPowSolution(prefix, candidate, 24),
    );
    expect(lower).toBeDefined();
  });
});

describe("a wrong solution has to be proved wrong (#546)", () => {
  const DIFFICULTY = 8;

  it("never returns a nonce that solves, over many distinct prefixes", () => {
    for (let i = 0; i < 2_000; i += 1) {
      // A real challenge prefix carries an expiry, so it differs every run —
      // which is exactly why a FIXED wrong answer cannot be trusted.
      const prefix = `pow.${i}.${i * 7919}`;
      const nonce = unsolvingNonce(prefix, DIFFICULTY);
      expect(verifyPowSolution(prefix, nonce, DIFFICULTY), `${prefix}:${nonce}`).toBe(false);
    }
  });

  it("shows why a hardcoded wrong answer flakes", () => {
    let accidentallyRight = 0;
    const runs = 20_000;
    for (let i = 0; i < runs; i += 1) {
      if (verifyPowSolution(`pow.${i}.${i * 104729}`, "nope", DIFFICULTY)) accidentallyRight += 1;
    }
    // About 1 in 2^8. This is the whole of #546: the test was right 255 times
    // out of 256 and the 256th failure looked like shared state.
    expect(accidentallyRight).toBeGreaterThan(0);
    expect(accidentallyRight / runs).toBeLessThan(0.02);
  });
});
