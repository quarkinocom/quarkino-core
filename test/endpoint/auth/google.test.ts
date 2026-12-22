import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /auth/google  (tier 2, public → issues a session).
 * Scenarios: docs/endpoints/scenarios/auth/POST_auth_google.md
 *
 * The Google credential is verified by `lib/google/verify-id-token.js`, which
 * talks to Google's key endpoint. It is mocked here — the same seam
 * `test/integration/auth.test.ts` uses — so what is under test is what this
 * endpoint does with an ALREADY-verified identity, which is where every one of
 * its interesting decisions lives.
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);
const mockGoogle = vi.hoisted(() => ({ verifyGoogleIdToken: vi.fn() }));
vi.mock("../../../src/lib/google/verify-id-token.js", () => mockGoogle);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { UnauthorizedError } = await import("../../../src/utils/app-error.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { generateTotpSecret } = await import("../../../src/lib/security/totp.js");
const { TOKEN_TRANSPORT, expectCookieSession, expectTokenSession } =
  await import("../../helpers/token-transport.js");

describe("POST /auth/google — sign in with a Google credential", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.24.${Math.floor(ipCounter / 250)}.${++ipCounter % 250}`;
  const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  const signIn = (idToken = "tok") =>
    app.inject({
      method: "POST",
      url: "/auth/google",
      payload: { idToken },
      remoteAddress: ip(),
    });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("S1 200 round-trip — a first-time credential creates the user, the identity link and a live session", async () => {
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({
      sub: "g-s1",
      email: "Gina@Example.com",
      givenName: "Gina",
      familyName: "Ng",
    });

    const res = await signIn();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ isNewUser: true, user: { firstName: "Gina" } });

    // The 200 is not the proof. The row is: the address is stored lower-cased,
    // Google's verified claim backs emailVerifiedAt, and the identity link
    // carries the `sub` a second sign-in is resolved by.
    const user = await expectPersisted<{ id: string; emailVerifiedAt: Date | null }>(
      "user",
      { email: "gina@example.com" },
      { firstName: "Gina", lastName: "Ng" },
    );
    expect(user.emailVerifiedAt, "a verified Google email backs emailVerifiedAt").not.toBeNull();
    await expectPersisted(
      "externalIdentity",
      { provider: "google", subject: "g-s1" },
      { userId: user.id },
    );
    // The link is an outside identity and nothing else: the old table is no longer written.
    expect(await prisma.googleIdentity.count()).toBe(0);

    // And the session actually authenticates, rather than merely being set.
    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${cookie(res, "access_token")}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ email: "gina@example.com" });
    expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(1);
  });

  it("S1b an ordinary Google sign-in is visible to the security feed (#834)", async () => {
    // 🔴 Asserted on a plain sign-in, not on the 2FA scenario, and the reason is
    // a sabotage that fired nothing. S7's account is challenged, so its Google
    // attempt row is the FAILURE one (`twofa_required`) — which satisfied
    // `toContain("google")` all by itself, and disabling the success-path write
    // left the assertion green. The row that only exists when a Google sign-in
    // actually completes is the one that has to be checked, so it is checked
    // where a sign-in actually completes.
    const email = "feed@example.com";
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-feed", email });

    const res = await signIn();
    expect(res.statusCode).toBe(200);

    const row = await prisma.user.findUniqueOrThrow({ where: { email } });
    const attempts = await prisma.loginAttempt.findMany({ where: { userId: row.id } });
    const succeeded = attempts.filter((a) => a.method === "google" && a.success);
    expect(
      succeeded.length,
      "a completed Google sign-in writes a successful attempt, or the door stays invisible to the " +
        "soft lockout and the customer's activity list says they last signed in weeks ago",
    ).toBe(1);
  });

  it("S2 200 — a DIFFERENT input: a returning credential reuses the identity, creates nothing", async () => {
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-s2", email: "rt@example.com" });
    const first = await signIn();
    expect(first.json().isNewUser).toBe(true);

    const second = await signIn();
    expect(second.statusCode).toBe(200);
    expect(second.json().isNewUser).toBe(false);
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.externalIdentity.count({ where: { provider: "google" } })).toBe(1);
    expect(await prisma.googleIdentity.count()).toBe(0);
  });

  it("S3 200 — an address already known from the code flow is LINKED, never duplicated", async () => {
    const existing = await prisma.user.create({
      data: { email: "shared@example.com", role: "CUSTOMER" },
    });
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-s3", email: "shared@example.com" });

    const res = await signIn();
    expect(res.statusCode).toBe(200);
    expect(res.json().isNewUser).toBe(false);
    expect(await prisma.user.count()).toBe(1);
    await expectPersisted(
      "externalIdentity",
      { provider: "google", subject: "g-s3" },
      { userId: existing.id },
    );
    expect(await prisma.googleIdentity.count()).toBe(0);
  });

  it("S4 400 — a body with no idToken names the field", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/google",
      payload: {},
      remoteAddress: ip(),
    });
    expectValidationError(res, "idToken");
  });

  it("S5 401 — a credential Google refuses is a 401 and starts no session", async () => {
    mockGoogle.verifyGoogleIdToken.mockRejectedValue(
      new UnauthorizedError({ messageKey: "auth.invalid_or_expired_google_credential" }),
    );
    const res = await signIn("rubbish");
    expectError(res, 401);
    expect(cookie(res, "access_token")).toBeFalsy();
    expect(await prisma.user.count()).toBe(0);
  });

  it("S6 200 — the body carries no credential material", async () => {
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-s6", email: "pii@example.com" });
    const res = await signIn();
    expectNoPii(res.json());
  });

  // 🔴 SKIPPED — #834: this endpoint issues a session to a 2FA-enrolled account
  // and never asks for the factor. Left as a failing-by-design scenario rather
  // than softened, so it turns green the day #834 is fixed and not before.
  it("S7 a 2FA-enrolled account is challenged, not signed straight in (#834)", async () => {
    // The account holder switched a second factor ON. Every other first factor
    // in this system composes it: POST /auth/password and POST /auth/otp/verify
    // both hand back a challenge instead of a session.
    await prisma.user.create({
      data: {
        email: "twofa@example.com",
        role: "CUSTOMER",
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
      },
    });
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-s7", email: "twofa@example.com" });

    const res = await signIn();
    const body = res.json() as { twoFactorRequired?: boolean; challengeToken?: string };

    expect(body.twoFactorRequired, "Google must ask for the second factor too").toBe(true);
    expect(body.challengeToken).toBeTruthy();
    expect(cookie(res, "access_token"), "step one is not a sign-in").toBeFalsy();

    // 🔴 The challenge has to be REDEEMABLE, not merely present. A door that
    // mints a token nothing accepts has replaced a bypass with a lockout, which
    // is the failure mode #856 is about on another path — so the claim is
    // driven through the endpoint that spends it rather than asserted from the
    // response body.
    const totp = await import("../../../src/lib/security/totp.js");
    const row = await prisma.user.findUniqueOrThrow({ where: { email: "twofa@example.com" } });
    const code = totp.generateTotp(
      (await import("../../../src/lib/crypto/secret-box.js")).decryptSecret(row.twoFactorSecret!),
    );
    const redeemed = await app.inject({
      method: "POST",
      url: "/auth/2fa",
      payload: { challengeToken: body.challengeToken, code },
    });
    expect(redeemed.statusCode, "the challenge Google minted must be spendable").toBe(200);
    expect(redeemed.cookies.find((c) => c.name === "access_token")?.value).toBeTruthy();
  });

  // #835: only the password path checked eligibility; this one and
  // POST /auth/otp/verify let a disabled or erased account through. Repaired in
  // W4.3.
  it("S8 a deactivated account cannot sign in (#835)", async () => {
    await prisma.user.create({
      data: { email: "banned@example.com", role: "CUSTOMER", status: "DISABLED" },
    });
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-s8", email: "banned@example.com" });

    const res = await signIn();
    expect(res.statusCode, "a disabled account must not be let in").not.toBe(200);
    expect(cookie(res, "access_token")).toBeFalsy();

    // 🔴 Indistinguishable from a token that does not verify at all. A distinct
    // refusal here would tell anyone able to mint a Google token for an address
    // whether that account is disabled (#835).
    mockGoogle.verifyGoogleIdToken.mockRejectedValue(
      new (await import("../../../src/utils/app-error.js")).UnauthorizedError({
        messageKey: "auth.invalid_or_expired_google_credential",
      }),
    );
    const badToken = await signIn();
    expect(res.statusCode).toBe(badToken.statusCode);
    expect(res.json()).toEqual(badToken.json());

    // 🔴 The positive control this assertion needs: two answers being identical
    // proves nothing unless something makes them differ. A healthy account
    // through the same door must NOT look like either of them.
    await prisma.user.create({ data: { email: "fine@example.com", role: "CUSTOMER" } });
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-s8-ok", email: "fine@example.com" });
    const ok = await signIn();
    expect(ok.statusCode).toBe(200);
  });

  async function setSetting(key: string, value: boolean) {
    await prisma.setting.upsert({
      where: { key },
      create: { key, group: "auth", label: key, type: "BOOLEAN", value },
      update: { value },
    });
  }

  it("🔴 S9 401 — F-019: a closed registration makes no account through Google either", async () => {
    await setSetting("auth_registration_open", false);
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-s9", email: "new@example.com" });

    const res = await signIn();
    expectError(res, 401);
    expect(await prisma.user.count({ where: { email: "new@example.com" } })).toBe(0);
  });

  it("S9b 200 — a closed registration still lets an EXISTING account in", async () => {
    await setSetting("auth_registration_open", false);
    await prisma.user.create({ data: { email: "known@example.com", emailVerifiedAt: new Date() } });
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-s9b", email: "known@example.com" });

    expect((await signIn()).statusCode).toBe(200);
  });

  it("🔴 S10 403 — F-021: switched off, the route refuses as the hidden button says", async () => {
    await setSetting("auth_google_enabled", false);
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-s10", email: "g10@example.com" });

    const res = await signIn();
    expectError(res, 403);
    expect(mockGoogle.verifyGoogleIdToken).not.toHaveBeenCalled();
    expect(await prisma.user.count({ where: { email: "g10@example.com" } })).toBe(0);
  });

  it("S-T 200 — token transport: the session is in the body and no cookie is set; without the header, the reverse (M80 T80.11)", async () => {
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({
      sub: "g-token",
      email: "g-token@example.com",
      givenName: "Tok",
      familyName: "En",
    });

    const asToken = await app.inject({
      method: "POST",
      url: "/auth/google",
      headers: TOKEN_TRANSPORT,
      payload: { idToken: "tok" },
      remoteAddress: ip(),
    });
    await expectTokenSession(app, asToken, "g-token@example.com");
    expect(await prisma.refreshToken.count({ where: { transport: "token" } })).toBe(1);

    expectCookieSession(await signIn());
  });
});
