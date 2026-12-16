import { describe, expect, it } from "vitest";
import { envSchema } from "./env.schema.js";

describe("env schema", () => {
  it("requires the auth secrets", () => {
    expect(envSchema.required).toEqual(
      expect.arrayContaining(["JWT_SECRET", "COOKIE_SECRET", "OTP_PEPPER"]),
    );
  });

  it("enforces a minimum length on the auth secrets (rejects weak/empty values)", () => {
    expect(envSchema.properties.JWT_SECRET.minLength).toBe(32);
    expect(envSchema.properties.COOKIE_SECRET.minLength).toBe(32);
    expect(envSchema.properties.OTP_PEPPER.minLength).toBe(32);
  });

  it("requires ENCRYPTION_KEY with a base64-32-byte minimum length", () => {
    expect(envSchema.required).toContain("ENCRYPTION_KEY");
    // 32 raw bytes → 43 chars base64url (44 with padding); reject anything shorter.
    expect(envSchema.properties.ENCRYPTION_KEY.minLength).toBe(43);
  });

  it("declares S3 storage vars with empty defaults (optional in dev/test, asserted in prod)", () => {
    expect(envSchema.properties.S3_ENDPOINT.default).toBe("");
    expect(envSchema.properties.S3_BUCKET.default).toBe("");
    expect(envSchema.properties.S3_PUBLIC_BASE_URL.default).toBe("");
    // path-style is the Contabo requirement, on by default
    expect(envSchema.properties.S3_FORCE_PATH_STYLE.default).toBe(true);
    // not in the hard-required list — dev/test boot without a bucket
    expect(envSchema.required).not.toContain("S3_BUCKET");
  });
});
