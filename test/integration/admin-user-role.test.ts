import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T4.14 — admin role management (promote CUSTOMER→ADMIN with a password;
// demote ADMIN→CUSTOMER with self- and last-admin guards).

describe("admin role management (T4.14)", () => {
  let app: FastifyInstance;
  let adminId: string;
  let adminCookie: string;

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
    const admin = await prisma.user.create({
      data: { email: "admin@x.com", role: "ADMIN", passwordHash: "x" },
    });
    await giveSystemRole(admin.id, "super_admin");
    adminId = admin.id;
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });

  it("guards the endpoint: 401 without a token, 403 for a customer", async () => {
    const c = await prisma.user.create({ data: { email: "c@x.com" } });
    const cCookie = `access_token=${app.jwt.sign({ userId: c.id })}`;
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/admin/users/${c.id}/role`,
          payload: { role: "ADMIN", password: "supersecret" },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/admin/users/${c.id}/role`,
          headers: { cookie: cCookie },
          payload: { role: "ADMIN", password: "supersecret" },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("promotes a customer with a password → ADMIN, and they can log in", async () => {
    const c = await prisma.user.create({
      data: { email: "future-admin@x.com", emailVerifiedAt: new Date() },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${c.id}/role`,
      headers: H(),
      payload: { role: "ADMIN", password: "a-strong-passphrase" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().user.role).toBe("ADMIN");
    expect(JSON.stringify(res.json())).not.toContain("passwordHash");

    const row = await prisma.user.findUnique({ where: { id: c.id } });
    expect(row?.role).toBe("ADMIN");
    expect(row?.passwordHash).toBeTruthy();
    expect(row?.passwordHash).not.toBe("a-strong-passphrase"); // hashed, not plaintext

    const login = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      payload: { email: "future-admin@x.com", password: "a-strong-passphrase" },
    });
    expect(login.statusCode).toBe(200);
  });

  it("rejects promotion without a password (400)", async () => {
    const c = await prisma.user.create({ data: { email: "np@x.com" } });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${c.id}/role`,
      headers: H(),
      payload: { role: "ADMIN" },
    });
    expect(res.statusCode).toBe(400);
    const row = await prisma.user.findUnique({ where: { id: c.id } });
    expect(row?.role).toBe("CUSTOMER");
  });

  it("demotes an admin → CUSTOMER and clears their password", async () => {
    const other = await prisma.user.create({
      data: { email: "second-admin@x.com", role: "ADMIN", passwordHash: "y" },
    });
    // #817: demotion now requires the actor to OUTRANK every role the target
    // holds, the same rule the grant surface applies when a role is removed.
    // This fixture's acting admin is a super-admin, so the target is given the
    // role below it rather than a peer's.
    await giveSystemRole(other.id, "editor");

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${other.id}/role`,
      headers: H(),
      payload: { role: "CUSTOMER" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().user.role).toBe("CUSTOMER");
    const row = await prisma.user.findUnique({ where: { id: other.id } });
    expect(row?.role).toBe("CUSTOMER");
    expect(row?.passwordHash).toBeNull();
  });

  it("refuses to demote your own account (409)", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${adminId}/role`,
      headers: H(),
      payload: { role: "CUSTOMER" },
    });
    expect(res.statusCode).toBe(409);
    const row = await prisma.user.findUnique({ where: { id: adminId } });
    expect(row?.role).toBe("ADMIN");
  });

  // NOTE: the "last active admin" guard is only reachable via a self-demote at
  // the API layer (any other admin acting means ≥2 active admins exist, so the
  // target isn't the last) — and self-demote is already blocked with 409 above.
  // The guard itself is verified at the repository level in admin-user-repo.test.ts.

  it("returns 404 for an unknown user", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/ckunknown0000000000000000/role`,
      headers: H(),
      payload: { role: "ADMIN", password: "a-strong-passphrase" },
    });
    expect(res.statusCode).toBe(404);
  });
});
