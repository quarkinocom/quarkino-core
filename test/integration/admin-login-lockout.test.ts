import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { hashPassword } = await import("../../src/utils/password.js");

const PASSWORD = "correct horse battery staple";
// Distinct IP per test — the admin-login route rate-limit (10/10min) is keyed by
// IP and persists across tests in the same app, so reusing an IP would trip 429.
const IP = "203.0.113.10";

describe("M20 T20.3 — soft per-account lockout", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    // Push the anti-automation (PoW) threshold above the lockout threshold so
    // this test exercises the lockout in isolation — otherwise PoW (T20.12,
    // default 3 failures) would intercept the later bad-password attempts before
    // the lockout (5) accumulates. The two features are independently tunable.
    await prisma.setting.create({
      data: {
        key: "security_pow_after_failures",
        group: "security",
        label: "pow",
        type: "NUMBER",
        value: 100,
      },
    });
    await prisma.user.create({
      data: {
        email: "admin@x.com",
        role: "ADMIN",
        passwordHash: await hashPassword(PASSWORD),
      },
    });
  });

  const login = (password: string, ip = IP) =>
    app.inject({
      method: "POST",
      url: "/admin/auth/login",
      headers: { "x-forwarded-for": ip },
      remoteAddress: ip,
      payload: { email: "admin@x.com", password },
    });

  it("locks after 5 failures — even a correct password is then rejected", async () => {
    for (let i = 0; i < 5; i++) {
      const r = await login("wrong");
      expect(r.statusCode).toBe(401);
    }
    // 6th attempt with the CORRECT password is still blocked (locked).
    const blocked = await login(PASSWORD);
    expect(blocked.statusCode).toBe(401);

    const locked = await prisma.loginAttempt.findMany({ where: { failureReason: "locked" } });
    expect(locked.length).toBeGreaterThanOrEqual(1);
  });

  it("🔴 counts an IPv6 client by its /64: a new address of the prefix is locked too", async () => {
    for (let i = 1; i <= 5; i++) {
      expect((await login("wrong", `2001:db8:0:310::${i}`)).statusCode).toBe(401);
    }
    expect((await login(PASSWORD, "2001:db8:0:310:aaaa::9")).statusCode).toBe(401);
    expect(await prisma.loginAttempt.count({ where: { failureReason: "locked" } })).toBe(1);
    // The log still says which address each try came from.
    const stored = await prisma.loginAttempt.findMany({ select: { ipAddress: true } });
    expect(new Set(stored.map((row) => row.ipAddress)).size).toBe(6);
    // The next /64 is somebody else.
    expect((await login(PASSWORD, "2001:db8:0:311::1")).statusCode).toBe(200);
  });

  it("does not lock a different IP for another IP's failures", async () => {
    for (let i = 0; i < 5; i++) await login("wrong", "1.1.1.1");
    // A fresh IP with the correct password logs in fine.
    const ok = await login(PASSWORD, "2.2.2.2");
    expect(ok.statusCode).toBe(200);
  });

  it("the lockout response is identical to a normal bad-password 401", async () => {
    const ip = "203.0.113.30";
    const bad = await login("wrong", ip);
    for (let i = 0; i < 5; i++) await login("wrong", ip);
    const lockedResp = await login(PASSWORD, ip);
    expect(lockedResp.statusCode).toBe(bad.statusCode);
    expect(lockedResp.json()).toEqual(bad.json());
  });
});
