import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The sign-in ledger and its lockout, at every door that asks for a secret
 * (#4: F-005, F-007, F-018, F-020, F-022, F-023, F-268).
 *
 * The lockout is one allowance per (account, address), and these cases are the
 * ways it used to be either too tight (it never reopened, or a correct sign-in
 * spent it) or absent (a signed-in session, or a code, guessed freely).
 */
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { hashPassword } = await import("../../src/utils/password.js");
const { signInWithPassword } = await import("../../src/services/auth/password-login.js");
const { performStepUp } = await import("../../src/services/security/step-up.service.js");
const { disableTwoFactor } = await import("../../src/services/security/two-factor.service.js");
const { replaceRecoveryCodes } =
  await import("../../src/repositories/security/two-factor.repository.js");
const { generateRecoveryCodes } = await import("../../src/lib/security/recovery-codes.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { generateTotpSecret } = await import("../../src/lib/security/totp.js");
const { issueOtp, verifyOtpFor } = await import("../../src/services/auth/otp.service.js");
const { verifyOtpAndLogin } = await import("../../src/services/auth/auth.service.js");
const { otpPolicy } = await import("../../src/services/settings/auth-settings.js");
const { LOGIN_FAILURE_REASONS } =
  await import("../../src/services/security/login-attempt.service.js");
const { DEFAULT_MAX_FAILURES } = await import("../../src/services/settings/security-settings.js");
const { enSecurity } = await import("../../src/i18n/messages/en/security.js");
const { faSecurity } = await import("../../src/i18n/messages/fa/security.js");

const PASSWORD = "a-perfectly-ordinary-password";
const IP = "203.0.113.40";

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

async function customer(email = `c${Math.random().toString(36).slice(2, 8)}@example.com`) {
  return prisma.user.create({
    data: {
      email,
      role: "CUSTOMER",
      emailVerifiedAt: new Date(),
      passwordHash: await hashPassword(PASSWORD),
    },
  });
}

const signIn = (email: string, password = PASSWORD) =>
  signInWithPassword(app, { identifier: email, password, context: "customer", ipAddress: IP });

async function attempts(email: string, failureReason: string, n: number, minutesAgo = 0) {
  for (let i = 0; i < n; i += 1) {
    await prisma.loginAttempt.create({
      data: {
        email,
        success: false,
        failureReason,
        method: "password",
        context: "customer",
        ipAddress: IP,
        createdAt: new Date(Date.now() - minutesAgo * 60_000),
      },
    });
  }
}

describe("🔴 F-018: the lockout reopens when the failures that closed it age out", () => {
  it("tries refused DURING the lock do not keep it closed", async () => {
    const user = await customer();
    // The failures that closed it, now outside the window...
    await attempts(user.email!, "bad_password", DEFAULT_MAX_FAILURES, 24 * 60);
    // ...and the tries the lock refused since, which are recent.
    await attempts(user.email!, "locked", DEFAULT_MAX_FAILURES * 3);

    expect((await signIn(user.email!)).kind).toBe("ok");
  });

  it("still locks on recent wrong passwords", async () => {
    const user = await customer();
    await attempts(user.email!, "bad_password", DEFAULT_MAX_FAILURES);
    await expect(signIn(user.email!)).rejects.toMatchObject({
      messageKey: "auth.invalid_credentials",
    });
  });
});

describe("🔴 F-022: the first half of a correct sign-in does not spend the allowance", () => {
  it("a run of 'waiting for the second step' rows leaves the door open", async () => {
    const user = await customer();
    await attempts(user.email!, "twofa_required", DEFAULT_MAX_FAILURES + 2);
    await attempts(user.email!, "risk_challenged", DEFAULT_MAX_FAILURES + 2);
    expect((await signIn(user.email!)).kind).toBe("ok");
  });
});

describe("🔴 F-007: the proofs a session is asked for are counted and limited", () => {
  it("turning off the second step: wrong codes lock, and then even a right one is refused", async () => {
    const user = await prisma.user.create({
      data: {
        email: "two-step@example.com",
        role: "CUSTOMER",
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
      },
    });
    const { plain, hashes } = generateRecoveryCodes();
    await replaceRecoveryCodes(user.id, hashes);

    for (let i = 0; i < DEFAULT_MAX_FAILURES; i += 1) {
      await expect(
        disableTwoFactor(user.id, { code: "00000000" }, { ipAddress: IP }),
      ).rejects.toMatchObject({ messageKey: "security.code_invalid" });
    }
    expect(
      await prisma.loginAttempt.count({
        where: { userId: user.id, failureReason: "twofa_failed" },
      }),
    ).toBe(DEFAULT_MAX_FAILURES);

    // A real recovery code, refused without being compared or spent.
    await expect(
      disableTwoFactor(user.id, { code: plain[0]! }, { ipAddress: IP }),
    ).rejects.toMatchObject({ messageKey: "security.code_invalid" });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.twoFactorSecret).not.toBeNull();
    expect(
      await prisma.loginAttempt.count({ where: { userId: user.id, failureReason: "locked" } }),
    ).toBe(1);
  });

  it("step-up: wrong passwords lock, and the lock is the sign-in door's", async () => {
    const user = await customer();
    for (let i = 0; i < DEFAULT_MAX_FAILURES; i += 1) {
      await expect(
        performStepUp(app, user.id, { password: "wrong" }, { ipAddress: IP }),
      ).rejects.toMatchObject({ messageKey: "security.password_incorrect" });
    }
    await expect(
      performStepUp(app, user.id, { password: PASSWORD }, { ipAddress: IP }),
    ).rejects.toMatchObject({ messageKey: "security.password_incorrect" });
    // One allowance: the guesses spent on the proof closed the door as well.
    await expect(signIn(user.email!)).rejects.toMatchObject({
      messageKey: "auth.invalid_credentials",
    });
  });
});

describe("🔴 F-020: a sign-in by code is written to the ledger", () => {
  it("a wrong code and a right one are both recorded, as method otp", async () => {
    const user = await customer();
    const { code } = await issueOtp({ email: user.email!, ipAddress: IP });

    await expect(
      verifyOtpAndLogin(app, {
        email: user.email!,
        code: code === "000000" ? "111111" : "000000",
        ipAddress: IP,
      }),
    ).rejects.toBeDefined();
    await verifyOtpAndLogin(app, { email: user.email!, code, ipAddress: IP });

    const rows = await prisma.loginAttempt.findMany({
      where: { email: user.email!, method: "otp" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((row) => [row.success, row.failureReason])).toEqual([
      [false, "otp_failed"],
      [true, null],
    ]);
    expect(rows[1]!.userId).toBe(user.id);
    // A wrong code is not a wrong password: the password door stays open.
    expect((await signIn(user.email!)).kind).toBe("ok");
  });
});

describe("🔴 F-023: parallel guesses get no more tries than the limit", () => {
  it("a burst compares at most the limit, however many arrive at once", async () => {
    const user = await customer();
    const { code } = await issueOtp({ email: user.email!, ipAddress: IP });
    const wrong = code === "000000" ? "111111" : "000000";
    const { maxAttempts } = await otpPolicy();

    const results = await Promise.allSettled(
      Array.from({ length: maxAttempts * 4 }, () =>
        verifyOtpFor({ email: user.email!, code: wrong }),
      ),
    );
    expect(results.every((result) => result.status === "rejected")).toBe(true);

    const token = await prisma.otpToken.findFirstOrThrow({ where: { email: user.email! } });
    // Read, compared, then raised, every one of the burst was compared.
    expect(token.attempts).toBe(maxAttempts);
    // And the right code no longer works: the tries are spent.
    await expect(verifyOtpFor({ email: user.email!, code })).rejects.toBeDefined();
  });
});

describe("F-268: every reason an attempt is refused has a label, in every language", () => {
  it.each(LOGIN_FAILURE_REASONS)("%s", (reason) => {
    const key = `security.activity.sign_in_failed.${reason}`;
    expect(enSecurity[key], `en has no "${key}"`).toBeTruthy();
    expect(faSecurity[key], `fa has no "${key}"`).toBeTruthy();
  });
});
