import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — re-authentication and what the account can read about itself.
 *   POST /me/security/step-up        → docs/endpoints/scenarios/account-security/POST_me_security_step-up.md
 *   GET  /me/security/login-history  → docs/endpoints/scenarios/account-security/GET_me_security_login-history.md
 *   GET  /me/security/activity       → docs/endpoints/scenarios/account-security/GET_me_security_activity.md
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { generateTotp, generateTotpSecret } = await import("../../../src/lib/security/totp.js");
const { generateRecoveryCodes } = await import("../../../src/lib/security/recovery-codes.js");
const { hashPassword } = await import("../../../src/utils/password.js");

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

const PASSWORD = "a-perfectly-good-passphrase";

async function attempt(userId: string, email: string, over: Record<string, unknown> = {}) {
  return prisma.loginAttempt.create({
    data: {
      email,
      userId,
      success: true,
      failureReason: null,
      method: "otp",
      context: "customer",
      ipAddress: "10.5.5.5",
      userAgent: "Firefox/1",
      ...over,
    },
  });
}

describe("POST /me/security/step-up — re-authenticate for a sensitive action", () => {
  async function totpUser() {
    const user = await asUser(app);
    const secret = generateTotpSecret();
    await prisma.user.update({
      where: { id: user.id },
      data: { twoFactorEnabledAt: new Date(), twoFactorSecret: encryptSecret(secret) },
    });
    return { user, secret };
  }

  const stepUp = (cookie: string | undefined, payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/me/security/step-up",
      payload,
      ...(cookie ? { headers: { cookie } } : {}),
    });

  it("S1 200 round-trip — a live TOTP mints the step-up cookie", async () => {
    const { user, secret } = await totpUser();
    const res = await stepUp(user.cookie, { code: generateTotp(secret) });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ steppedUp: true });
    // The proof is the cookie, not the body — the guard reads the cookie.
    const cookie = res.cookies.find((c) => c.name === "step_up");
    expect(cookie?.value, "a step-up that set no cookie proves nothing").toBeTruthy();
  });

  it("S2 200 — a DIFFERENT input: a recovery code also steps up, and is consumed", async () => {
    const { user } = await totpUser();
    const { plain, hashes } = generateRecoveryCodes();
    await prisma.recoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId: user.id, codeHash })),
    });

    expect((await stepUp(user.cookie, { code: plain[0]! })).statusCode).toBe(200);
    // Single-use: spending it here must spend it everywhere.
    expect(
      await prisma.recoveryCode.count({ where: { userId: user.id, usedAt: null } }),
      "a recovery code spent on step-up is gone",
    ).toBe(hashes.length - 1);
    expectError(await stepUp(user.cookie, { code: plain[0]! }), 400);
  });

  it("S3 400 🔴 — for a 2FA account the password is never sufficient", async () => {
    // The whole point of step-up on a 2FA account: the session already proves
    // the password was right once. Only the second factor is fresh evidence.
    const { user } = await totpUser();
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(PASSWORD) },
    });

    const res = await stepUp(user.cookie, { password: PASSWORD });
    expectError(res, 400);
    expect(res.cookies.find((c) => c.name === "step_up")?.value).toBeFalsy();
  });

  it("S4 400 — a wrong code is refused and recorded as a failed attempt", async () => {
    const { user } = await totpUser();
    expectError(await stepUp(user.cookie, { code: "000000" }), 400);
    const row = await prisma.loginAttempt.findFirstOrThrow({ where: { userId: user.id } });
    expect(row).toMatchObject({ success: false, failureReason: "twofa_failed", method: "totp" });
  });

  it("S5 200 — a non-2FA account with a password steps up with it", async () => {
    const user = await asUser(app);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(PASSWORD) },
    });
    expect((await stepUp(user.cookie, { password: PASSWORD })).statusCode).toBe(200);
  });

  it("S6 400 — a wrong password is recorded under its own reason", async () => {
    const user = await asUser(app);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(PASSWORD) },
    });
    expectError(await stepUp(user.cookie, { password: "nope" }), 400);
    const row = await prisma.loginAttempt.findFirstOrThrow({ where: { userId: user.id } });
    expect(row).toMatchObject({ failureReason: "bad_password", method: "password" });
  });

  it("S7 401 — no credentials", async () => {
    expectError(await stepUp(undefined, {}), 401, "UNAUTHORIZED");
  });

  it("S8 🔴 400 — one account's factor cannot step another one up", async () => {
    const alice = await asUser(app);
    const bob = await totpUser();
    // Bob's live TOTP, presented on Alice's session. The secret is read from the
    // session's own row, so Bob's code is meaningless here.
    expectError(await stepUp(alice.cookie, { code: generateTotp(bob.secret) }), 400);
  });

  it("S9 200 — the body carries no credential material", async () => {
    const { user, secret } = await totpUser();
    expectNoPii((await stepUp(user.cookie, { code: generateTotp(secret) })).json());
  });
});

