import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The password policy (M34 T34.4c).
 *
 * AC1 says a violating password is refused with a keyed error NAMING which rule
 * — so every rule gets its own case. A single combined assertion would pass on
 * a policy that only ever checked length, which is exactly the policy this task
 * replaces.
 *
 * The defaults are the other half. Character classes, the reuse window and
 * expiry are all OFF unless an instance asks: switching them on for every
 * existing deployment at upgrade would lock people out to enforce a rule nobody
 * chose.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { hashPassword } = await import("../../../src/utils/password.js");
const {
  acceptPassword,
  assertPasswordAcceptable,
  passwordExpired,
  resolvePasswordPolicy,
  ruleViolated,
} = await import("../../../src/services/auth/password-policy.js");
const {
  AUTH_SETTINGS_GROUP,
  AUTH_METHODS_KEY,
  AUTH_PASSWORD_MAX_LENGTH_KEY,
  AUTH_PASSWORD_MIN_LENGTH_KEY,
  PASSWORD_MIN_LENGTH_BOUNDS,
} = await import("../../../src/services/settings/auth-settings.js");
const { expectError } = await import("../../helpers/contract.js");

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

let addressCounter = 0;
const freshAddress = () => {
  addressCounter += 1;
  return `10.7.${Math.floor(addressCounter / 250)}.${addressCounter % 250}`;
};

async function setPolicy(key: string, type: "NUMBER" | "BOOLEAN" | "TEXT", value: unknown) {
  await prisma.setting.upsert({
    where: { key },
    update: { value: value as never },
    create: { key, group: AUTH_SETTINGS_GROUP, label: key, type, value: value as never },
  });
}

const STRICT = { requireClasses: true, breachCheck: true } as const;

describe("each rule refuses on its own, and says which (AC1)", () => {
  it("names the broken rule rather than answering 'invalid'", async () => {
    const policy = { ...(await resolvePasswordPolicy()), ...STRICT, minLength: 10, maxLength: 20 };

    // One case per rule. A combined assertion would pass on a policy that only
    // ever checked length.
    expect(ruleViolated("Short1!", policy)).toBe("auth.password_too_short");
    expect(ruleViolated(`${"A1!a".repeat(10)}`, policy)).toBe("auth.password_too_long");
    expect(ruleViolated("ALLUPPER123!", policy)).toBe("auth.password_needs_lower_case");
    expect(ruleViolated("alllower123!", policy)).toBe("auth.password_needs_upper_case");
    expect(ruleViolated("AllLetters!!", policy)).toBe("auth.password_needs_a_digit");
    expect(ruleViolated("AllLetters123", policy)).toBe("auth.password_needs_a_symbol");
    // And a password that breaks nothing breaks nothing.
    expect(ruleViolated("Wandering-Bee42!", policy)).toBeNull();
  });

  it("refuses a password that is already public", async () => {
    const policy = { ...(await resolvePasswordPolicy()), breachCheck: true, minLength: 6 };
    // Cased differently, because a breach list that only matched lower case
    // would be a breach list that matched almost nothing.
    expect(ruleViolated("Password123", policy)).toBe("auth.password_is_known_to_be_breached");
    expect(ruleViolated("QWERTY", policy)).toBe("auth.password_is_known_to_be_breached");
    expect(ruleViolated("kestrel-hollow-92", policy)).toBeNull();
  });

  it("leaves the strict rules OFF by default", async () => {
    const policy = await resolvePasswordPolicy();

    expect(policy.requireClasses).toBe(false);
    expect(policy.reuseWindow).toBe(0);
    expect(policy.expiryDays).toBe(0);
    // A long lower-case passphrase is a good password, and a default that
    // refused it would push people towards `Passw0rd!`.
    expect(ruleViolated("correct horse battery staple", policy)).toBeNull();
  });

  it("clamps a policy nobody could satisfy", async () => {
    await setPolicy("auth_password_reuse_window", "NUMBER", 9999);
    await setPolicy("auth_password_min_length", "NUMBER", 100000);

    const policy = await resolvePasswordPolicy();
    // A window nobody can satisfy is a lock-out with a policy's name on it.
    expect(policy.reuseWindow).toBeLessThanOrEqual(24);
    expect(policy.minLength).toBeLessThanOrEqual(256);
  });
});

