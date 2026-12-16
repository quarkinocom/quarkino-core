import { describe, expect, it } from "vitest";
import { generateRecoveryCodes, hashRecoveryCode } from "../../src/lib/security/recovery-codes.js";

// T20.4 — recovery codes: format, uniqueness, and case/dash-insensitive hashing.

describe("recovery codes (T20.4)", () => {
  it("generates the requested count of unique `xxxxx-xxxxx` codes", () => {
    const { plain, hashes } = generateRecoveryCodes(10);
    expect(plain).toHaveLength(10);
    expect(hashes).toHaveLength(10);
    expect(new Set(plain).size).toBe(10); // all unique
    for (const code of plain) {
      expect(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/.test(code)).toBe(true);
    }
  });

  it("defaults to 10 codes", () => {
    expect(generateRecoveryCodes().plain).toHaveLength(10);
  });

  it("hashes are the sha256 of each code, index-aligned", () => {
    const { plain, hashes } = generateRecoveryCodes(3);
    for (let i = 0; i < plain.length; i += 1) {
      expect(hashes[i]).toBe(hashRecoveryCode(plain[i]!));
      expect(hashes[i]).toMatch(/^[0-9a-f]{64}$/); // sha256 hex
    }
  });

  it("hashing is case- and dash-insensitive and stable", () => {
    const canonical = hashRecoveryCode("ABCDE-FGHJK");
    expect(hashRecoveryCode("abcde-fghjk")).toBe(canonical);
    expect(hashRecoveryCode("abcdefghjk")).toBe(canonical); // no dash
    expect(hashRecoveryCode("  ABCDE - FGHJK  ")).toBe(canonical); // stray whitespace
  });

  it("does not leak the plaintext through the hash", () => {
    const { plain, hashes } = generateRecoveryCodes(1);
    expect(hashes[0]).not.toContain(plain[0]!.replace("-", ""));
    expect(hashes[0]).not.toBe(plain[0]);
  });

  it("draws fresh randomness across calls", () => {
    const a = generateRecoveryCodes(10).plain;
    const b = generateRecoveryCodes(10).plain;
    // Overlap between two independent 10-code sets is effectively impossible.
    expect(a.some((code) => b.includes(code))).toBe(false);
  });
});
