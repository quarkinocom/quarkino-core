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

// T20.11 — policy-driven step-up: policy=required walls every admin mutation
// behind recent auth; optional/off is a no-op.

async function setPolicy(json: string) {
  await prisma.setting.create({
    data: {
      key: "two_factor_policy",
      group: "security",
      label: "2FA policy",
      type: "TEXT",
      value: json,
    },
  });
}

describe("M20 T20.11 — step-up re-auth", () => {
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
  const ip = () => `203.0.116.${(ipc += 1)}`;
  const cookieVal = (res: Awaited<ReturnType<typeof app.inject>>, name: string) =>
    res.cookies.find((c) => c.name === name)?.value;

  async function makeSuperAdmin(email: string, secret?: string) {
    const user = await prisma.user.create({
      data: {
        email,
        role: "ADMIN",
        passwordHash: await hashPassword(PASSWORD),
        ...(secret
          ? { twoFactorSecret: encryptSecret(secret), twoFactorEnabledAt: new Date() }
          : {}),
      },
    });
    await giveSystemRole(user.id, "super_admin");
    // The policy is read from the roles the account HOLDS (#537).
    await giveSystemRole(user.id, "super_admin");
    return user;
  }

  // A throwaway customer for the acting admin to DELETE (a guarded mutation).
  async function makeVictim() {
    return prisma.user.create({
      data: { email: `v-${Math.random().toString(36).slice(2)}@x.com` },
    });
  }

  const del = (userId: string, cookie: string) =>
    app.inject({ method: "DELETE", url: `/admin/users/${userId}`, headers: { cookie } });

  it("policy=off: admin mutations don't need step-up (unchanged)", async () => {
    const admin = await makeSuperAdmin("off@x.com");
    const victim = await makeVictim();
    const access = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const res = await del(victim.id, access);
    expect(res.statusCode).toBe(204);
  });

  it("policy=required: a mutation without recent auth is 403 STEP_UP_REQUIRED", async () => {
    await setPolicy(JSON.stringify({ super_admin: "required" }));
    const admin = await makeSuperAdmin("req@x.com", generateTotpSecret());
    const victim = await makeVictim();
    // a bare access token (no step_up cookie) → walled
    const access = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const res = await del(victim.id, access);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("STEP_UP_REQUIRED");
  });

  it("a fresh 2FA login grants a step-up window; POST /step-up re-unlocks", async () => {
    await setPolicy(JSON.stringify({ super_admin: "required" }));
    const secret = generateTotpSecret();
    await makeSuperAdmin("flow@x.com", secret);

    // full login → challenge → /auth/2fa (sets access + step_up cookies)
    const first = await app.inject({
      method: "POST",
      url: "/admin/auth/login",
      headers: { "x-forwarded-for": ip() },
      remoteAddress: ip(),
      payload: { email: "flow@x.com", password: PASSWORD },
    });
    expect(first.json().twoFactorRequired).toBe(true);
    const two = await app.inject({
      method: "POST",
      url: "/auth/2fa",
      headers: { "x-forwarded-for": ip() },
      remoteAddress: ip(),
      payload: { challengeToken: first.json().challengeToken, code: generateTotp(secret) },
    });
    const access = cookieVal(two, "access_token")!;
    const stepUp = cookieVal(two, "step_up")!;
    expect(stepUp).toBeTruthy();

    // with the fresh step_up cookie → mutation allowed
    const victim = await makeVictim();
    const ok = await del(victim.id, `access_token=${access}; step_up=${stepUp}`);
    expect(ok.statusCode).toBe(204);

    // without step_up → walled again
    const victim2 = await makeVictim();
    const walled = await del(victim2.id, `access_token=${access}`);
    expect(walled.statusCode).toBe(403);

    // step up again via /me/security/step-up with a code (fresh step)
    const stepped = await app.inject({
      method: "POST",
      url: "/me/security/step-up",
      headers: { "x-forwarded-for": ip(), cookie: `access_token=${access}` },
      remoteAddress: ip(),
      payload: { code: generateTotp(secret, Date.now() + 30_000) },
    });
    expect(stepped.statusCode).toBe(200);
    const fresh = cookieVal(stepped, "step_up")!;
    const victim3 = await makeVictim();
    const ok2 = await del(victim3.id, `access_token=${access}; step_up=${fresh}`);
    expect(ok2.statusCode).toBe(204);
  });

  it("a 2FA admin can't step up with just a password (needs a code)", async () => {
    await setPolicy(JSON.stringify({ super_admin: "required" }));
    const admin = await makeSuperAdmin("pw2fa@x.com", generateTotpSecret());
    const access = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const res = await app.inject({
      method: "POST",
      url: "/me/security/step-up",
      headers: { "x-forwarded-for": ip(), cookie: access },
      remoteAddress: ip(),
      payload: { password: PASSWORD },
    });
    expect(res.statusCode).toBe(400);
  });

  it("a non-2FA admin steps up with the password", async () => {
    // No policy needed — target the always-sensitive path via a required policy
    // on ADMIN with a non-2FA super admin? Non-2FA admin under required policy.
    await setPolicy(JSON.stringify({ super_admin: "required" }));
    const admin = await makeSuperAdmin("nopw@x.com"); // no 2FA secret
    const access = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const res = await app.inject({
      method: "POST",
      url: "/me/security/step-up",
      headers: { "x-forwarded-for": ip(), cookie: access },
      remoteAddress: ip(),
      payload: { password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    const stepUp = cookieVal(res, "step_up")!;
    const victim = await makeVictim();
    const ok = await del(victim.id, `${access}; step_up=${stepUp}`);
    expect(ok.statusCode).toBe(204);
  });

  it("reads (GET) never require step-up even when policy=required", async () => {
    await setPolicy(JSON.stringify({ super_admin: "required" }));
    const admin = await makeSuperAdmin("read@x.com", generateTotpSecret());
    const access = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const res = await app.inject({
      method: "GET",
      url: "/admin/users",
      headers: { cookie: access },
    });
    expect(res.statusCode).toBe(200);
  });
});
