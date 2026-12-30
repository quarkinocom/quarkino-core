import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { loseAuditRowsOf } = await import("../helpers/lost-audit.js");

// T4.16 — admin users CSV export (filtered set, safe columns, no secrets).

describe("admin users CSV export (T4.16)", () => {
  let app: FastifyInstance;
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
      data: { email: "admin@x.com", role: "ADMIN", passwordHash: "supersecrethash" },
    });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    await prisma.user.create({
      data: {
        email: "sofia@example.com",
        firstName: "Sofia",
        lastName: "Rossi",
        emailVerifiedAt: new Date(),
      },
    });
    await prisma.user.create({ data: { email: "banned@example.com", status: "DISABLED" } });
  });

  const H = () => ({ cookie: adminCookie });

  it("is admin-only: 401 without a token, 403 for a customer", async () => {
    const c = await prisma.user.create({ data: { email: "c@x.com" } });
    const cCookie = `access_token=${app.jwt.sign({ userId: c.id })}`;
    expect((await app.inject({ method: "GET", url: "/admin/users/export" })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/users/export",
          headers: { cookie: cCookie },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("returns a CSV attachment with a header row and one row per user", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/users/export", headers: H() });

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain("users.csv");

    const lines = res.body.trim().split("\r\n");
    expect(lines[0]).toBe(
      "id,email,firstName,lastName,role,status,emailVerified,addresses,submissions,createdAt,phone",
    );
    // admin + sofia + banned = 3 data rows.
    expect(lines).toHaveLength(4);
    expect(res.body).toContain("sofia@example.com");
    expect(res.body).toContain("Sofia,Rossi,CUSTOMER,ACTIVE,true");
  });

  it("🔴 sends no file when it cannot be recorded who took it (#356)", async () => {
    loseAuditRowsOf("bulk_export.taken");
    try {
      const res = await app.inject({ method: "GET", url: "/admin/users/export", headers: H() });
      expect(res.statusCode, res.body).toBe(503);
      expect(res.json().error.key).toBe("transfer.download_not_recorded");
      expect(res.body).not.toContain("sofia@example.com");
    } finally {
      vi.restoreAllMocks();
    }
    const again = await app.inject({ method: "GET", url: "/admin/users/export", headers: H() });
    expect(again.statusCode).toBe(200);
  });

  it("never leaks password material", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/users/export", headers: H() });
    expect(res.body).not.toContain("supersecrethash");
    expect(res.body.toLowerCase()).not.toContain("passwordhash");
  });

  it("applies the same q/role/status filters as the list", async () => {
    const byStatus = await app.inject({
      method: "GET",
      url: "/admin/users/export?status=DISABLED",
      headers: H(),
    });
    const statusLines = byStatus.body.trim().split("\r\n");
    expect(statusLines).toHaveLength(2); // header + the one banned user
    expect(byStatus.body).toContain("banned@example.com");

    const byQuery = await app.inject({
      method: "GET",
      url: "/admin/users/export?q=sofia",
      headers: H(),
    });
    const queryLines = byQuery.body.trim().split("\r\n");
    expect(queryLines).toHaveLength(2);
    expect(byQuery.body).toContain("sofia@example.com");

    const byRole = await app.inject({
      method: "GET",
      url: "/admin/users/export?role=ADMIN",
      headers: H(),
    });
    expect(byRole.body.trim().split("\r\n")).toHaveLength(2); // header + the admin
  });

  it("tells two accounts without an email apart by the phone, in the last column (#1383)", async () => {
    const one = await prisma.user.create({ data: { phone: "+989121110001" } });
    const two = await prisma.user.create({ data: { phone: "+989121110002" } });
    const res = await app.inject({ method: "GET", url: "/admin/users/export", headers: H() });

    const lines = res.body.trim().split("\r\n");
    const lineOf = (id: string) => lines.find((line) => line.startsWith(`${id},`))!;
    // An empty email cell, and the number as the writer guards a cell that
    // opens with a plus (`formula-guard.ts`).
    expect(lineOf(one.id)).toMatch(/^[^,]+,,.*,'\+989121110001$/);
    expect(lineOf(two.id)).toMatch(/^[^,]+,,.*,'\+989121110002$/);
    // An account with no phone ends on an empty cell, under the same header.
    expect(lines.find((line) => line.includes("sofia@example.com"))).toMatch(/,$/);
  });

  it("excludes soft-deleted users", async () => {
    const gone = await prisma.user.create({
      data: { email: "gone@example.com", deletedAt: new Date() },
    });
    const res = await app.inject({ method: "GET", url: "/admin/users/export", headers: H() });
    expect(res.body).not.toContain(gone.id);
    expect(res.body).not.toContain("gone@example.com");
  });
});