describe("the reuse window remembers hashes and nothing else (AC2)", () => {
  it("refuses a password the account used recently", async () => {
    await setPolicy("auth_password_reuse_window", "NUMBER", 3);
    const user = await asUser(app);

    await acceptPassword("first-passphrase-here", user.id);
    await acceptPassword("second-passphrase-here", user.id);

    await expect(assertPasswordAcceptable("first-passphrase-here", user.id)).rejects.toThrow();
    // Something never used is fine.
    await expect(assertPasswordAcceptable("third-passphrase-here", user.id)).resolves.toBeTruthy();
  });

  it("stores no plaintext — the check works by comparison", async () => {
    await setPolicy("auth_password_reuse_window", "NUMBER", 3);
    const user = await asUser(app);
    await acceptPassword("a-memorable-passphrase", user.id);

    const rows = await prisma.passwordHistory.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(1);
    // A history of what people typed would be a breach waiting for a backup to
    // leak, and would leak passwords they may still use elsewhere.
    expect(rows[0]!.hash).not.toContain("a-memorable-passphrase");
    expect(rows[0]!.hash.startsWith("$argon2")).toBe(true);
  });

  it("keeps the window, not the archive", async () => {
    await setPolicy("auth_password_reuse_window", "NUMBER", 2);
    const user = await asUser(app);

    for (const password of ["one-passphrase-a", "two-passphrase-b", "three-passphrase-c"]) {
      await acceptPassword(password, user.id);
    }

    const rows = await prisma.passwordHistory.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(2);
    // And the one that aged out is usable again, which is what a WINDOW means.
    await expect(assertPasswordAcceptable("one-passphrase-a", user.id)).resolves.toBeTruthy();
  });

  it("records nothing at all when the window is off", async () => {
    const user = await asUser(app);
    await acceptPassword("a-perfectly-fine-passphrase", user.id);
    expect(await prisma.passwordHistory.count({ where: { userId: user.id } })).toBe(0);
  });
});

describe("expiry forces a change rather than warning about one (AC3)", () => {
  it("is off unless an instance asks, and never applies to an account with no password", async () => {
    const policy = { ...(await resolvePasswordPolicy()), expiryDays: 30 };
    const long_ago = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);

    expect(passwordExpired({ passwordHash: "x", passwordChangedAt: long_ago }, policy)).toBe(true);
    // No password is not an overdue password.
    expect(passwordExpired({ passwordHash: null, passwordChangedAt: long_ago }, policy)).toBe(
      false,
    );
    // Never recorded is not overdue either — an upgrade must not lock everybody
    // out on the day it lands.
    expect(passwordExpired({ passwordHash: "x", passwordChangedAt: null }, policy)).toBe(false);
    expect(
      passwordExpired(
        { passwordHash: "x", passwordChangedAt: long_ago },
        { ...policy, expiryDays: 0 },
      ),
    ).toBe(false);
  });

  it("refuses the sign-in outright, with the correct password", async () => {
    await setPolicy(AUTH_METHODS_KEY, "TEXT", "otp,password");
    await setPolicy("auth_password_expiry_days", "NUMBER", 30);
    const user = await asUser(app);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword("an-old-but-correct-passphrase"),
        passwordChangedAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
      },
    });

    const res = await app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { identifier: user.email, password: "an-old-but-correct-passphrase" },
      remoteAddress: freshAddress(),
    });

    // "You must change it" that still hands over a session is a policy nobody
    // has to obey.
    expect(res.statusCode).toBe(401);
    expect(res.headers["set-cookie"]).toBeUndefined();
    const attempt = await prisma.loginAttempt.findFirstOrThrow({ where: { userId: user.id } });
    expect(attempt.failureReason).toBe("expired");
  });

  it("checks expiry AFTER the password, so it is not an existence oracle", async () => {
    await setPolicy(AUTH_METHODS_KEY, "TEXT", "otp,password");
    await setPolicy("auth_password_expiry_days", "NUMBER", 30);
    const user = await asUser(app);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword("an-old-but-correct-passphrase"),
        passwordChangedAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
      },
    });

    const wrongPassword = await app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { identifier: user.email, password: "not-the-password" },
      remoteAddress: freshAddress(),
    });
    const unknownAccount = await app.inject({
      method: "POST",
      url: "/auth/password",
      payload: { identifier: "ghost@example.com", password: "not-the-password" },
      remoteAddress: freshAddress(),
    });

    // An expired account answers a WRONG password exactly as an unknown one
    // does. Only the right password reveals that it is expired.
    expect(wrongPassword.body).toBe(unknownAccount.body);
  });
});

