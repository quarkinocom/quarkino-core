import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /admin/auth/login  (tier 4, admin path).
 * Scenarios: docs/endpoints/scenarios/auth/POST_admin_auth_login.md
 * Depends on: an existing ADMIN user (created in-test).
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { hashPassword } = await import("../../../src/utils/password.js");

const PASSWORD = "super-secret-admin-pass";

describe("POST /admin/auth/login", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.24.0.${++ipCounter}`;
  const cookie = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  async function createAdmin(email = "admin@x.com") {
    const __u = await prisma.user.create({
      data: {
        email,
        role: "ADMIN",
        passwordHash: await hashPassword(PASSWORD),
        emailVerifiedAt: new Date(),
      },
    });
    await giveSystemRole(__u.id, "super_admin");
    return __u;
  }

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("S1 200 round-trip — valid creds set cookies and the session reads GET /admin/auth/me", async () => {
    await createAdmin();
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "admin@x.com", password: PASSWORD },
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().admin).toMatchObject({ email: "admin@x.com", role: "ADMIN" });
    const access = cookie(res, "access_token");
    expect(access).toBeTruthy();
    expect(cookie(res, "refresh_token")).toBeTruthy();

    const me = await app.inject({
      method: "GET",
      url: "/admin/auth/me",
      headers: { cookie: `access_token=${access}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().admin).toMatchObject({ email: "admin@x.com", role: "ADMIN" });
  });

  it("S2 401 — a wrong password is a generic 401 (no enumeration)", async () => {
    await createAdmin();
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "admin@x.com", password: "wrong" },
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(401);
    expect(cookie(res, "access_token")).toBeFalsy();
  });

  it("S3 401 — an unknown email gets the same generic 401", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "ghost@x.com", password: PASSWORD },
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(401);
  });

  it("S4 400 — a missing password → REQUEST_VALIDATION field detail", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "admin@x.com" },
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("REQUEST_VALIDATION");
    expect(res.json().error.details.fields).toBeTruthy();
  });

  it("S5 403 — a non-admin (CUSTOMER) with a valid password cannot use the admin login", async () => {
    await prisma.user.create({
      data: {
        email: "cust@x.com",
        role: "CUSTOMER",
        passwordHash: await hashPassword(PASSWORD),
        emailVerifiedAt: new Date(),
      },
    });
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "cust@x.com", password: PASSWORD },
      remoteAddress: ip(),
    });
    expect([401, 403]).toContain(res.statusCode); // must not issue an admin session
    expect(cookie(res, "access_token")).toBeFalsy();
  });

  // --- M30 T30.52 (#621) ---------------------------------------------------

  it("🔴 S6 — the RESPONSE hides which failure it was; the LoginAttempt row records it", async () => {
    // AC 2, and the two halves pull in opposite directions on purpose. A caller
    // must not be able to tell an unknown address from a wrong password, or the
    // endpoint is an admin-account oracle. An operator reading the security log
    // must be able to tell, or "somebody tried to get in" is unactionable.
    await createAdmin("known@x.com");

    const wrongPassword = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "known@x.com", password: "not-the-password" },
      remoteAddress: ip(),
    });
    const unknownAccount = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "nobody@x.com", password: PASSWORD },
      remoteAddress: ip(),
    });

    expect(wrongPassword.statusCode).toBe(unknownAccount.statusCode);
    expect(wrongPassword.json()).toEqual(unknownAccount.json());

    const rows = await prisma.loginAttempt.findMany({
      where: { context: "admin" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((r) => [r.email, r.success, r.failureReason])).toEqual([
      ["known@x.com", false, "bad_password"],
      ["nobody@x.com", false, "unknown_account"],
    ]);
  });

  it("S7 — a SUCCESSFUL sign-in is recorded too, not only the failures", async () => {
    // A log that records only failures cannot answer "was this session ever
    // used from that address", which is the question an incident asks first.
    const admin = await createAdmin("logged@x.com");

    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "logged@x.com", password: PASSWORD },
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(200);

    const rows = await prisma.loginAttempt.findMany({ where: { userId: admin.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      success: true,
      method: "password",
      context: "admin",
      failureReason: null,
    });
  });

  it("🔴 S8 — an admin deactivated mid-session is refused on the NEXT request", async () => {
    // AC 3 (M4 T4.12). The alternative is riding a valid cookie to expiry, so
    // revoking an operator's access would take effect whenever their token
    // happened to run out. `authenticateAdmin` re-reads the row every request.
    const admin = await createAdmin("soon-gone@x.com");
    const login = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "soon-gone@x.com", password: PASSWORD },
      remoteAddress: ip(),
    });
    const cookies = login.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    expect(
      (await app.inject({ method: "GET", url: "/admin/me", headers: { cookie: cookies } }))
        .statusCode,
    ).toBe(200);

    await prisma.user.update({ where: { id: admin.id }, data: { status: "DISABLED" } });

    const after = await app.inject({
      method: "GET",
      url: "/admin/me",
      headers: { cookie: cookies },
    });
    expect(after.statusCode).toBe(403);
  });

  it("🔴 S9 — the route carries its own 10-per-10-minutes ceiling", async () => {
    // AC 2's rate-limit half, read from the header rather than by spending the
    // budget: the limiter's state is not reset between tests the way the
    // database is, so exhausting it here would starve every scenario after it.
    // `x-ratelimit-limit` is the per-ROUTE number, so a 10 also proves the
    // bespoke config applies rather than the deployment ceiling.
    await createAdmin("limited@x.com");
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "limited@x.com", password: PASSWORD },
      remoteAddress: ip(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers["x-ratelimit-limit"]).toBe("10");
  });
});
