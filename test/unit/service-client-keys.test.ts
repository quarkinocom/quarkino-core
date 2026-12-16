import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  SERVICE_KEY_PATTERN,
  SERVICE_KEY_PREFIX_PATTERN,
  hashSecret,
  mintKey,
  parseKey,
  secretMatches,
} from "../../src/services/clients/keys.js";

/**
 * A service client's key (M81 T81.13): its shape, what is kept of it, and the
 * comparison. Every key here is drawn by the test that uses it.
 */
describe("a minted key", () => {
  it("is `qsk_`, ten characters of prefix, and 43 of base64url from 32 random bytes", () => {
    const { key, prefix } = mintKey();

    expect(key).toMatch(/^qsk_[a-z0-9]{10}_[A-Za-z0-9_-]{43}$/);
    expect(key).toMatch(SERVICE_KEY_PATTERN);
    expect(prefix).toMatch(SERVICE_KEY_PREFIX_PATTERN);
    expect(key.startsWith(`qsk_${prefix}_`)).toBe(true);
    expect(Buffer.from(key.slice(-43), "base64url")).toHaveLength(32);
  });

  it("keeps the SHA-256 of the secret part alone, and nothing the secret can be read from", () => {
    const minted = mintKey();
    const secret = minted.key.slice(-43);

    expect(minted.secretHash).toBe(createHash("sha256").update(secret).digest("hex"));
    expect(Object.keys(minted).sort()).toEqual(["key", "prefix", "secretHash"]);
    expect(minted.secretHash).not.toContain(secret);
    expect(minted.prefix).not.toContain(secret);
  });

  it("is not the one before it: neither the prefix nor the secret repeats", () => {
    const keys = Array.from({ length: 200 }, () => mintKey());
    expect(new Set(keys.map((minted) => minted.prefix)).size).toBe(200);
    expect(new Set(keys.map((minted) => minted.secretHash)).size).toBe(200);
  });
});

describe("a presented key", () => {
  it("is read into its two parts", () => {
    const minted = mintKey();
    expect(parseKey(minted.key)).toEqual({
      prefix: minted.prefix,
      secret: minted.key.slice(-43),
    });
  });

  it.each([
    ["empty", ""],
    ["another scheme", `sk_${"a".repeat(10)}_${"b".repeat(43)}`],
    ["a short prefix", `qsk_${"a".repeat(9)}_${"b".repeat(43)}`],
    ["an upper-case prefix", `qsk_${"A".repeat(10)}_${"b".repeat(43)}`],
    ["a short secret", `qsk_${"a".repeat(10)}_${"b".repeat(42)}`],
    ["a long secret", `qsk_${"a".repeat(10)}_${"b".repeat(44)}`],
    ["a secret outside base64url", `qsk_${"a".repeat(10)}_${"b".repeat(42)}+`],
    ["something before it", ` qsk_${"a".repeat(10)}_${"b".repeat(43)}`],
    ["something after it", `qsk_${"a".repeat(10)}_${"b".repeat(43)}\n`],
  ])("that is not shaped as one is not read: %s", (_name, presented) => {
    expect(parseKey(presented)).toBeNull();
  });
});

describe("the comparison", () => {
  it("accepts the secret a hash was made from, and no other", () => {
    const minted = mintKey();
    const secret = minted.key.slice(-43);

    expect(secretMatches(secret, minted.secretHash)).toBe(true);
    expect(secretMatches(mintKey().key.slice(-43), minted.secretHash)).toBe(false);
    expect(
      secretMatches(`${secret.slice(0, 42)}${secret.endsWith("A") ? "B" : "A"}`, minted.secretHash),
    ).toBe(false);
  });

  it("🔒 answers no where there is no stored hash, whatever is presented", () => {
    expect(secretMatches(mintKey().key.slice(-43), undefined)).toBe(false);
    expect(secretMatches("", undefined)).toBe(false);
  });

  it("matches nothing against a stored value that is not a digest", () => {
    const secret = mintKey().key.slice(-43);
    expect(secretMatches(secret, "")).toBe(false);
    expect(secretMatches(secret, "not-hex")).toBe(false);
    expect(secretMatches(secret, hashSecret(secret).slice(0, 62))).toBe(false);
  });
});
