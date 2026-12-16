import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { hashPassword } = await import("../../src/utils/password.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { generateTotp, generateTotpSecret } = await import("../../src/lib/security/totp.js");

// T20.10 — trusted-device "remember this browser": opt-in, skip, revoke, forge.

describe("M20 T20.10 — trusted devices", () => {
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

  const PASSWORD = "correct horse battery staple";
  let ipc = 0;
  const ip = () => `203.0.115.${(ipc += 1)}`;
  const cookieOf = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  async function makeAdmin(email: string, secret: string) {
    const __u = await prisma.user.create({
      data: {
        email,
        role: "ADMIN",
        passwordHash: await hashPassword(PASSWORD),
        twoFactorSecret: encryptSecret(secret),
        twoFactorEnabledAt: new Date(),
      },
    });
    await giveSystemRole(__u.id, "super_admin");
    return __u;
  }

  const login = (email: string, trustedDevice?: string) =>
    app.inject({
      method: "POST",
      url: "/admin/auth/login",
      headers: {
        "x-forwarded-for": ip(),
        ...(trustedDevice ? { cookie: `trusted_device=${trustedDevice}` } : {}),
      },
      remoteAddress: ip(),
      payload: { email, password: PASSWORD },
    });

  it("opting in mints a cookie; the next login on that device skips 2FA", async () => {
    const secret = generateTotpSecret();
    const admin = await makeAdmin("trust@x.com", secret);

    // 1st login → challenge, complete with rememberDevice → get trusted_device cookie
    const first = await login("trust@x.com");
    expect(first.json().twoFactorRequired).toBe(true);
    const done = await app.inject({
      method: "POST",
      url: "/auth/2fa",
      headers: { "x-forwarded-for": ip() },
      remoteAddress: ip(),
      payload: {
        challengeToken: first.json().challengeToken,
        code: generateTotp(secret),
        rememberDevice: true,
      },
    });
    expect(done.statusCode).toBe(200);
    const trusted = cookieOf(done, "trusted_device");
    expect(trusted).toBeTruthy();
    expect(await prisma.trustedDevice.count({ where: { userId: admin.id } })).toBe(1);

    // 2nd login WITH the cookie → straight through (no challenge), session issued
    const second = await login("trust@x.com", trusted);
    expect(second.statusCode).toBe(200);
    expect(second.json().twoFactorRequired).toBeUndefined();
    expect(second.json().admin.email).toBe("trust@x.com");
    expect(cookieOf(second, "access_token")).toBeTruthy();
  });

  it("a forged/absent trusted-device cookie is ignored (still challenged)", async () => {
    const secret = generateTotpSecret();
    await makeAdmin("forge@x.com", secret);

    const forged = await login("forge@x.com", "not-a-real-token");
    expect(forged.json().twoFactorRequired).toBe(true);
  });

  it("revoking the device forces 2FA again on it", async () => {
    const secret = generateTotpSecret();
    const admin = await makeAdmin("revoke@x.com", secret);

    const first = await login("revoke@x.com");
    const done = await app.inject({
      method: "POST",
      url: "/auth/2fa",
      headers: { "x-forwarded-for": ip() },
      remoteAddress: ip(),
      payload: {
        challengeToken: first.json().challengeToken,
        code: generateTotp(secret),
        rememberDevice: true,
      },
    });
    const trusted = cookieOf(done, "trusted_device")!;
    const access = cookieOf(done, "access_token")!;

    // list shows one device; revoke it
    const list = await app.inject({
      method: "GET",
      url: "/me/security/trusted-devices",
      headers: { cookie: `access_token=${access}` },
    });
    expect(list.json().devices).toHaveLength(1);
    const id = list.json().devices[0].id;
    const del = await app.inject({
      method: "DELETE",
      url: `/me/security/trusted-devices/${id}`,
      headers: { cookie: `access_token=${access}` },
    });
    expect(del.statusCode).toBe(200);

    // that same cookie no longer skips 2FA
    const after = await login("revoke@x.com", trusted);
    expect(after.json().twoFactorRequired).toBe(true);
    // and the revoked device dropped out of the active list
    const empty = await app.inject({
      method: "GET",
      url: "/me/security/trusted-devices",
      headers: { cookie: `access_token=${access}` },
    });
    expect(empty.json().devices).toHaveLength(0);
    void admin;
  });

  it("deleting another user's device is a 404", async () => {
    const secret = generateTotpSecret();
    const owner = await makeAdmin("owner3@x.com", secret);
    const device = await prisma.trustedDevice.create({
      data: {
        userId: owner.id,
        tokenHash: "deadbeef",
        expiresAt: new Date(Date.now() + 86400000),
      },
    });
    const attacker = await prisma.user.create({ data: { email: "att3@x.com" } });
    const cookie = `access_token=${app.jwt.sign({ userId: attacker.id })}`;
    const res = await app.inject({
      method: "DELETE",
      url: `/me/security/trusted-devices/${device.id}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});
