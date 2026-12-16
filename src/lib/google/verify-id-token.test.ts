import { afterEach, describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
}));
vi.mock("./client.js", () => ({ getGoogleOAuthClient: () => mockClient }));

const { verifyGoogleIdToken } = await import("./verify-id-token.js");

function ticketWith(payload: Record<string, unknown> | undefined) {
  return { getPayload: () => payload };
}

describe("verifyGoogleIdToken", () => {
  afterEach(() => vi.clearAllMocks());

  it("verifies against our own client id and maps the payload", async () => {
    mockClient.verifyIdToken.mockResolvedValue(
      ticketWith({
        sub: "google-sub-1",
        email: "vip@example.com",
        email_verified: true,
        given_name: "Sofia",
        family_name: "Rossi",
        picture: "https://pic",
      }),
    );

    const result = await verifyGoogleIdToken("id-token");

    expect(mockClient.verifyIdToken).toHaveBeenCalledWith({
      idToken: "id-token",
      audience: "test-client-id.apps.googleusercontent.com", // from the test env
    });
    expect(result).toEqual({
      sub: "google-sub-1",
      email: "vip@example.com",
      givenName: "Sofia",
      familyName: "Rossi",
      picture: "https://pic",
    });
  });

  it("throws 401 when the signature/audience/expiry check fails", async () => {
    mockClient.verifyIdToken.mockRejectedValue(new Error("bad signature"));
    await expect(verifyGoogleIdToken("x")).rejects.toMatchObject({
      statusCode: 401,
      message: /invalid or expired/i,
    });
  });

  it("throws 401 when required claims (sub/email) are missing", async () => {
    mockClient.verifyIdToken.mockResolvedValue(ticketWith({ email: "no-sub@example.com" }));
    await expect(verifyGoogleIdToken("x")).rejects.toMatchObject({ statusCode: 401 });

    mockClient.verifyIdToken.mockResolvedValue(ticketWith({ sub: "s" }));
    await expect(verifyGoogleIdToken("x")).rejects.toMatchObject({ statusCode: 401 });

    mockClient.verifyIdToken.mockResolvedValue(ticketWith(undefined));
    await expect(verifyGoogleIdToken("x")).rejects.toMatchObject({ statusCode: 401 });
  });

  it("rejects an unverified Google email", async () => {
    mockClient.verifyIdToken.mockResolvedValue(
      ticketWith({ sub: "s", email: "unverified@example.com", email_verified: false }),
    );
    await expect(verifyGoogleIdToken("x")).rejects.toMatchObject({
      statusCode: 401,
      message: /not verified/i,
    });
  });
});
