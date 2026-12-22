import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * What an instance DOES about a suspicious sign-in (M64 T64.5, #173, D64.5).
 *
 * 🔒 Three ACs decide whether this feature can be switched on at all, and none
 * of them is visible in a happy-path test. They are written first:
 *
 *  - **AC 5** — an account with no second factor must still be able to get in.
 *    Without it the feature locks a legitimate person out of their own account
 *    on a new phone, the instance turns it off, and the account is then less
 *    safe than before the feature existed.
 *  - **AC 6** — an account whose ordinary sign-in IS an email code has no
 *    second door, so a strong signal degrades to a notice. Pretending otherwise
 *    would be a challenge somebody passes by doing what they just did.
 *  - **AC 8** — a failed challenge must NOT lock the account. A challenge is
 *    not a rate limiter, and conflating them hands an attacker a
 *    denial-of-service against any account whose email they know.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { hashPassword } = await import("../../src/utils/password.js");
const { signInWithPassword } = await import("../../src/services/auth/password-login.js");
const { completeTwoFactorLogin } =
  await import("../../src/services/security/two-factor-login.service.js");
const { assessSignIn } = await import("../../src/services/security/sign-in-risk.js");
const { DEFAULT_SIGN_IN_RISK, SIGN_IN_RISK_KEYS, SIGN_IN_RISK_LEVELS, signInRiskLevel } =
  await import("../../src/services/settings/sign-in-risk-settings.js");
const { FAILURE_RUN_LENGTH } = await import("../../src/services/security/sign-in-signals.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const PASSWORD = "a-perfectly-ordinary-password";
const HOME_IP = "203.0.113.10";
const HOME_UA = "Mozilla/5.0 (the usual laptop)";
const NEW_IP = "198.51.100.7";
const NEW_UA = "Mozilla/5.0 (a phone bought yesterday)";

async function setLevel(context: "admin" | "customer", level: string) {
  await prisma.setting.upsert({
    where: { key: SIGN_IN_RISK_KEYS[context] },
    create: {
      key: SIGN_IN_RISK_KEYS[context],
      group: "security",
      label: "level",
      type: "SELECT",
      value: level,
      // The closed vocabulary, exactly as the seed writes it. Without it the
      // SELECT validator has nothing to check an operator's choice against —
      // which is what makes the level a closed set rather than a free string.
      config: { options: SIGN_IN_RISK_LEVELS.map((value) => ({ value })) },
    },
    update: { value: level },
  });
}

/** A customer with a password and a history of signing in from home. */
async function customer(options: { password?: boolean } = {}) {
  const email = `c${Math.random().toString(36).slice(2, 8)}@example.com`;
  const user = await prisma.user.create({
    data: {
      email,
      role: "CUSTOMER",
      emailVerifiedAt: new Date(),
      ...(options.password === false ? {} : { passwordHash: await hashPassword(PASSWORD) }),
    },
  });
  await prisma.loginAttempt.create({
    data: {
      email,
      userId: user.id,
      success: true,
      method: "password",
      context: "customer",
      ipAddress: HOME_IP,
      userAgent: HOME_UA,
    },
  });
  return user;
}

/**
 * N failures in a row, so the next success is a STRONG signal.
 *
 * 🔴 Each failure comes from a DIFFERENT address, and that is the realistic
 * shape rather than a way around a test problem. The soft lockout (T20.3) is
 * keyed by (email, IP), so five failures from ONE address lock that address out
 * before a success can follow — which means the single-address guesser is
 * already handled and `failure_run` would never see them.
 *
 * What `failure_run` catches is the guesser the lockout cannot see: one
 * spreading attempts across addresses, or across lockout windows. The two
 * controls compose rather than overlap, and this fixture is that composition
 * made concrete.
 */
async function failureRun(userId: string, email: string) {
  for (let i = 0; i < FAILURE_RUN_LENGTH; i += 1) {
    await prisma.loginAttempt.create({
      data: {
        email,
        userId,
        success: false,
        failureReason: "bad_password",
        method: "password",
        context: "customer",
        ipAddress: `192.0.2.${i + 1}`,
        userAgent: HOME_UA,
      },
    });
  }
}

const signIn = (identifier: string, over: Partial<{ ipAddress: string; userAgent: string }> = {}) =>
  signInWithPassword(app, {
    identifier,
    password: PASSWORD,
    context: "customer",
    ipAddress: over.ipAddress ?? NEW_IP,
    userAgent: over.userAgent ?? HOME_UA,
  });

/* --- F-276: a challenge nobody can answer ---------------------------------- */

describe("🔴 F-276: a code that was not sent is not asked for", () => {
  it("🔴 F-276: where the code could not be sent, the sign-in is refused as a code that cannot be sent, and recorded as challenged", async () => {
    await setLevel("customer", "CHALLENGE");
    const user = await customer();
    await failureRun(user.id, user.email!);
    notifyMock.notify.mockRejectedValueOnce(new Error("the mail provider is down"));

    await expect(
      signIn(user.email!, { ipAddress: HOME_IP }),
      "the person was told to type a code that was never sent",
    ).rejects.toMatchObject({ statusCode: 503, messageKey: "auth.otp.channel_unavailable" });

    expect(
      await prisma.loginAttempt.count({
        where: { userId: user.id, failureReason: "risk_challenged" },
      }),
    ).toBe(1);
  });

  it("🔴 F-276: an account with no email address to send to gets the same refusal, not a prompt with nothing to answer it", async () => {
    await setLevel("customer", "CHALLENGE");
    const user = await customer();
    await prisma.user.update({
      where: { id: user.id },
      data: { email: null, username: "no-mail-person" },
    });
    await prisma.setting.upsert({
      where: { key: "auth_identifiers" },
      update: { value: "email,username" },
      create: {
        key: "auth_identifiers",
        group: "auth",
        label: "auth_identifiers",
        type: "TEXT",
        value: "email,username",
      },
    });
    await failureRun(user.id, user.email!);

    await expect(signIn("no-mail-person", { ipAddress: HOME_IP })).rejects.toMatchObject({
      statusCode: 503,
      messageKey: "auth.otp.channel_unavailable",
    });
  });
});

/* --- 🔒 AC 5: the door that must stay open ------------------------------- */

describe("🔴 a challenged user with no second factor can still get in (AC 5)", () => {
  it("is sent a one-time code, and the code satisfies the challenge", async () => {
    await setLevel("customer", "CHALLENGE");
    const user = await customer();
    await failureRun(user.id, user.email!);

    const result = await signIn(user.email!, { ipAddress: HOME_IP });
    expect(result.kind, "a strong signal must challenge").toBe("twoFactor");

    // The code was mailed before the prompt was shown.
    const sent = notifyMock.notify.mock.calls.find(([key]) => key === "auth.otp_code");
    expect(sent, "an account with no second factor must be sent a code").toBeDefined();
    const code = (sent![1] as { code: string }).code;

    const done = await completeTwoFactorLogin(app, {
      challengeToken: (result as { challengeToken: string }).challengeToken,
      code,
      ipAddress: HOME_IP,
      userAgent: HOME_UA,
    });
    expect(done.tokens.accessToken).toBeTruthy();
  });

  it("🔒 AC 8 — a FAILED challenge does not lock the account", async () => {
    // The denial-of-service this would otherwise be: fail the challenge enough
    // times and the owner cannot get into their own account.
    await setLevel("customer", "CHALLENGE");
    const user = await customer();
    await failureRun(user.id, user.email!);
    const result = await signIn(user.email!, { ipAddress: HOME_IP });
    const challengeToken = (result as { challengeToken: string }).challengeToken;

    for (let i = 0; i < 8; i += 1) {
      await expect(
        completeTwoFactorLogin(app, {
          challengeToken,
          code: "000000",
          ipAddress: HOME_IP,
          userAgent: HOME_UA,
        }),
      ).rejects.toThrow();
    }
    // Not one of those failures was recorded as a lockout…
    const locked = await prisma.loginAttempt.count({
      where: { userId: user.id, failureReason: "locked" },
    });
    expect(locked, "a challenge is not a rate limiter").toBe(0);

    // …and, the half that was actually broken: the failures are recorded under
    // a reason the lockout does not count. Lifting the lockout CHECK inside the
    // challenge was not enough — the failed rows were still ordinary failures,
    // so five of them locked the account out of the PASSWORD sign-in. That is
    // the same denial-of-service, one layer down.
    // The fixture's own run of `bad_password` rows is not what this is about,
    // so it is excluded by METHOD: the challenge attempts are the ones that
    // came back through the 2FA path.
    const failures = await prisma.loginAttempt.findMany({
      where: { userId: user.id, success: false, method: { in: ["totp", "email_code"] } },
      select: { failureReason: true },
    });
    expect(failures.length).toBeGreaterThanOrEqual(8);
    expect(
      [...new Set(failures.map((f) => f.failureReason))],
      "a failed suspicion challenge must not be an ordinary failure",
    ).toEqual(["risk_challenge_failed"]);

    // And the account is still reachable. The emailed CODE is spent — the OTP
    // store caps verification attempts per code, which is a control over the
    // code and not over the account — so the way back in is to start the
    // sign-in again, which mints a fresh one. That distinction is the whole of
    // AC 8: a wrong guess costs a code, never the account.
    vi.clearAllMocks();
    const again = await signIn(user.email!, { ipAddress: HOME_IP });
    expect(again.kind, "the password still works").toBe("twoFactor");
    const fresh = notifyMock.notify.mock.calls.find(([key]) => key === "auth.otp_code");
    expect(fresh, "a new attempt must mint a new code").toBeDefined();
    const done = await completeTwoFactorLogin(app, {
      challengeToken: (again as { challengeToken: string }).challengeToken,
      code: (fresh![1] as { code: string }).code,
      ipAddress: HOME_IP,
      userAgent: HOME_UA,
    });
    expect(done.tokens.accessToken).toBeTruthy();
  });
});

/* --- 🔒 AC 6: the account with no second door ---------------------------- */

describe("🔒 an account that signs in BY email code degrades to notify (AC 6)", () => {
  it("does not challenge, and says why", async () => {
    // There the "second" factor is the first factor. Pretending otherwise
    // would be a challenge somebody passes by doing what they just did.
    const user = await customer({ password: false });
    await failureRun(user.id, user.email!);
    await setLevel("customer", "CHALLENGE");

    const decision = await assessSignIn({
      userId: user.id,
      context: "customer",
      success: true,
      ipAddress: HOME_IP,
      userAgent: HOME_UA,
      hasSecondDoor: false,
    });
    expect(decision.action).toBe("notify");
    expect(decision.degradedBecause).toBe("no_second_door");
    expect(decision.signals).toContain("failure_run");
  });
});

/* --- AC 1, 2, 3, 4: the levels ------------------------------------------- */

describe("the levels (AC 1, AC 2, AC 3, AC 4)", () => {
  it("🔴 AC 1 — at OFF nothing is evaluated and nothing is recorded", async () => {
    await setLevel("customer", "OFF");
    const user = await customer();
    await failureRun(user.id, user.email!); // would be a STRONG signal at any other level

    const decision = await assessSignIn({
      userId: user.id,
      context: "customer",
      success: true,
      ipAddress: NEW_IP,
      userAgent: NEW_UA,
      hasSecondDoor: true,
    });
    expect(decision.level).toBe("OFF");
    expect(decision.action).toBe("allow");
    // Not "evaluated and ignored" — not evaluated. A cost paid for nothing is
    // the shape this drifts into when the switch is bolted on at the end.
    expect(decision.signals).toEqual([]);
  });

  it("AC 2 — at NOTIFY the sign-in proceeds and the holder is told", async () => {
    await setLevel("customer", "NOTIFY");
    const user = await customer();
    const result = await signIn(user.email!);
    expect(result.kind, "NOTIFY never blocks").toBe("ok");
    expect(notifyMock.notify.mock.calls.some(([key]) => key === "auth.suspicious_sign_in")).toBe(
      true,
    );
  });

  it("🔴 AC 3 — at CHALLENGE a WEAK signal still only notifies", async () => {
    // A new address and a new browser are what a holiday and a new phone look
    // like. If those blocked, the instance would turn the feature off.
    await setLevel("customer", "CHALLENGE");
    const user = await customer();
    const result = await signIn(user.email!, { ipAddress: NEW_IP, userAgent: NEW_UA });
    expect(result.kind).toBe("ok");
    expect(notifyMock.notify.mock.calls.some(([key]) => key === "auth.suspicious_sign_in")).toBe(
      true,
    );
  });

  it("🔴 AC 4 — at CHALLENGE a STRONG signal requires a second factor", async () => {
    await setLevel("customer", "CHALLENGE");
    const user = await customer();
    await failureRun(user.id, user.email!);
    const result = await signIn(user.email!, { ipAddress: HOME_IP });
    expect(result.kind).toBe("twoFactor");
  });

  it("a sign-in that looks ordinary is never touched, at any level", async () => {
    for (const level of SIGN_IN_RISK_LEVELS) {
      await resetDatabase();
      vi.clearAllMocks();
      await setLevel("customer", level);
      const user = await customer();
      const result = await signIn(user.email!, { ipAddress: HOME_IP, userAgent: HOME_UA });
      expect(result.kind, level).toBe("ok");
      expect(
        notifyMock.notify.mock.calls.some(([key]) => key === "auth.suspicious_sign_in"),
        level,
      ).toBe(false);
    }
  });
});

/* --- AC 9: a passed challenge is not asked again ------------------------- */

describe("a passed challenge does not fire again for the same combination (AC 9)", () => {
  it("the next sign-in from that laptop is ordinary", async () => {
    await setLevel("customer", "CHALLENGE");
    const user = await customer();
    const first = await signIn(user.email!, { ipAddress: NEW_IP, userAgent: NEW_UA });
    expect(first.kind).toBe("ok"); // weak → notify, and the attempt is recorded

    vi.clearAllMocks();
    const second = await signIn(user.email!, { ipAddress: NEW_IP, userAgent: NEW_UA });
    expect(second.kind).toBe("ok");
    expect(
      notifyMock.notify.mock.calls.some(([key]) => key === "auth.suspicious_sign_in"),
      "the address and the browser are now part of this account's past",
    ).toBe(false);
  });
});

/* --- AC 11, AC 12: the setting ------------------------------------------- */

describe("the level is a per-context setting (AC 11, AC 12)", () => {
  it("🔴 AC 12 — the shipped defaults are admin CHALLENGE and customer OFF", async () => {
    // D64.5a. The customer default is a VOLUME decision: a weak signal fires
    // for almost every user at least once, and a notification everybody ignores
    // costs money and buys nothing.
    expect(DEFAULT_SIGN_IN_RISK.admin).toBe("CHALLENGE");
    expect(DEFAULT_SIGN_IN_RISK.customer).toBe("OFF");
    // With nothing configured at all, those are what resolve.
    expect(await signInRiskLevel("admin")).toBe("CHALLENGE");
    expect(await signInRiskLevel("customer")).toBe("OFF");
  });

  it("AC 11 — the two contexts resolve independently", async () => {
    await setLevel("admin", "OFF");
    await setLevel("customer", "CHALLENGE");
    expect(await signInRiskLevel("admin")).toBe("OFF");
    expect(await signInRiskLevel("customer")).toBe("CHALLENGE");

    await setLevel("admin", "NOTIFY");
    expect(await signInRiskLevel("admin")).toBe("NOTIFY");
    expect(await signInRiskLevel("customer"), "the other must not move").toBe("CHALLENGE");
  });

  it("🔴 an unreadable value falls back to the DEFAULT, not to OFF", async () => {
    // The fail direction that matters: a typo in the settings table must not
    // quietly disable the protection on the surface that ships with it on.
    await setLevel("admin", "chalenge");
    expect(await signInRiskLevel("admin")).toBe("CHALLENGE");
    await setLevel("customer", "");
    expect(await signInRiskLevel("customer")).toBe("OFF");
  });
});

/* --- AC 14: reviewable afterwards ---------------------------------------- */

describe("the decision is recorded on the attempt (AC 14)", () => {
  it("stores the signals that caused a challenge", async () => {
    await setLevel("customer", "CHALLENGE");
    const user = await customer();
    await failureRun(user.id, user.email!);
    await signIn(user.email!, { ipAddress: HOME_IP });

    // On the challenged attempt, which is not a success (F-003).
    const row = await prisma.loginAttempt.findFirstOrThrow({
      where: { userId: user.id, failureReason: "risk_challenged" },
      orderBy: { createdAt: "desc" },
    });
    expect(row.success).toBe(false);
    expect(row.signals).toContain("failure_run");
  });
});

/* --- F-003, F-017: what a challenge is, and who meets one ------------------ */

describe("🔴 a challenge is not a success (F-003)", () => {
  it("posting the same password again is challenged again, not let in", async () => {
    await setLevel("customer", "CHALLENGE");
    const user = await customer();
    await failureRun(user.id, user.email!);
    const before = new Date();

    expect((await signIn(user.email!, { ipAddress: HOME_IP })).kind).toBe("twoFactor");
    // Recorded as a success, the first challenge ended the run it was raised on,
    // and this second post found a clean history.
    expect((await signIn(user.email!, { ipAddress: HOME_IP })).kind).toBe("twoFactor");
    expect(
      await prisma.loginAttempt.count({
        where: { userId: user.id, success: true, createdAt: { gte: before } },
      }),
    ).toBe(0);
  });

  it("does not lock the person out, however often they are challenged", async () => {
    await setLevel("customer", "CHALLENGE");
    const user = await customer();
    await failureRun(user.id, user.email!);
    for (let i = 0; i < 7; i += 1) {
      expect((await signIn(user.email!, { ipAddress: HOME_IP })).kind).toBe("twoFactor");
    }
  });
});

describe("🔴 an account with a second step meets expiry and suspicion too (F-017)", () => {
  async function withTotp(userId: string) {
    const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
    const { generateTotpSecret } = await import("../../src/lib/security/totp.js");
    await prisma.user.update({
      where: { id: userId },
      data: {
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
      },
    });
  }

  it("an expired password is refused before the second step", async () => {
    const { PASSWORD_EXPIRY_DAYS_KEY } = await import("../../src/services/auth/password-policy.js");
    await prisma.setting.upsert({
      where: { key: PASSWORD_EXPIRY_DAYS_KEY },
      create: {
        key: PASSWORD_EXPIRY_DAYS_KEY,
        group: "security",
        label: "expiry",
        type: "NUMBER",
        value: "30",
      },
      update: { value: "30" },
    });
    const user = await customer();
    await withTotp(user.id);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordChangedAt: new Date(Date.now() - 90 * 24 * 3_600_000) },
    });

    await expect(signIn(user.email!, { ipAddress: HOME_IP })).rejects.toMatchObject({
      messageKey: "auth.password_has_expired",
    });
  });

  it("a suspicious sign-in is told to the holder, and the second step is the challenge", async () => {
    await setLevel("customer", "CHALLENGE");
    const user = await customer();
    await withTotp(user.id);
    await failureRun(user.id, user.email!);

    const result = await signIn(user.email!, { ipAddress: HOME_IP });
    expect(result.kind).toBe("twoFactor");
    const told = notifyMock.notify.mock.calls.filter(([key]) => key === "auth.suspicious_sign_in");
    expect(told).toHaveLength(1);
    // The holder's own second factor answers it: no emailed code is sent.
    expect(notifyMock.notify.mock.calls.some(([key]) => key === "auth.otp_code")).toBe(false);
  });
});

