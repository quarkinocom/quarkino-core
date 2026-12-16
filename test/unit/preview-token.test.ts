import { describe, expect, it } from "vitest";
import { signPreviewToken, verifyPreviewToken } from "../../src/lib/preview/preview-token.js";

// T16.4 — the pure preview-token HMAC (sign/verify, expiry, tamper, binding).

const SECRET = "preview-secret-abc";

describe("preview token (T16.4)", () => {
  it("round-trips valid claims bound to entry + slug", () => {
    const token = signPreviewToken({ entryId: "e1", slug: "hello", ttlMs: 60_000 }, SECRET);
    const claims = verifyPreviewToken(token, SECRET);
    expect(claims).toMatchObject({ entryId: "e1", slug: "hello" });
    expect(claims!.exp).toBeGreaterThan(Date.now());
  });

  it("rejects a token signed with a different secret", () => {
    const token = signPreviewToken({ entryId: "e1", slug: "s", ttlMs: 60_000 }, SECRET);
    expect(verifyPreviewToken(token, "other-secret")).toBeNull();
  });

  it("rejects a tampered body", () => {
    const token = signPreviewToken({ entryId: "e1", slug: "s", ttlMs: 60_000 }, SECRET);
    const [, sig] = token.split(".");
    const forged = `${Buffer.from(JSON.stringify({ e: "evil", s: "s", exp: Date.now() + 60_000 })).toString("base64url")}.${sig}`;
    expect(verifyPreviewToken(forged, SECRET)).toBeNull();
  });

  it("rejects an expired token", () => {
    const token = signPreviewToken({ entryId: "e1", slug: "s", ttlMs: 1_000 }, SECRET);
    expect(verifyPreviewToken(token, SECRET, Date.now() + 5_000)).toBeNull();
  });

  it("rejects a malformed token", () => {
    expect(verifyPreviewToken("not-a-token", SECRET)).toBeNull();
    expect(verifyPreviewToken("", SECRET)).toBeNull();
  });
});