describe("POST /me/security/step-up — F-275: the refusal names what the account lacks", () => {
  const stepUp = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/me/security/step-up",
      payload,
      headers: { cookie },
    });

  it("🔴 F-275: an account with no password and no second step is not told its password is wrong", async () => {
    const user = await asUser(app);
    const res = await stepUp(user.cookie, { password: "anything-at-all" });

    expect(expectError(res, 400).key).toBe("security.step_up_nothing_to_prove");
    // Nothing was guessed, so nothing is counted against the account.
    expect(await prisma.loginAttempt.count({ where: { userId: user.id } })).toBe(0);
  });

  it("🔴 F-275: a passkey-only account is told to use a recovery code, not that its code is invalid, and a recovery code works", async () => {
    const user = await asUser(app);
    await prisma.webAuthnCredential.create({
      data: {
        userId: user.id,
        credentialId: "cred-only",
        publicKey: Buffer.from([1]).toString("base64"),
      },
    });
    const { plain, hashes } = generateRecoveryCodes();
    await prisma.recoveryCode.createMany({
      data: hashes.map((codeHash) => ({ userId: user.id, codeHash })),
    });

    const refused = await stepUp(user.cookie, { code: "000000" });
    expect(expectError(refused, 400).key).toBe("security.step_up_passkey_only");
    const row = await prisma.loginAttempt.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.failureReason).toBe("twofa_failed");

    expect((await stepUp(user.cookie, { code: plain[0]! })).statusCode).toBe(200);
  });
});

