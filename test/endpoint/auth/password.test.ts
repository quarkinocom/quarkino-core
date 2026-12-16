import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /auth/password  (tier 2, public → issues a session).
 * Scenarios: docs/endpoints/scenarios/auth/POST_auth_password.md
 *
 * 🔴 Audit first. `test/endpoint/auth/sign-in-methods.test.ts` already covers
 * this endpoint thoroughly for M34 T34.4b — the method gate, identifier
 * normalisation, the byte-identical refusal, the second-factor composition, the
 * deactivated account. It registers as coverage for nothing only because its
 * `describe` titles are not `METHOD /path — text`, which is what
 * `conventions.test.ts` reads endpoints out of.
 *
 * So this file does NOT re-test any of that. It covers what is left: the
 * validation contract, the per-IP ceiling, the round-trip, and the two things
 * that only appear when several attempts come from ONE address — which is
 * exactly what the existing suite avoids, by design, because it gives every
 * call its own IP so as not to be testing the limiter.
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
const { hashPassword } = await import("../../../src/utils/password.js");
const { solvePow, unsolvingNonce } = await import("../../../src/lib/security/pow.js");
const { AUTH_SETTINGS_GROUP, AUTH_METHODS_KEY, AUTH_IDENTIFIERS_KEY } =
  await import("../../../src/services/settings/auth-settings.js");
const { DEFAULT_MAX_FAILURES, DEFAULT_POW_AFTER_FAILURES } =
  await import("../../../src/services/settings/security-settings.js");
const { TOKEN_TRANSPORT, expectCookieSession, expectTokenSession } =
  await import("../../helpers/token-transport.js");

