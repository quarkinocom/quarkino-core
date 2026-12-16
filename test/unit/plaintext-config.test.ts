import { describe, expect, it } from "vitest";
import { assertNoCredentialShapedKeys } from "../../src/lib/crypto/plaintext-config.js";
import { ValidationError } from "../../src/utils/app-error.js";

/**
 * The matcher behind "a plaintext settings blob is not a place to keep a
 * secret" (#906, W8.2).
 *
 * `test/endpoint/_meta/plaintext-config-blobs.test.ts` proves the guard is
 * CALLED on every write that persists a caller's blob. This file owns what it
 * decides: which names read as a credential, how far down it looks, and what
 * the refusal says. The two are deliberately separate — a rule that both
 * derives the population and judges the values has no way to fail usefully.
 */

function refusalFor(settings: Record<string, unknown>, field?: string): ValidationError {
  try {
    assertNoCredentialShapedKeys(settings, field);
  } catch (error) {
    return error as ValidationError;
  }
  throw new Error("expected a refusal and got none");
}

describe("assertNoCredentialShapedKeys (#906)", () => {
  it("refuses a credential-shaped key and names its path", () => {
    const error = refusalFor({ apiKey: "shown-in-full" });
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.details).toMatchObject({
      fields: { "settings.apiKey": "validation.credential_in_plaintext_settings" },
    });
  });

  it("names EVERY offender at once, not the first", () => {
    // An operator copying a vendor's config across has all of them in front of
    // them. Reporting one per request is three round trips for one mistake —
    // and the third one is where somebody gives up and uses `region`.
    const error = refusalFor({ apiKey: "a", region: "eu", clientSecret: "b", accessToken: "c" });
    expect(
      Object.keys((error.details as { fields: Record<string, string> }).fields).sort(),
    ).toEqual(["settings.accessToken", "settings.apiKey", "settings.clientSecret"]);
  });

  it("descends into nested objects", () => {
    const error = refusalFor({ auth: { header: "Authorization", token: "t" } });
    expect((error.details as { fields: Record<string, string> }).fields).toHaveProperty(
      "settings.auth.token",
    );
  });

  it("descends into arrays, and indexes the path", () => {
    // The evasion a guard that stops at the first container invites.
    const error = refusalFor({ headers: [{ name: "X-Auth" }, { name: "X-Key", secret: "s" }] });
    expect((error.details as { fields: Record<string, string> }).fields).toHaveProperty(
      "settings.headers[1].secret",
    );
  });

  it("matches regardless of case or separator", () => {
    for (const name of ["API_KEY", "ApiKey", "access-token", "client_secret", "PASSWORD"]) {
      expect(() => assertNoCredentialShapedKeys({ [name]: "x" }), name).toThrow(ValidationError);
    }
  });

  it("accepts every settings key this repository actually reads", () => {
    // The census, as a test. These are the keys the shipping, payment and
    // automation providers read out of a settings blob as of 2026-09-19 — the
    // measurement that decided the strict matcher needs no exemption on day
    // one. `test/endpoint/_meta/plaintext-config-blobs.test.ts` keeps the list
    // honest by deriving it from the source rather than from this array.
    const READ_TODAY = [
      "endpoint",
      "model",
      "timeoutMs",
      "callback_url",
      "sandbox",
      "pricePerMillionMinor",
    ];
    for (const key of READ_TODAY) {
      expect(() => assertNoCredentialShapedKeys({ [key]: "x" }), key).not.toThrow();
    }
  });

  it("is not judged when the caller said nothing about the blob", () => {
    // The same reading every other PATCH guard here gives an absent property.
    expect(() => assertNoCredentialShapedKeys(undefined)).not.toThrow();
    expect(() => assertNoCredentialShapedKeys({})).not.toThrow();
  });

  it("reports the path under the property the caller actually sent", () => {
    const error = refusalFor({ apiKey: "a" }, "config");
    expect((error.details as { fields: Record<string, string> }).fields).toHaveProperty(
      "config.apiKey",
    );
  });

  it("carries a message key with the offending fields interpolated", () => {
    const error = refusalFor({ apiKey: "a", token: "b" });
    expect(error.messageKey).toBe("validation.credential_in_plaintext_settings");
    expect(error.messageParams).toMatchObject({ fields: "settings.apiKey, settings.token" });
  });
});
