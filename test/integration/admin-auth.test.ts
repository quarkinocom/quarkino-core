import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { hashPassword } = await import("../../src/utils/password.js");

const ADMIN_PASSWORD = "super-secret-admin-pass";

describe("admin auth", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  async function createAdmin(email = "admin@example.com", password = ADMIN_PASSWORD) {
    const __u = await prisma.user.create({
      data: {
        email,
        role: "ADMIN",
        passwordHash: await hashPassword(password),
        emailVerifiedAt: new Date(),
      },
    });
    await giveSystemRole(__u.id, "super_admin");
    return __u;
  }

  function adminCookie(userId: string) {
    return `access_token=${app.jwt.sign({ userId })}`;
  }

  describe("POST /admin/auth/login", () => {
    it("logs in a valid admin and sets the auth cookies", async () => {
      await createAdmin();
      const res = await app.inject({
        method: "POST",
        url: "/admin/auth/login",
        payload: { email: "admin@example.com", password: ADMIN_PASSWORD },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().admin).toMatchObject({ email: "admin@example.com", role: "ADMIN" });
      const cookieNames = res.cookies.map((c) => c.name);
      expect(cookieNames).toContain("access_token");
      expect(cookieNames).toContain("refresh_token");
    });

    it("rejects a wrong password with a generic 401", async () => {
      await createAdmin();
      const res = await app.inject({
        method: "POST",
        url: "/admin/auth/login",
        payload: { email: "admin@example.com", password: "wrong" },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.message).toMatch(/invalid email or password/i);
    });

    it("rejects an unknown email with the same generic 401", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/admin/auth/login",
        payload: { email: "nobody@example.com", password: ADMIN_PASSWORD },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.message).toMatch(/invalid email or password/i);
    });

    it("refuses a non-admin (customer) account even with the right password", async () => {
      await prisma.user.create({
        data: {
          email: "customer@example.com",
          role: "CUSTOMER",
          passwordHash: await hashPassword(ADMIN_PASSWORD),
        },
      });
      const res = await app.inject({
        method: "POST",
        url: "/admin/auth/login",
        payload: { email: "customer@example.com", password: ADMIN_PASSWORD },
      });
      expect(res.statusCode).toBe(401);
    });

    it("refuses a disabled admin", async () => {
      const admin = await createAdmin();
      await prisma.user.update({ where: { id: admin.id }, data: { status: "DISABLED" } });
      const res = await app.inject({
        method: "POST",
        url: "/admin/auth/login",
        payload: { email: "admin@example.com", password: ADMIN_PASSWORD },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe("authenticateAdmin guard (GET /admin/auth/me)", () => {
    it("401s without a token", async () => {
      const res = await app.inject({ method: "GET", url: "/admin/auth/me" });
      expect(res.statusCode).toBe(401);
    });

    it("403s for a valid customer token (not an admin)", async () => {
      const customer = await prisma.user.create({ data: { email: "c@example.com" } });
      const res = await app.inject({
        method: "GET",
        url: "/admin/auth/me",
        headers: { cookie: adminCookie(customer.id) },
      });
      expect(res.statusCode).toBe(403);
    });

    it("403s once an admin is demoted, on the next request (DB re-check)", async () => {
      const admin = await createAdmin();
      const cookie = adminCookie(admin.id);
      expect(
        (await app.inject({ method: "GET", url: "/admin/auth/me", headers: { cookie } }))
          .statusCode,
      ).toBe(200);

      await prisma.user.update({ where: { id: admin.id }, data: { role: "CUSTOMER" } });
      const after = await app.inject({ method: "GET", url: "/admin/auth/me", headers: { cookie } });
      expect(after.statusCode).toBe(403);
    });

    it("returns the admin profile for a valid admin token", async () => {
      const admin = await createAdmin();
      const res = await app.inject({
        method: "GET",
        url: "/admin/auth/me",
        headers: { cookie: adminCookie(admin.id) },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().admin).toMatchObject({ email: "admin@example.com", role: "ADMIN" });
    });
  });

  describe("PATCH /admin/auth/me", () => {
    it("asks for the admin email change, which the new address confirms (F-004)", async () => {
      const admin = await createAdmin();
      const res = await app.inject({
        method: "PATCH",
        url: "/admin/auth/me",
        headers: { cookie: adminCookie(admin.id) },
        // #804: the login email is a credential — the current password proves
        // the caller is the account holder and not a borrowed cookie.
        payload: { email: "new-admin@example.com", currentPassword: ADMIN_PASSWORD },
      });
      expect(res.statusCode).toBe(200);
      // Two phases: the login stays where it is until the new address follows
      // the link it is sent.
      expect(res.json().admin).toMatchObject({
        email: admin.email,
        pendingEmail: "new-admin@example.com",
      });
    });

    it("rejects an email already used by another account", async () => {
      await prisma.user.create({ data: { email: "taken@example.com" } });
      const admin = await createAdmin();
      const res = await app.inject({
        method: "PATCH",
        url: "/admin/auth/me",
        headers: { cookie: adminCookie(admin.id) },
        payload: { email: "taken@example.com", currentPassword: ADMIN_PASSWORD },
      });
      // #977's census: a taken key is a 409, the answer `PATCH /admin/users/{id}`
      // has always given for this same message key.
      expect(res.statusCode).toBe(409);
      expect(res.json().error.message).toMatch(/already in use/i);
    });

    it("requires the current password to set a new one", async () => {
      const admin = await createAdmin();
      const res = await app.inject({
        method: "PATCH",
        url: "/admin/auth/me",
        headers: { cookie: adminCookie(admin.id) },
        payload: { newPassword: "brand-new-passphrase", currentPassword: "wrong-current" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.message).toMatch(/current password is incorrect/i);
    });

    it("rejects a newPassword without currentPassword (schema)", async () => {
      const admin = await createAdmin();
      const res = await app.inject({
        method: "PATCH",
        url: "/admin/auth/me",
        headers: { cookie: adminCookie(admin.id) },
        payload: { newPassword: "brand-new-passphrase" },
      });
      expect(res.statusCode).toBe(400);
    });

    it("changes the password when the current one is correct, and the new one then works", async () => {
      const admin = await createAdmin();
      const patch = await app.inject({
        method: "PATCH",
        url: "/admin/auth/me",
        headers: { cookie: adminCookie(admin.id) },
        payload: { newPassword: "a-brand-new-passphrase", currentPassword: ADMIN_PASSWORD },
      });
      expect(patch.statusCode).toBe(200);

      const relogin = await app.inject({
        method: "POST",
        url: "/admin/auth/login",
        payload: { email: "admin@example.com", password: "a-brand-new-passphrase" },
      });
      expect(relogin.statusCode).toBe(200);
    });
  });

  describe("POST /admin/auth/logout", () => {
    it("clears the auth cookies", async () => {
      await createAdmin();
      const login = await app.inject({
        method: "POST",
        url: "/admin/auth/login",
        payload: { email: "admin@example.com", password: ADMIN_PASSWORD },
      });
      const refresh = login.cookies.find((c) => c.name === "refresh_token")!.value;

      const res = await app.inject({
        method: "POST",
        url: "/admin/auth/logout",
        headers: { cookie: `refresh_token=${refresh}` },
      });
      expect(res.statusCode).toBe(200);
      const cleared = res.cookies.filter((c) => c.value === "");
      expect(cleared.map((c) => c.name)).toEqual(
        expect.arrayContaining(["access_token", "refresh_token"]),
      );
    });
  });
});
