import { describe, expect, it } from "vitest";
import * as OTPAuth from "otpauth";
import {
  generateTotp,
  generateTotpSecret,
  otpauthUri,
  verifyTotp,
} from "../../src/lib/security/totp.js";

// T20.4 — the TOTP core: RFC 6238 conformance (via otpauth), skew window,
// replay guard, provisioning URI, and secret generation.

describe("TOTP core (T20.4)", () => {
  // The RFC 6238 Appendix-B reference vectors. We assert them through `otpauth`
  // directly (SHA1, 8-digit, ASCII secret "12345678901234567890") so the pinned
  // dependency's behavior is guarded against a silent change on upgrade.
  it("matches the RFC 6238 Appendix-B vectors (via otpauth)", () => {
    const rfc = new OTPAuth.TOTP({
      algorithm: "SHA1",
      digits: 8,
      period: 30,
      secret: OTPAuth.Secret.fromUTF8("12345678901234567890"),
    });
    const cases: Array<[number, string]> = [
      [59, "94287082"],
      [1111111109, "07081804"],
      [1111111111, "14050471"],
      [1234567890, "89005924"],
      [2000000000, "69279037"],
      [20000000000, "65353130"],
    ];
    for (const [seconds, expected] of cases) {
      expect(rfc.generate({ timestamp: seconds * 1000 })).toBe(expected);
    }
  });

  it("accepts the current code and ±1 step of skew, rejects two steps away", () => {
    const secret = generateTotpSecret();
    const t = 1_000_000 * 1000; // fixed clock
    const code = generateTotp(secret, t);

    expect(verifyTotp(secret, code, { timestamp: t }).ok).toBe(true);
    // One period earlier / later still inside the ±1 window.
    expect(verifyTotp(secret, code, { timestamp: t + 30 * 1000 }).ok).toBe(true);
    expect(verifyTotp(secret, code, { timestamp: t - 30 * 1000 }).ok).toBe(true);
    // Two periods away is outside the window.
    expect(verifyTotp(secret, code, { timestamp: t + 60 * 1000 }).ok).toBe(false);
  });

  it("returns the matched absolute step so the caller can persist it", () => {
    const secret = generateTotpSecret();
    const t = 1_000_000 * 1000;
    const code = generateTotp(secret, t);
    const result = verifyTotp(secret, code, { timestamp: t });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.step).toBe(Math.floor(t / 1000 / 30));
  });

  it("rejects an already-used step (replay guard)", () => {
    const secret = generateTotpSecret();
    const t = 1_000_000 * 1000;
    const code = generateTotp(secret, t);
    const first = verifyTotp(secret, code, { timestamp: t });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // Same (or any earlier) step must now be refused.
    expect(verifyTotp(secret, code, { timestamp: t, lastStep: first.step }).ok).toBe(false);
    // A later, fresh step is accepted and reports a higher step.
    const later = t + 30 * 1000;
    const nextCode = generateTotp(secret, later);
    const second = verifyTotp(secret, nextCode, { timestamp: later, lastStep: first.step });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.step).toBeGreaterThan(first.step);
  });

  it("rejects a wrong code", () => {
    const secret = generateTotpSecret();
    const t = 1_000_000 * 1000;
    expect(verifyTotp(secret, "000000", { timestamp: t }).ok).toBe(false);
  });

  it("builds an otpauth:// URI with the fixed parameters", () => {
    const secret = generateTotpSecret();
    const uri = otpauthUri({ secret, accountName: "admin@example.com", issuer: "Acme Corp" });
    expect(uri.startsWith("otpauth://totp/")).toBe(true);
    expect(uri).toContain(`secret=${secret}`);
    expect(uri).toContain("issuer=Acme%20Corp");
    expect(uri).toContain("algorithm=SHA1");
    expect(uri).toContain("digits=6");
    expect(uri).toContain("period=30");
  });

  it("generates a unique, decodable base32 secret each time", () => {
    const a = generateTotpSecret();
    const b = generateTotpSecret();
    expect(a).not.toBe(b);
    expect(/^[A-Z2-7]+$/.test(a)).toBe(true); // RFC 4648 base32 alphabet
    // 160 bits → 32 base32 chars.
    expect(a.length).toBe(32);
    expect(OTPAuth.Secret.fromBase32(a).bytes.length).toBe(20);
  });
});
