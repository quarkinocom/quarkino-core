import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `email_verified` is the only check between a Google token and an existing
 * account (#853).
 *
 * ## Why this file exists
 *
 * `POST /auth/google` links an unknown Google `sub` to an existing account **by
 * email address**. So the question "was this token ever entitled to claim the
 * address it carries" is the whole of the account-takeover boundary on that
 * path, and `verifyGoogleIdToken` is where it is answered.
 *
 * Before this file, `grep -rn "email_verified" test/` returned nothing. Every
 * endpoint test in the auth bundle mocks the library out — correctly, because a
 * test that reached Google would not be a test — so the one guard on a takeover
 * path had no coverage at any layer. That makes its removal a one-line
 * regression rather than a caught one, which is the finding rather than any
 * defect in the check itself.
 *
 * ## What is asserted, and what that settles
 *
 * The check refuses the **token**, not merely the linking. Those are different
 * guarantees and #853 asks which one is in force: a token accepted but barred
 * from linking would still have created a session for a fresh account holding an
 * address nobody proved. Refusing outright means nothing downstream — not
 * `resolveUserForGoogleLogin`, not `recordGoogleLogin` — ever sees an unverified
 * address at all. That is the stronger of the two and it is what the code does.
 */
const mockClient = vi.hoisted(() => ({ verifyIdToken: vi.fn() }));
vi.mock("../../src/lib/google/client.js", () => ({
  getGoogleOAuthClient: () => mockClient,
}));

const { verifyGoogleIdToken } = await import("../../src/lib/google/verify-id-token.js");

/** A payload Google would have signed, minus whatever the case is about. */
function ticket(payload: Record<string, unknown>) {
  return { getPayload: () => payload };
}

const COMPLETE = {
  sub: "google-sub-1",
  email: "someone@example.com",
  email_verified: true,
  given_name: "Sofia",
  family_name: "Rossi",
};

describe("verifyGoogleIdToken asserts email_verified (#853)", () => {
  beforeEach(() => mockClient.verifyIdToken.mockReset());

  it("refuses a token whose address Google has not verified", async () => {
    mockClient.verifyIdToken.mockResolvedValue(ticket({ ...COMPLETE, email_verified: false }));
    await expect(verifyGoogleIdToken("tok")).rejects.toMatchObject({
      messageKey: "auth.this_google_account_s_email_address",
    });
  });

  it("refuses a token where the claim is absent rather than false", async () => {
    // 🔴 The absent case is the one a `!payload.email_verified` check gets right
    // and a `payload.email_verified === false` check does not. Google omits the
    // claim for some account types, and "not stated" must not read as "verified"
    // on the only guard standing between a minted token and somebody's account.
    const { email_verified: _omitted, ...withoutTheClaim } = COMPLETE;
    mockClient.verifyIdToken.mockResolvedValue(ticket(withoutTheClaim));
    await expect(verifyGoogleIdToken("tok")).rejects.toMatchObject({
      messageKey: "auth.this_google_account_s_email_address",
    });
  });

  it("accepts the same token once the claim is set", async () => {
    // The positive control. Two refusals prove nothing if the function refuses
    // everything — and a verifier that refused every token would pass both
    // assertions above while making Google sign-in impossible.
    mockClient.verifyIdToken.mockResolvedValue(ticket(COMPLETE));
    await expect(verifyGoogleIdToken("tok")).resolves.toMatchObject({
      sub: "google-sub-1",
      email: "someone@example.com",
      givenName: "Sofia",
      familyName: "Rossi",
    });
  });

  it("the refusal is distinct from a malformed token, so the LOG can tell them apart", async () => {
    // Not an oracle question — this never reaches a caller as a distinguishable
    // answer, because `loginWithGoogle` maps every failure on this path to one
    // message. It matters for the operator reading the log: "Google says this
    // address is unverified" and "this token is not a token" are different
    // incidents and only one of them is worth investigating.
    mockClient.verifyIdToken.mockResolvedValue(ticket({ sub: "s", email_verified: true }));
    await expect(verifyGoogleIdToken("tok")).rejects.toMatchObject({
      messageKey: "auth.google_credential_is_missing_required_profile",
    });
  });
});