describe("the admin path enforces the same object (AC4)", () => {
  it("refuses a breached password on the admin's own change", async () => {
    const admin = await asAdmin(app, []);
    // A REAL current password: the endpoint proves who you are before it
    // changes anything, so a fake one never reaches the policy at all.
    const current = "the-admins-current-passphrase";
    await prisma.user.update({
      where: { id: admin.id },
      data: { passwordHash: await hashPassword(current) },
    });

    const res = await app.inject({
      method: "PATCH",
      url: "/admin/auth/me",
      headers: { cookie: admin.cookie },
      payload: { currentPassword: current, newPassword: "password123" },
    });

    // Not a second rule set: the same `acceptPassword` the operator-side
    // promote path uses.
    expect([400, 422]).toContain(res.statusCode);
    expect(res.body).toContain("breach");
  });

  it("accepts a good password there, so the refusal above is the POLICY", async () => {
    const admin = await asAdmin(app, []);
    const current = "the-admins-current-passphrase";
    await prisma.user.update({
      where: { id: admin.id },
      data: { passwordHash: await hashPassword(current) },
    });

    const res = await app.inject({
      method: "PATCH",
      url: "/admin/auth/me",
      headers: { cookie: admin.cookie },
      payload: { currentPassword: current, newPassword: "kestrel-hollow-92-quiet" },
    });

    // Without this half, an endpoint that refused every change would satisfy
    // the assertion above.
    expect(res.statusCode).toBe(200);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(after.passwordChangedAt).not.toBeNull();
  });

  it("records when the password was set, so expiry has something to measure", async () => {
    const user = await asUser(app);
    const before = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(before.passwordChangedAt).toBeNull();

    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await acceptPassword("a-brand-new-passphrase", user.id),
        passwordChangedAt: new Date(),
      },
    });

    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.passwordChangedAt).not.toBeNull();
  });
});