describe("POST /auth/password — sign in with a password", () => {
  let app: FastifyInstance;
  const PASSWORD = "a-perfectly-good-passphrase";
  let ipCounter = 0;
  const ip = () => `10.29.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;
  const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  async function setAuth(key: string, value: string) {
    await prisma.setting.upsert({
      where: { key },
      update: { value },
      create: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "TEXT", value },
    });
  }

  async function customer(email: string, extra: { username?: string } = {}) {
    return prisma.user.create({
      data: {
        email,
        role: "CUSTOMER",
        emailVerifiedAt: new Date(),
        passwordHash: await hashPassword(PASSWORD),
        ...extra,
      },
    });
  }

  const signIn = (
    identifier: string,
    password = PASSWORD,
    address = ip(),
    extra: Record<string, unknown> = {},
  ) =>
    app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { identifier, password, ...extra },
      remoteAddress: address,
    });

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    // The method is OFF by default; turning it on is the precondition for
    // everything here. That default is itself asserted by sign-in-methods.test.
    await setAuth(AUTH_METHODS_KEY, "otp,google,password");
  });

  it("S1 200 round-trip — a correct password issues a session that authenticates, and logs the success", async () => {
    const user = await customer("pw1@b.com");

    const res = await signIn("pw1@b.com");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ isNewUser: false, user: { email: "pw1@b.com" } });

    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: `access_token=${cookie(res, "access_token")}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ email: "pw1@b.com" });

    // The log is the other half of the contract: an operator reading a
    // security-activity feed needs the method and the surface, not just a row.
    await expectPersisted(
      "loginAttempt",
      { userId: user.id, success: true },
      { method: "password", context: "customer", failureReason: null },
    );
    expect(await prisma.refreshToken.count({ where: { userId: user.id } })).toBe(1);
  });

  it("S2 200 — a DIFFERENT input: the same account by username rather than email", async () => {
    await setAuth(AUTH_IDENTIFIERS_KEY, "email,username");
    await customer("pw2@b.com", { username: "pw-two" });

    const res = await signIn("pw-two");
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ email: "pw2@b.com" });
    expect(cookie(res, "access_token")).toBeTruthy();
  });

  it("S3 400 — a body with no password names the field", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { identifier: "pw3@b.com" },
      remoteAddress: ip(),
    });
    expectValidationError(res, "password");
  });

  it("S4 400 — the body is closed: an unknown field is refused, not ignored", async () => {
    // `additionalProperties: false`, still true and still worth a scenario.
    //
    // 🔴 It used to be pinned with `powPrefix`/`powSolution`, because those were
    // the fields the body refused — which was the mechanism behind #841: the
    // endpoint raised a proof-of-work challenge and the schema refused the only
    // request that could answer it. Those three are part of the contract now
    // (W4.4), so the example moved to a field that is genuinely unknown. The
    // property being asserted did not change; the thing that demonstrates it
    // did, and using the old example would have quietly turned this scenario
    // into a test of the repair's absence.
    await customer("pw4@b.com");
    const res = await signIn("pw4@b.com", PASSWORD, ip(), { notAField: "x" });
    expectValidationError(res);
  });

  it("S5 401 — a wrong password, and the failure is logged with its reason", async () => {
    const user = await customer("pw5@b.com");
    const res = await signIn("pw5@b.com", "not-the-password");

    expectError(res, 401);
    expect(cookie(res, "access_token")).toBeFalsy();
    await expectPersisted(
      "loginAttempt",
      { userId: user.id, success: false },
      { failureReason: "bad_password", method: "password", context: "customer" },
    );
  });

  it("S6 429 — the per-IP ceiling bites, and the refusal is the standard envelope", async () => {
    await customer("pw6@b.com");
    const address = ip();
    // 10 per 10 minutes. Each of these is a *correct* password, so nothing but
    // the limiter can be what stops the eleventh.
    for (let i = 0; i < 10; i += 1) {
      const r = await signIn("pw6@b.com", PASSWORD, address);
      expect(r.statusCode, `request ${i + 1} should be under the ceiling`).toBe(200);
    }
    const over = await signIn("pw6@b.com", PASSWORD, address);
    expect(over.statusCode).toBe(429);
    expect(over.json().error.code, "429 uses the same envelope as everything else").toBeTruthy();
  });

  it("S7 🔴 401 — the soft lockout refuses a CORRECT password once the failures pile up", async () => {
    const user = await customer("pw7@b.com");
    const address = ip();
    // Seeded rather than driven through the endpoint, deliberately: the
    // anti-automation gate fires at 3 failures and returns before a 4th can be
    // recorded (see S8), so the lockout threshold of 5 is not reachable by
    // repeating the request. The lockout is a separate rule and this isolates
    // it.
    await prisma.loginAttempt.createMany({
      data: Array.from({ length: DEFAULT_MAX_FAILURES }, () => ({
        email: "pw7@b.com",
        userId: user.id,
        success: false,
        failureReason: "bad_password",
        method: "password",
        context: "customer",
        ipAddress: address,
      })),
    });

    const res = await signIn("pw7@b.com", PASSWORD, address);
    expect(res.statusCode, "the right password is refused while locked").toBe(401);
    expect(cookie(res, "access_token")).toBeFalsy();

    // The refusal is recorded under its own reason, which is what makes a
    // lockout legible in the log where the response is deliberately not.
    await expectPersisted(
      "loginAttempt",
      { userId: user.id, failureReason: "locked" },
      { success: false, context: "customer" },
    );
  });

  it("S8 🔴 after three failures from one address the endpoint asks for a proof of work", async () => {
    const user = await customer("pw8@b.com");
    const address = ip();

    for (let i = 0; i < DEFAULT_POW_AFTER_FAILURES; i += 1) {
      const r = await signIn("pw8@b.com", "wrong", address);
      expect(r.statusCode, `failure ${i + 1} is an ordinary refusal`).toBe(401);
    }

    // The fourth attempt is not a 401. It is a 200 carrying a challenge.
    const challenged = await signIn("pw8@b.com", PASSWORD, address);
    expect(challenged.statusCode).toBe(200);
    expect(challenged.json()).toMatchObject({ challengeRequired: true });
    expect(cookie(challenged, "access_token"), "a challenge is not a sign-in").toBeFalsy();

    // No further failure is recorded, because the gate returns before the
    // password is ever checked — which is why the lockout in S7 has to be
    // seeded rather than driven.
    expect(await prisma.loginAttempt.count({ where: { userId: user.id, success: false } })).toBe(
      DEFAULT_POW_AFTER_FAILURES,
    );
  });

  // #841: the endpoint raised the challenge (S8) and the request schema was
  // closed against the answer, so three wrong guesses disabled the correct
  // password for the window. Repaired in W4.4.
  it("S9 the proof of work can be answered, so a correct password still gets in (#841)", async () => {
    const user = await customer("pw9@b.com");
    const address = ip();
    for (let i = 0; i < DEFAULT_POW_AFTER_FAILURES; i += 1) {
      await signIn("pw9@b.com", "wrong", address);
    }

    const challenged = await signIn("pw9@b.com", PASSWORD, address);
    const challenge = challenged.json() as {
      powChallenge?: { prefix: string; difficulty: number };
    };
    expect(challenge.powChallenge?.prefix, "the endpoint offers a challenge").toBeTruthy();

    // 🔴 The wrong solution is tried FIRST, and the order is the control.
    //
    // Written the other way round it failed, and not because anything was
    // broken: solving the challenge signs the person in, which clears the recent
    // failures, which means the next request is not challenged at all — so the
    // "wrong solution" attempt sailed through on its own merits and returned
    // 200. The control was measuring a state the successful sign-in had already
    // changed. Same shape as the OTP control in W4.3: put both sides in the same
    // state, or the test measures the state.
    const bad = await signIn("pw9@b.com", PASSWORD, address, {
      powPrefix: challenge.powChallenge!.prefix,
      powSolution: unsolvingNonce(
        challenge.powChallenge!.prefix,
        challenge.powChallenge!.difficulty,
      ),
    });
    // 🔴 And what a refusal looks like here is a 200, not an error — S8 above
    // says so: a challenge IS a 200 carrying `challengeRequired`. Asserting
    // `not.toBe(200)` failed against the healthy code, which is the control
    // doing its job on the test rather than on the product.
    expect(bad.json(), "a wrong solution is answered with the challenge again").toMatchObject({
      challengeRequired: true,
    });
    expect(cookie(bad, "access_token"), "a wrong solution is not a sign-in").toBeFalsy();

    // 🔴 And the challenge is SOLVED, not merely echoed. The skipped version
    // asserted `not.toBe(400)` — that the schema accepted the answer — which
    // would have stayed green if the fields were declared and then dropped on
    // the floor by the controller, and the controller dropping them was half of
    // #841. What has to be true is that the person gets in.
    const solution = solvePow(challenge.powChallenge!.prefix, challenge.powChallenge!.difficulty);
    const solved = await signIn("pw9@b.com", PASSWORD, address, {
      powPrefix: challenge.powChallenge!.prefix,
      powSolution: solution,
    });
    expect(solved.statusCode, "a solved challenge and the right password is a sign-in").toBe(200);
    expect(cookie(solved, "access_token"), "and it sets a session").toBeTruthy();

    expect(user.id).toBeTruthy();
  });

  it("S10 200 — the body carries no credential material", async () => {
    await customer("pw10@b.com");
    expectNoPii((await signIn("pw10@b.com")).json());
  });

  it("S-T 200 — token transport: the session is in the body and no cookie is set; without the header, the reverse (M80 T80.11)", async () => {
    const user = await customer("pw-token@b.com");

    const asToken = await app.inject({
      method: "POST",
      url: "/auth/password",
      headers: { ...TOKEN_TRANSPORT, "x-device-id": "device-pw-0001" },
      payload: { identifier: "pw-token@b.com", password: PASSWORD },
      remoteAddress: ip(),
    });
    await expectTokenSession(app, asToken, "pw-token@b.com");
    await expectPersisted(
      "refreshToken",
      { userId: user.id },
      { transport: "token", deviceId: "device-pw-0001" },
    );

    expectCookieSession(await signIn("pw-token@b.com"));
  });
});
