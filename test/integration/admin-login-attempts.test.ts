import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { hashPassword } = await import("../../src/utils/password.js");

describe("M20 T20.2 — login-attempt recording + admin log API", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const superAdmin = await prisma.user.create({
      data: {
        email: "admin@x.com",
        role: "ADMIN",
        passwordHash: await hashPassword("correct horse battery"),
      },
    });
    await giveSystemRole(superAdmin.id, "super_admin");
    const editor = await prisma.user.create({
      data: { email: "editor@x.com", role: "ADMIN" },
    });
    await giveSystemRole(editor.id, "editor");
  });

  const login = (email: string, password: string) =>
    app.inject({ method: "POST", url: "/admin/auth/login", payload: { email, password } });

  it("records success, bad-password, and unknown-account outcomes", async () => {
    await login("admin@x.com", "correct horse battery"); // success
    await login("admin@x.com", "wrong"); // bad_password
    await login("ghost@x.com", "whatever"); // unknown_account

    const rows = await prisma.loginAttempt.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      email: "admin@x.com",
      success: true,
      method: "password",
      context: "admin",
    });
    expect(rows[1]).toMatchObject({
      email: "admin@x.com",
      success: false,
      failureReason: "bad_password",
    });
    expect(rows[2]).toMatchObject({
      email: "ghost@x.com",
      success: false,
      failureReason: "unknown_account",
    });
    expect(rows[2]?.userId).toBeNull();
  });

  it("keeps the bad-password and unknown-account responses identical (no enumeration)", async () => {
    const bad = await login("admin@x.com", "wrong");
    const unknown = await login("ghost@x.com", "wrong");
    expect(bad.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(bad.json()).toEqual(unknown.json());
  });

  it("exposes the log to audit:read only, paginated + filterable", async () => {
    await login("admin@x.com", "correct horse battery");
    await login("admin@x.com", "wrong");

    const superAdmin = await prisma.user.findUniqueOrThrow({ where: { email: "admin@x.com" } });
    const editor = await prisma.user.findUniqueOrThrow({ where: { email: "editor@x.com" } });
    const superCookie = `access_token=${app.jwt.sign({ userId: superAdmin.id })}`;
    const editorCookie = `access_token=${app.jwt.sign({ userId: editor.id })}`;

    const ok = await app.inject({
      method: "GET",
      url: "/admin/security/login-attempts",
      headers: { cookie: superCookie },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().total).toBe(2);
    expect(ok.headers["cache-control"]).toContain("private");

    const failures = await app.inject({
      method: "GET",
      url: "/admin/security/login-attempts?success=false",
      headers: { cookie: superCookie },
    });
    expect(failures.json().total).toBe(1);

    // EDITOR lacks audit:read → 403; a guest → 401.
    const forbidden = await app.inject({
      method: "GET",
      url: "/admin/security/login-attempts",
      headers: { cookie: editorCookie },
    });
    expect(forbidden.statusCode).toBe(403);
    const guest = await app.inject({ method: "GET", url: "/admin/security/login-attempts" });
    expect(guest.statusCode).toBe(401);
  });
});