describe("the minimum length is a setting that is raised, never lowered (M81 review Q5)", () => {
  const { min, max } = PASSWORD_MIN_LENGTH_BOUNDS;
  const stored = async (key: string) =>
    (await prisma.setting.findUnique({ where: { key } }))?.value ?? "no row";

  it("POST and PATCH /admin/settings — a minimum under eight, over its ceiling or not a whole number is refused 422 settings.value_out_of_bounds and nothing changes; eight and more are saved", async () => {
    const admin = await asAdmin(app);
    const headers = { cookie: admin.cookie };
    const create = (key: string, value: unknown) =>
      app.inject({
        method: "POST",
        url: "/admin/settings/",
        headers,
        payload: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "NUMBER", value },
      });
    const patch = (key: string, value: unknown) =>
      app.inject({ method: "PATCH", url: `/admin/settings/${key}`, headers, payload: { value } });
    const expectRefused = (res: Awaited<ReturnType<typeof create>>, saying: string) => {
      const envelope = expectError(res, 422, "VALIDATION_FAILED");
      expect(envelope.key).toBe("settings.value_out_of_bounds");
      expect(res.body).toContain(saying);
    };
    expect(min).toBe(8);

    // At creation: no row is made.
    for (const value of [min - 1, 1, 0, -3, max + 1, 100000, 9.5]) {
      expectRefused(await create(AUTH_PASSWORD_MIN_LENGTH_KEY, value), `from ${min} to ${max}`);
    }
    expect(await stored(AUTH_PASSWORD_MIN_LENGTH_KEY)).toBe("no row");

    // The other direction: the floor itself, and anything up to the ceiling.
    expect((await create(AUTH_PASSWORD_MIN_LENGTH_KEY, min)).statusCode).toBe(201);
    expect((await patch(AUTH_PASSWORD_MIN_LENGTH_KEY, 12)).statusCode).toBe(200);
    expect((await patch(AUTH_PASSWORD_MIN_LENGTH_KEY, max)).statusCode).toBe(200);
    expect((await patch(AUTH_PASSWORD_MIN_LENGTH_KEY, 12)).statusCode).toBe(200);

    // At an edit: the saved value stands.
    expectRefused(await patch(AUTH_PASSWORD_MIN_LENGTH_KEY, min - 1), `from ${min} to ${max}`);
    expectRefused(await patch(AUTH_PASSWORD_MIN_LENGTH_KEY, max + 1), `from ${min} to ${max}`);
    expect(await stored(AUTH_PASSWORD_MIN_LENGTH_KEY)).toBe(12);
    expect((await resolvePasswordPolicy()).minLength).toBe(12);

    // Held to the maximum beside it, from either side: a minimum above the
    // maximum is a policy no password satisfies.
    expectRefused(await create(AUTH_PASSWORD_MAX_LENGTH_KEY, 11), "must not be shorter than");
    expect(await stored(AUTH_PASSWORD_MAX_LENGTH_KEY)).toBe("no row");
    expect((await create(AUTH_PASSWORD_MAX_LENGTH_KEY, 20)).statusCode).toBe(201);
    expectRefused(await patch(AUTH_PASSWORD_MIN_LENGTH_KEY, 21), "must not be longer than");
    expect((await patch(AUTH_PASSWORD_MIN_LENGTH_KEY, 20)).statusCode).toBe(200);
    expect(await stored(AUTH_PASSWORD_MIN_LENGTH_KEY)).toBe(20);
  });

  it("a row that holds less than eight by another route is read as eight: by the policy, for an operator's password as for a customer's, and by GET /auth/config", async () => {
    for (const held of [3, 0, -1, "5", null]) {
      await setPolicy(AUTH_PASSWORD_MIN_LENGTH_KEY, "NUMBER", held);
      expect((await resolvePasswordPolicy()).minLength, String(held)).toBe(8);
    }
    await setPolicy(AUTH_PASSWORD_MIN_LENGTH_KEY, "NUMBER", 3);
    const descriptor = await app.inject({ method: "GET", url: "/auth/config" });
    expect(descriptor.json().passwordPolicy.minLength).toBe(8);

    // Seven characters nobody has published: refused for anybody.
    const seven = "kx7-qvz";
    const customer = await asUser(app);
    const operator = await asAdmin(app);
    for (const id of [customer.id, operator.id]) {
      await expect(acceptPassword(seven, id)).rejects.toMatchObject({
        messageKey: "auth.password_too_short",
      });
      await expect(acceptPassword(`${seven}w`, id)).resolves.toBeTruthy();
    }

    // The other direction: a row that holds more is read as what it holds.
    await setPolicy(AUTH_PASSWORD_MIN_LENGTH_KEY, "NUMBER", 11);
    expect((await resolvePasswordPolicy()).minLength).toBe(11);
    expect(
      (await app.inject({ method: "GET", url: "/auth/config" })).json().passwordPolicy.minLength,
    ).toBe(11);
  });
});