/* --- AC 13: changing the level is a security act ------------------------- */

describe("changing the level is audited, and an impersonation may not do it (AC 13)", () => {
  it("writes a setting.update row naming who changed it", async () => {
    const { asBareAdmin, giveSystemRole } = await import("../helpers/actors.js");
    const { issueTokenPair } = await import("../../src/services/auth/token.service.js");
    const admin = await asBareAdmin(app);
    await giveSystemRole(admin.id, "super_admin");
    const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
    await invalidateUser(admin.id);
    await setLevel("customer", "OFF");
    const pair = await issueTokenPair(app, admin.id, {});

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/settings/${SIGN_IN_RISK_KEYS.customer}`,
      headers: { cookie: `access_token=${pair.accessToken}` },
      payload: { value: "NOTIFY" },
    });
    expect(res.statusCode).toBeLessThan(400);
    expect(await signInRiskLevel("customer")).toBe("NOTIFY");

    const row = await prisma.auditLog.findFirst({
      where: { action: "setting.update", actorId: admin.id },
    });
    expect(row, "lowering the bar is a security change and must leave a trace").not.toBeNull();
  });

  it("🔒 an impersonated session cannot reach the setting at all", async () => {
    // Refused STRUCTURALLY rather than by a rule of this feature's own: an
    // impersonated session is turned away from the whole `/admin` surface by
    // `authenticateAdmin` (M34), one layer above any settings guard. Asserted
    // here rather than assumed, because the day that wall is relaxed this
    // becomes reachable — an operator wearing somebody's identity must not be
    // able to weaken that person's protection.
    const { asUser, asBareAdmin } = await import("../helpers/actors.js");
    const { issueImpersonationToken } =
      await import("../../src/services/auth/impersonation.service.js");
    const { markImpersonationsStopped } =
      await import("../../src/lib/cache/impersonation-cache.js");
    const subject = await asUser(app);
    const operator = await asBareAdmin(app);
    await markImpersonationsStopped(operator.id, new Date(Date.now() - 60_000));
    const token = issueImpersonationToken(app, subject.id, operator.id);

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/settings/${SIGN_IN_RISK_KEYS.customer}`,
      headers: { cookie: `access_token=${token.accessToken}` },
      payload: { value: "OFF" },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(401);
  });
});

/* --- 🔒 AC 10: no oracle ------------------------------------------------- */

describe("🔒 nothing here says whether an account exists (AC 10)", () => {
  it("an unknown identifier is refused in the same shape at every level", async () => {
    for (const level of SIGN_IN_RISK_LEVELS) {
      await setLevel("customer", level);
      await expect(signIn("nobody-at-all@example.com")).rejects.toMatchObject({
        messageKey: "auth.invalid_credentials",
      });
    }
    // And no suspicious-sign-in notice went anywhere: the feature runs only
    // AFTER a password that was right, so it can never be the thing that tells
    // an attacker their guess reached a real account.
    expect(notifyMock.notify.mock.calls.some(([key]) => key === "auth.suspicious_sign_in")).toBe(
      false,
    );
  });
});
