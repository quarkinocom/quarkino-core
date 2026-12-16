import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A password somebody else set is changed at its first use (M71 IDEA-71.1, #1184).
 *
 * ASVS 5.0 6.4.1, a Level 1 requirement: system-generated initial passwords
 * "expire … after they are initially used. These initial secrets must not be
 * permitted to become the long term password." Bootstrap prints a generated
 * password where others may read it, and a promoter chooses one for somebody
 * else. Either signs in once, and that session may only read its own account
 * and change the password. Every other admin route answers 403
 * `PASSWORD_CHANGE_REQUIRED`, which the panel routes to the change screen.
 */

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, giveSystemRole } = await import("../../helpers/actors.js");
const { hashPassword, verifyPassword } = await import("../../../src/utils/password.js");
const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");

const INITIAL = "an-initial-password-somebody-else-chose-1";
const CHOSEN = "a-password-the-holder-chose-for-themself-2";

let app: FastifyInstance;
let ipCounter = 0;
const ip = () => `10.71.1.${++ipCounter}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

/** An administrator whose password somebody else set. */
async function initialAdmin(email = "initial@example.test") {
  const user = await prisma.user.create({
    data: {
      email,
      role: "ADMIN",
      passwordHash: await hashPassword(INITIAL),
      passwordChangedAt: new Date(),
      passwordChangeRequired: true,
      emailVerifiedAt: new Date(),
    },
  });
  await giveSystemRole(user.id, "super_admin");
  return user;
}

/** Sign in with a password, and return the session's cookie header. */
async function signIn(email: string, password: string) {
  const res = await app.inject({
    method: "POST",
    url: "/admin/auth/login",
    payload: { email, password },
    remoteAddress: ip(),
  });
  const cookie = res.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  return { res, cookie };
}

const call = (method: "GET" | "PATCH" | "POST", url: string, cookie: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

describe("a session signed in with a password somebody else set", () => {
  it("S1 200 — signs in, and the profile says the password must change", async () => {
    const user = await initialAdmin();
    const { res } = await signIn(user.email!, INITIAL);
    expect(res.statusCode).toBe(200);
    expect(res.json().admin).toMatchObject({ email: user.email, passwordChangeRequired: true });
  });

  it("S2 403 — every other admin route refuses it, reads and writes alike", async () => {
    const user = await initialAdmin();
    const { cookie } = await signIn(user.email!, INITIAL);
    for (const [method, url, payload] of [
      ["GET", "/admin/me", undefined],
      ["GET", "/admin/users", undefined],
      ["POST", "/admin/menus", { name: "Header", slug: "header" }],
    ] as const) {
      const res = await call(method, url, cookie, payload);
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.json().error.code).toBe("PASSWORD_CHANGE_REQUIRED");
    }
    // Nothing was written by the refused mutation.
    expect(await prisma.menu.count()).toBe(0);
  });

  it("S3 200 — it may read its own account", async () => {
    const user = await initialAdmin();
    const { cookie } = await signIn(user.email!, INITIAL);
    const me = await call("GET", "/admin/auth/me", cookie);
    expect(me.statusCode).toBe(200);
    expect(me.json().admin.passwordChangeRequired).toBe(true);
  });

  it("S4 422 — the password it holds is not a new one, and nothing changes", async () => {
    const user = await initialAdmin();
    const { cookie } = await signIn(user.email!, INITIAL);
    const res = await call("PATCH", "/admin/auth/me", cookie, {
      currentPassword: INITIAL,
      newPassword: INITIAL,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields).toEqual({ password: expect.any(String) });
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.passwordChangeRequired).toBe(true);
    expect(await verifyPassword(after.passwordHash!, INITIAL)).toBe(true);
  });

  it("S5 200 — changing it lifts the restriction for this same session", async () => {
    const user = await initialAdmin();
    const { cookie } = await signIn(user.email!, INITIAL);
    const changed = await call("PATCH", "/admin/auth/me", cookie, {
      currentPassword: INITIAL,
      newPassword: CHOSEN,
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().admin.passwordChangeRequired).toBe(false);
    expect((await call("GET", "/admin/me", cookie)).statusCode).toBe(200);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.passwordChangeRequired).toBe(false);
    // And the old one no longer signs in at all.
    expect((await signIn(user.email!, INITIAL)).res.statusCode).toBe(401);
    expect((await signIn(user.email!, CHOSEN)).res.statusCode).toBe(200);
  });

  it("S6 200 — a reset the holder completes lifts it too", async () => {
    const user = await initialAdmin();
    const token = "a-reset-token-for-the-holder";
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordResetTokenHash: hashOpaqueToken(token),
        passwordResetExpiresAt: new Date(Date.now() + 10 * 60_000),
        passwordResetRequestedAt: new Date(),
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/password-reset/complete",
      payload: { token, password: CHOSEN },
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(200);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.passwordChangeRequired).toBe(false);
    expect((await signIn(user.email!, CHOSEN)).res.json().admin.passwordChangeRequired).toBe(false);
  });
});

describe("a promoted account", () => {
  it("S7 — signs in with the promoter's password once, and must then choose its own", async () => {
    const promoter = await asAdmin(app);
    const customer = await prisma.user.create({
      data: { email: "promoted@example.test", role: "CUSTOMER", emailVerifiedAt: new Date() },
    });
    const promoted = await call("PATCH", `/admin/users/${customer.id}/role`, promoter.cookie, {
      role: "ADMIN",
      password: INITIAL,
    });
    expect(promoted.statusCode).toBe(200);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: customer.id } })).passwordChangeRequired,
    ).toBe(true);

    await giveSystemRole(customer.id, "editor");
    const { res, cookie } = await signIn(customer.email!, INITIAL);
    expect(res.json().admin.passwordChangeRequired).toBe(true);
    expect((await call("GET", "/admin/me", cookie)).json().error.code).toBe(
      "PASSWORD_CHANGE_REQUIRED",
    );
  });

  it("S8 — an administrator whose password is their own is never restricted", async () => {
    const admin = await asAdmin(app);
    expect((await call("GET", "/admin/me", admin.cookie)).statusCode).toBe(200);
  });
});
