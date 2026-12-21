import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /auth/2fa  (tier 2, public → redeems a challenge for a session).
 * Scenarios: docs/endpoints/scenarios/auth/POST_auth_2fa.md
 * Depends on: a first factor that returned a challenge (POST /auth/otp/verify,
 * POST /auth/password, POST /admin/auth/login).
 *
 * The flow-level assertions — the admin and customer round trips, the recovery
 * code's single use, the TOTP step replay — live in
 * `test/integration/two-step-login.test.ts` and are referenced rather than
 * copied. What is here is the endpoint's own contract: its validation, its
 * refusals, what its body may carry, and the two properties of the CHALLENGE
 * TOKEN itself that nothing else asserts.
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

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { generateTotp, generateTotpSecret } = await import("../../../src/lib/security/totp.js");
const { generateRecoveryCodes } = await import("../../../src/lib/security/recovery-codes.js");
const { mintTwoFactorChallenge } =
  await import("../../../src/services/security/two-factor-login.service.js");
const { TOKEN_TRANSPORT, expectCookieSession, expectTokenSession } =
  await import("../../helpers/token-transport.js");

describe("POST /auth/2fa — redeem a second-factor challenge for a session", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.25.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;
  const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  /** A customer with a real TOTP secret, and the secret to generate codes with. */
  async function enrolled(email: string) {
    const secret = generateTotpSecret();
    const user = await prisma.user.create({
      data: {
        email,
        role: "CUSTOMER",
        emailVerifiedAt: new Date(),
        twoFactorSecret: encryptSecret(secret),
        twoFactorEnabledAt: new Date(),
      },
    });
    return { user, secret };
  }

  // 🔴 The REAL minter, not a hand-rolled `app.jwt.sign` (#838).
  //
  // It used to build the token itself, and that was fine while a challenge was
  // nothing but `{ userId, purpose, ctx }`. The moment the product started
  // putting a `jti` on it, a hand-rolled token stopped being the thing under
  // test: S14 would have exercised the legacy no-`jti` path and reported that
  // challenges are reusable, correctly, about a token the product never mints.
  // Same lesson as #1054 — build the actor out of the real capability.
  const challengeFor = (userId: string, ctx: "admin" | "customer" = "customer") =>
    mintTwoFactorChallenge(app, userId, ctx);

  const redeem = (payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/auth/2fa", payload, remoteAddress: ip() });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("S1 200 round-trip — a TOTP code turns the challenge into a session that authenticates", async () => {
    const { user, secret } = await enrolled("totp@b.com");

    const res = await redeem({
      challengeToken: challengeFor(user.id),
      code: generateTotp(secret),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ authenticated: true });

    // The body says `authenticated: true` and nothing else, so the round-trip
    // is the only thing that can show a session was really issued.
    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${cookie(res, "access_token")}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ email: "totp@b.com" });
    expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(1);

    // And the attempt log records the method, which is what an operator reads.
    await expectPersisted(
      "loginAttempt",
      { userId: user.id, success: true },
      { method: "totp", context: "customer", failureReason: null },
    );
  });

  it("🔴 F-024 — an administrator's sign-in finished here sends the notice a password one sends", async () => {
    const sent = () =>
      mockNotify.notify.mock.calls.filter(([key]) => key === "admin.login.succeeded");
    const customer = await enrolled("customer@b.com");
    await redeem({
      challengeToken: challengeFor(customer.user.id),
      code: generateTotp(customer.secret),
    });
    expect(sent(), "a customer's sign-in is not the operators' news").toHaveLength(0);

    const { user, secret } = await enrolled("boss@b.com");
    await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
    const wrong = await redeem({
      challengeToken: challengeFor(user.id, "admin"),
      code: "000000",
    });
    expect(wrong.statusCode).toBe(401);
    expect(sent(), "nor is a refused one").toHaveLength(0);

    const res = await redeem({
      challengeToken: challengeFor(user.id, "admin"),
      code: generateTotp(secret),
    });
    expect(res.statusCode).toBe(200);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]![1]).toMatchObject({ email: "boss@b.com", ip: expect.any(String) });
  });

  it("S2 200 — a DIFFERENT input: a recovery code redeems the same challenge shape", async () => {
    const { user } = await enrolled("recovery@b.com");
    const { plain, hashes } = generateRecoveryCodes();
    await prisma.recoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId: user.id, codeHash })),
    });

    const res = await redeem({ challengeToken: challengeFor(user.id), code: plain[0]! });
    expect(res.statusCode).toBe(200);
    expect(cookie(res, "access_token")).toBeTruthy();
    await expectPersisted(
      "loginAttempt",
      { userId: user.id, success: true },
      { method: "recovery" },
    );
  });

  it("S3 200 round-trip — rememberDevice mints a trusted-device cookie and its row", async () => {
    const { user, secret } = await enrolled("remember@b.com");

    const res = await redeem({
      challengeToken: challengeFor(user.id),
      code: generateTotp(secret),
      rememberDevice: true,
    });
    expect(res.statusCode).toBe(200);
    expect(
      cookie(res, "trusted_device"),
      "the browser is given something to remember",
    ).toBeTruthy();
    // The cookie is only half of it — the server has to be able to recognise it
    // later, which means a row.
    expect(await prisma.trustedDevice.count({ where: { userId: user.id } })).toBe(1);
  });

  it("S4 400 — a body with no challengeToken names the field", async () => {
    const res = await redeem({ code: "123456" });
    expectValidationError(res, "challengeToken");
  });

  it("S5 401 — a garbage challenge token is refused", async () => {
    const res = await redeem({ challengeToken: "not.a.jwt", code: "123456" });
    expectError(res, 401);
    expect(cookie(res, "access_token")).toBeFalsy();
  });

  it("S6 401 — an ordinary access token cannot stand in for a challenge", async () => {
    // The mirror of "a challenge cannot act as an access token": the purpose
    // check has to hold in BOTH directions, or a live session could mint a
    // second one without presenting the factor at all.
    const { user } = await enrolled("session@b.com");
    const accessToken = app.jwt.sign({ userId: user.id });

    const res = await redeem({ challengeToken: accessToken, code: "123456" });
    expectError(res, 401);
  });

  it("S7 401 — a challenge token cannot act as a session cookie on GET /auth/me", async () => {
    const { user } = await enrolled("guard@b.com");
    const res = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${challengeFor(user.id)}` },
    });
    expectError(res, 401, "UNAUTHORIZED");
  });

  it("S8 401 — an expired challenge is refused even with the right code", async () => {
    const { user, secret } = await enrolled("stale@b.com");
    const expired = app.jwt.sign(
      { userId: user.id, purpose: "2fa", ctx: "customer" },
      { expiresIn: "-1s" },
    );
    const res = await redeem({ challengeToken: expired, code: generateTotp(secret) });
    expectError(res, 401);
    expect(await prisma.refreshToken.count()).toBe(0);
  });

  it("S9 🔴 401 — one account's challenge cannot sign another account in", async () => {
    const victim = await enrolled("victim@b.com");
    const attacker = await enrolled("attacker@b.com");

    // The attacker holds their OWN valid challenge and their own working TOTP
    // code. Neither is worth anything against the victim's account, because the
    // subject is inside the signed token rather than in the request.
    const res = await redeem({
      challengeToken: challengeFor(attacker.user.id),
      code: generateTotp(victim.secret),
    });
    expect(res.statusCode).toBe(401);
    expect(await prisma.refreshToken.count({ where: { userId: victim.user.id } })).toBe(0);
    expect(await prisma.refreshToken.count({ where: { userId: attacker.user.id } })).toBe(0);
  });

  it("S10 401 — a wrong code is refused and recorded as a failure", async () => {
    const { user } = await enrolled("wrong@b.com");
    const res = await redeem({ challengeToken: challengeFor(user.id), code: "000000" });
    expectError(res, 401);
    await expectPersisted(
      "loginAttempt",
      { userId: user.id, success: false },
      { failureReason: "twofa_failed" },
    );
  });

  it("S11 401 — a disabled account cannot redeem a challenge it was issued", async () => {
    const { user, secret } = await enrolled("disabled@b.com");
    await prisma.user.update({ where: { id: user.id }, data: { status: "DISABLED" } });

    const res = await redeem({ challengeToken: challengeFor(user.id), code: generateTotp(secret) });
    expectError(res, 401);
    expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(0);
  });

  it("S12 401 — the refusals do not say which of them it was", async () => {
    const { user } = await enrolled("generic@b.com");
    const wrongCode = await redeem({ challengeToken: challengeFor(user.id), code: "000000" });
    const badChallenge = await redeem({ challengeToken: "not.a.jwt", code: "000000" });

    // A single generic 401 covers every failure: bad challenge, wrong code,
    // locked, ineligible account. The attempt LOG is where the precision lives.
    expect(wrongCode.statusCode).toBe(badChallenge.statusCode);
    expect(wrongCode.body).toBe(badChallenge.body);
  });

  it("S13 200 — the body carries no credential material and no session token", async () => {
    const { user, secret } = await enrolled("pii@b.com");
    const res = await redeem({ challengeToken: challengeFor(user.id), code: generateTotp(secret) });
    // Tokens travel in HttpOnly cookies, never in the body — the response is
    // `{ authenticated: true }` and must stay that way.
    expectNoPii(res.json());
    expect(res.json()).toEqual({ authenticated: true });
  });

  // 🔴 SKIPPED — #838: the challenge is a bare JWT with no jti and nothing marks
  // it spent, so it is redeemable for its whole 5-minute TTL.
  it("S14 a challenge is single-use — it cannot be redeemed a second time (#838)", async () => {
    const { user, secret } = await enrolled("reuse@b.com");
    const { plain, hashes } = generateRecoveryCodes();
    await prisma.recoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId: user.id, codeHash })),
    });
    const challenge = challengeFor(user.id);

    // Spend it once with a recovery code.
    const first = await redeem({ challengeToken: challenge, code: plain[0]! });
    expect(first.statusCode).toBe(200);

    // The SAME challenge again, with a different second factor so that nothing
    // but the challenge's own reusability is under test.
    const second = await redeem({ challengeToken: challenge, code: generateTotp(secret) });
    expect(second.statusCode, "a spent challenge must not mint a second session").toBe(401);

    // The concrete harm, asserted rather than argued: one login attempt that
    // leaves two live refresh-token chains behind, only one of which the client
    // is holding. The other is invisible until it expires.
    expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(
      1,
    );
  });

  it("S15 a WRONG code does not burn the challenge (#838)", async () => {
    // 🔴 The other half of the ordering, and the half a repair gets wrong. The
    // spend has to happen AFTER the factor verifies: burn it first and every
    // mistyped digit costs the legitimate person their challenge and sends them
    // back to the start of the login. A single-use rule that turns a typo into
    // "begin again" is worse than the reuse it closes, and it is the shape that
    // gets a security control switched off.
    const { user, secret } = await enrolled("typo@b.com");
    const challenge = challengeFor(user.id);

    const mistyped = await redeem({ challengeToken: challenge, code: "000000" });
    expect(mistyped.statusCode, "a wrong code is refused").toBe(401);

    const corrected = await redeem({ challengeToken: challenge, code: generateTotp(secret) });
    expect(corrected.statusCode, "and the SAME challenge still works").toBe(200);
    expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(
      1,
    );
  });

  it("S-T 200 — token transport: the session is in the body and no cookie is set, not even a remembered device (M80 T80.11)", async () => {
    const { user, secret } = await enrolled("totp-token@b.com");

    const asToken = await app.inject({
      method: "POST",
      url: "/auth/2fa",
      headers: TOKEN_TRANSPORT,
      // `rememberDevice` is a cookie. A client with no cookie jar is not given
      // one, and no trusted-device row is written for a cookie that was never set.
      payload: {
        challengeToken: challengeFor(user.id),
        code: generateTotp(secret),
        rememberDevice: true,
      },
      remoteAddress: ip(),
    });
    await expectTokenSession(app, asToken, "totp-token@b.com");
    expect(asToken.json().authenticated).toBe(true);
    expect(await prisma.trustedDevice.count()).toBe(0);

    const other = await enrolled("totp-cookie@b.com");
    expectCookieSession(
      await redeem({
        challengeToken: challengeFor(other.user.id),
        code: generateTotp(other.secret),
      }),
    );
  });
});
