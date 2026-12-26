import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { cli } from "../helpers/cli.js";

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { hashPassword } = await import("../../src/utils/password.js");

/** `quarkino account reset-password <email>` (#190), against the real sign-in. */
const EMAIL = "support@example.test";
const OLD = "an-old-password-nobody-remembers";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await prisma.user.create({
    data: {
      email: EMAIL,
      role: "ADMIN",
      passwordHash: await hashPassword(OLD),
      passwordResetTokenHash: "an-open-link",
      passwordResetExpiresAt: new Date(Date.now() + 60_000),
    },
  });
});

const signIn = (password: string) =>
  app.inject({ method: "POST", url: "/admin/auth/login", payload: { email: EMAIL, password } });
const cookieOf = (res: { cookies: { name: string; value: string }[] }) =>
  res.cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
const get = (url: string, cookie: string) =>
  app.inject({ method: "GET", url, headers: { cookie } });

describe("quarkino account reset-password (#190)", () => {
  it("🔴 prints a password once that signs in, must be changed, and ends every session", async () => {
    const before = cookieOf(await signIn(OLD));
    expect((await get("/admin/me", before)).statusCode).toBe(200);

    const run = await cli([
      "account",
      "reset-password",
      ` ${EMAIL.toUpperCase()} `.trim(),
      "--json",
    ]);
    expect(run.code, run.stderr.join("\n")).toBe(0);
    const { credentials, result } = run.json() as {
      credentials: { email: string; password: string }[];
      result: object;
    };
    expect(credentials).toHaveLength(1);
    const { password } = credentials[0]!;
    // Once, and only where a password goes.
    expect(run.stdout.join("").split(password)).toHaveLength(2);
    expect(run.stderr.join("")).not.toContain(password);
    expect(JSON.stringify(result)).not.toContain(password);

    expect((await get("/admin/me", before)).statusCode).toBe(401);
    expect((await signIn(OLD)).statusCode).toBe(401);
    const fresh = await signIn(password);
    expect(fresh.statusCode, fresh.body).toBe(200);
    // It opens the door to changing it, and nothing else.
    const work = await get("/admin/users", cookieOf(fresh));
    expect([work.statusCode, work.json().error.key]).toEqual([
      403,
      "auth.password_change_required",
    ]);

    const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });
    expect(user.passwordResetTokenHash).toBeNull();
    const audit = await prisma.auditLog.findMany({
      where: { action: "account.password_reset.console" },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: null, targetId: user.id });
    expect(JSON.stringify(audit)).not.toContain(password);
    expect(notifyMock.notify).toHaveBeenCalledWith(
      "account.password_changed",
      expect.objectContaining({ sessionsEnded: "all" }),
      expect.objectContaining({ user: EMAIL }),
    );
  });

  it("changes nothing for an address nobody has, a customer's, or a deactivated administrator's", async () => {
    const customer = await asUser(app);
    await prisma.user.create({
      data: { email: "gone@example.test", role: "ADMIN", status: "DISABLED" },
    });
    for (const email of [
      "nobody@example.test",
      customer.email,
      "gone@example.test",
      "no-address",
    ]) {
      const run = await cli(["account", "reset-password", email]);
      expect(run.code, email).toBe(1);
      expect(run.stderr.join("\n")).toContain("is not an active back-office account");
    }
    expect(
      await prisma.auditLog.count({ where: { action: "account.password_reset.console" } }),
    ).toBe(0);
  });

  it("is told what it takes", async () => {
    for (const args of [[], ["reset-password"], ["reset-password", "a@b.c", "d@e.f"], ["delete"]]) {
      expect((await cli(["account", ...args])).code, args.join(" ")).toBe(3);
    }
  });
});