describe("GET /me/security/login-history — the caller's own sign-in attempts", () => {
  const history = (cookie?: string, query = "") =>
    app.inject({
      method: "GET",
      url: `/me/security/login-history${query}`,
      ...(cookie ? { headers: { cookie } } : {}),
    });

  it("S1 200 — successes and failures both appear, with IP and user agent (AC4)", async () => {
    const user = await asUser(app);
    await attempt(user.id, user.email);
    await attempt(user.id, user.email, {
      success: false,
      failureReason: "bad_password",
      method: "password",
    });

    const body = (await history(user.cookie)).json() as {
      items: { success: boolean; ipAddress: string | null; userAgent: string | null }[];
      total: number;
    };
    expect(body.total).toBe(2);
    expect(new Set(body.items.map((i) => i.success))).toEqual(new Set([true, false]));
    // IP and user agent are the point: they are how a person recognises an
    // attempt as theirs or not.
    expect(body.items.every((i) => i.ipAddress === "10.5.5.5")).toBe(true);
    expect(body.items.every((i) => i.userAgent === "Firefox/1")).toBe(true);
  });

  it("S2 200 — a DIFFERENT input: filtered to failures only", async () => {
    const user = await asUser(app);
    await attempt(user.id, user.email);
    await attempt(user.id, user.email, { success: false, failureReason: "bad_password" });

    const body = (await history(user.cookie, "?success=false")).json() as {
      items: { success: boolean }[];
      total: number;
    };
    expect(body.total).toBe(1);
    expect(body.items.every((i) => i.success === false)).toBe(true);
  });

  it("S3 200 — pagination bounds, and the empty set", async () => {
    const user = await asUser(app);
    await attempt(user.id, user.email);
    await attempt(user.id, user.email);

    const page2 = (await history(user.cookie, "?page=2&pageSize=1")).json() as {
      items: unknown[];
      page: number;
      total: number;
    };
    expect(page2).toMatchObject({ page: 2, total: 2 });
    expect(page2.items).toHaveLength(1);

    const empty = (await history((await asUser(app)).cookie)).json() as {
      items: unknown[];
      total: number;
    };
    expect(empty).toMatchObject({ items: [], total: 0 });
  });

  it("S4 401 — no credentials", async () => {
    expectError(await history(undefined), 401, "UNAUTHORIZED");
  });

  it("S5 🔴 200 — another account's attempts are never returned (AC4)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await attempt(alice.id, alice.email, { ipAddress: "10.1.1.1" });
    await attempt(bob.id, bob.email, { ipAddress: "10.2.2.2" });

    const body = (await history(alice.cookie)).json() as {
      items: { ipAddress: string }[];
      total: number;
    };
    expect(body.total).toBe(1);
    expect(body.items.map((i) => i.ipAddress)).toEqual(["10.1.1.1"]);
    expect(JSON.stringify(body)).not.toContain(bob.email);
  });

  it("S6 200 — the body carries no credential material", async () => {
    const user = await asUser(app);
    await attempt(user.id, user.email);
    expectNoPii((await history(user.cookie)).json());
  });
});

describe("GET /me/security/activity — one feed of everything that happened", () => {
  const activity = (cookie?: string, query = "") =>
    app.inject({
      method: "GET",
      url: `/me/security/activity${query}`,
      ...(cookie ? { headers: { cookie } } : {}),
    });

  it("S1 200 — sign-ins appear in the feed with localised labels", async () => {
    const user = await asUser(app);
    await attempt(user.id, user.email);

    const res = await activity(user.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: { label?: string }[]; total: number };
    expect(body.total).toBeGreaterThan(0);
    expect(body.items.every((i) => typeof i.label === "string" && i.label.length > 0)).toBe(true);
  });

  it("S2 200 — a DIFFERENT input: an empty account has an empty feed, not an error", async () => {
    const user = await asUser(app);
    expect((await activity(user.cookie)).json()).toMatchObject({ items: [], total: 0 });
  });

  it("S3 200 — pagination bounds", async () => {
    const user = await asUser(app);
    await attempt(user.id, user.email);
    await attempt(user.id, user.email);
    const page2 = (await activity(user.cookie, "?page=2&pageSize=1")).json() as { page: number };
    expect(page2.page).toBe(2);
  });

  it("S4 401 — no credentials", async () => {
    expectError(await activity(undefined), 401, "UNAUTHORIZED");
  });

  it("S5 🔴 200 — the feed carries NO email address, not even the caller's own", async () => {
    // M34 T34.3a states this explicitly, and it is the kind of rule a later
    // field addition breaks silently. Asserted over the serialised body rather
    // than key by key, because the failure would be a NEW key.
    const user = await asUser(app);
    await attempt(user.id, user.email);

    const res = await activity(user.cookie);
    expect(res.body, "the activity feed must carry no address at all").not.toContain(user.email);
  });

  it("S6 🔴 200 — another account's activity never appears", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await attempt(alice.id, alice.email, { ipAddress: "10.1.1.1" });
    await attempt(bob.id, bob.email, { ipAddress: "10.2.2.2" });

    const res = await activity(alice.cookie);
    expect(res.body).not.toContain("10.2.2.2");
    expect(res.body).not.toContain(bob.email);
  });

  it("S7 200 — the body carries no credential material", async () => {
    const user = await asUser(app);
    await attempt(user.id, user.email);
    expectNoPii((await activity(user.cookie)).json());
  });
});
