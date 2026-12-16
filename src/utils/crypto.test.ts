import { describe, expect, it } from "vitest";
import { hashOtpCode, verifyOtpCodeHash } from "./crypto.js";

describe("otp code hashing", () => {
  const pepper = "unit-test-pepper";

  it("is deterministic for the same code + pepper", () => {
    expect(hashOtpCode("123456", pepper)).toBe(hashOtpCode("123456", pepper));
  });

  it("changes when the pepper changes", () => {
    expect(hashOtpCode("123456", pepper)).not.toBe(hashOtpCode("123456", "other-pepper"));
  });

  it("verifies a matching code and rejects a wrong one", () => {
    const hash = hashOtpCode("123456", pepper);
    expect(verifyOtpCodeHash("123456", pepper, hash)).toBe(true);
    expect(verifyOtpCodeHash("000000", pepper, hash)).toBe(false);
  });
});
