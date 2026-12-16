import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { decryptSecret, encryptSecret } from "./secret-box.js";

// A valid 32-byte key, base64-encoded, used for the happy-path cases.
const KEY = randomBytes(32).toString("base64");

describe("secret-box (AES-256-GCM)", () => {
  const original = process.env.ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = KEY;
  });

  afterEach(() => {
    process.env.ENCRYPTION_KEY = original;
  });

  it("round-trips a plaintext back to the exact value", () => {
    const secret = "hunter2 · smtp-p@ss · 🚀";
    expect(decryptSecret(encryptSecret(secret))).toBe(secret);
  });

  it("produces a different blob each time (random IV) for the same input", () => {
    const a = encryptSecret("same-input");
    const b = encryptSecret("same-input");
    expect(a).not.toBe(b);
    // ...yet both decrypt back to the same plaintext.
    expect(decryptSecret(a)).toBe(decryptSecret(b));
  });

  it("emits the versioned v1:iv:tag:ciphertext shape", () => {
    const parts = encryptSecret("x").split(":");
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe("v1");
    expect(parts.slice(1).every((p) => p.length > 0)).toBe(true);
  });

  it("rejects a tampered ciphertext (GCM auth) instead of returning wrong data", () => {
    const blob = encryptSecret("do-not-tamper");
    const parts = blob.split(":");
    // `v1:iv:tag:ciphertext` — asserted rather than assumed, because the rest of
    // this test indexes into it and a format change should fail here by name.
    expect(parts).toHaveLength(4);
    // Flip a byte in the ciphertext segment.
    const ct = Buffer.from(parts[3]!, "base64url");
    // A zero-length segment would make the flip below a no-op and the test
    // vacuous — the assertion is what stops that passing silently.
    expect(ct.length).toBeGreaterThan(0);
    ct[0]! ^= 0xff;
    parts[3] = ct.toString("base64url");
    expect(() => decryptSecret(parts.join(":"))).toThrow();
  });

  it("rejects a tampered auth tag", () => {
    const parts = encryptSecret("tag-check").split(":");
    expect(parts).toHaveLength(4);
    const tag = Buffer.from(parts[2]!, "base64url");
    // A zero-length segment would make the flip below a no-op and the test
    // vacuous — the assertion is what stops that passing silently.
    expect(tag.length).toBeGreaterThan(0);
    tag[0]! ^= 0xff;
    parts[2] = tag.toString("base64url");
    expect(() => decryptSecret(parts.join(":"))).toThrow();
  });

  it("throws on a malformed or unsupported blob", () => {
    expect(() => decryptSecret("not-a-blob")).toThrow();
    expect(() => decryptSecret("v2:a:b:c")).toThrow();
  });

  it("fails to decrypt under a different key", () => {
    const blob = encryptSecret("cross-key");
    process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64");
    expect(() => decryptSecret(blob)).toThrow();
  });

  it("fails fast when ENCRYPTION_KEY is missing", () => {
    delete process.env.ENCRYPTION_KEY;
    expect(() => encryptSecret("x")).toThrow(/ENCRYPTION_KEY is not set/);
  });

  it("rejects a key that does not decode to 32 bytes", () => {
    process.env.ENCRYPTION_KEY = randomBytes(16).toString("base64");
    expect(() => encryptSecret("x")).toThrow(/32 bytes/);
  });
});
