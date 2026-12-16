import argon2 from "argon2";
import { describe, expect, it, vi } from "vitest";
import { hashPassword, verifyPassword, verifyPasswordAtOneCost } from "./password.js";

describe("password hashing", () => {
  it("produces an argon2id encoded hash, not the plaintext", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(hash).not.toContain("correct horse battery staple");
  });

  it("verifies the correct password", async () => {
    const hash = await hashPassword("s3cret-passphrase");
    expect(await verifyPassword(hash, "s3cret-passphrase")).toBe(true);
  });

  it("rejects a wrong password", async () => {
    const hash = await hashPassword("s3cret-passphrase");
    expect(await verifyPassword(hash, "not-it")).toBe(false);
  });

  it("uses a random salt (same input → different hashes)", async () => {
    const [a, b] = await Promise.all([hashPassword("same"), hashPassword("same")]);
    expect(a).not.toBe(b);
    expect(await verifyPassword(a, "same")).toBe(true);
    expect(await verifyPassword(b, "same")).toBe(true);
  });

  it("returns false (never throws) for a null/empty/garbage hash", async () => {
    expect(await verifyPassword(null, "x")).toBe(false);
    expect(await verifyPassword(undefined, "x")).toBe(false);
    expect(await verifyPassword("", "x")).toBe(false);
    expect(await verifyPassword("not-a-real-hash", "x")).toBe(false);
  });

  it("compares against a decoy where there is no hash, so no hash costs what a hash costs (M81 T81.14)", async () => {
    // Everything before the salt: the variant, the version and the costs.
    const parametersOf = (hash: string) => hash.split("$").slice(0, 4).join("$");
    const real = parametersOf(await hashPassword("a real one"));
    expect(real).toMatch(/^\$argon2id\$v=\d+\$m=\d+/);
    const verify = vi.spyOn(argon2, "verify");
    try {
      // The control: the plain function does no work at all for an absent hash.
      expect(await verifyPassword(null, "anything")).toBe(false);
      expect(verify).not.toHaveBeenCalled();

      for (const absent of [null, undefined, ""]) {
        verify.mockClear();
        expect(await verifyPasswordAtOneCost(absent, "anything")).toBe(false);
        expect(verify).toHaveBeenCalledTimes(1);
        // A hash of the real parameters, not a string that fails to parse.
        expect(parametersOf(String(verify.mock.calls[0]![0]))).toBe(real);
      }

      // And a real hash is still a real comparison, with its real answer.
      const hash = await hashPassword("s3cret-passphrase");
      verify.mockClear();
      expect(await verifyPasswordAtOneCost(hash, "s3cret-passphrase")).toBe(true);
      expect(await verifyPasswordAtOneCost(hash, "not-it")).toBe(false);
      expect(verify).toHaveBeenCalledTimes(2);
    } finally {
      verify.mockRestore();
    }
  });
});
