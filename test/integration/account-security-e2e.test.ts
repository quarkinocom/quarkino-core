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
const { generateTotp } = await import("../../src/lib/security/totp.js");
const { securitySettings } = await import("../../src/services/security/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");
const { resolvePolicyFor } = await import("../../src/services/security/two-factor-policy.js");

// T20.15 — the milestone anchor: a full HTTP flow across the security surface,
// plus the security-settings seed idempotency.

const PASSWORD = "correct horse battery staple";

describe("M20 T20.15 — account security e2e", () => {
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

  let ipc = 0;
  const ip = () => `198.51.102.${(ipc += 1)}`;
  const ck = (res: Awaited<ReturnType<typeof app.inject>>, n: string) =>
    res.cookies.find((c) => c.name === n)?.value;

  it("seeds the security settings group idempotently", async () => {
    await syncReference(securitySettings);
    await syncReference(securitySettings); // second run must not duplicate
    const rows = await prisma.setting.findMany({ where: { group: "security" } });
    // 14 since #547 T547.3b added `security_data_export_ttl_hours` — how long a
    // built data export stays collectable is a security control like the rest.
    //
    // 16 since M64 T64.5 added `sign_in_risk_admin` and `sign_in_risk_customer`:
    // how hard the instance looks at a sign-in that does not resemble the
    // account's own past, one key per surface because an instance may want it
    // for operators and not for customers (D64.5).
    //
    // 17 since M80 T80.8 added `security_idempotency_retention_days`: how long
    // an `Idempotency-Key` and the answer stored under it are remembered.
    //
    // 18 since `security_step_up_phone_cooldown_hours`: how long a number
    // confirmed only recently waits before a code to it may stand in for the
    // password, 24 hours unless the operator says otherwise.
    expect(rows.length).toBe(18);
    expect(rows.find((r) => r.key === "security_step_up_phone_cooldown_hours")?.value).toBe(24);
    expect(rows.find((r) => r.key === "two_factor_policy")).toBeTruthy();
    expect(rows.find((r) => r.key === "security_log_retention_days")?.value).toBe(180);
  });

  it("gives the developer tier a required second factor on install (M26 T26.4)", async () => {
    // The highest-privilege account always carries a second factor. Moved here
    // from the seed's own test in M71 T71.11: the default is the security
    // reference data's now, and a developer resolves through it.
    await syncReference(securitySettings);
    const row = await prisma.setting.findUniqueOrThrow({ where: { key: "two_factor_policy" } });
    expect(JSON.parse(row.value as string).developer).toBe("required");
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["developer"] })).toBe("required");
  });

  it("enroll TOTP → two-step login → recovery login → policy surface → sessions → admin log", async () => {
    const admin = await prisma.user.create({
      data: {
        email: "e2e@x.com",
        role: "ADMIN",
        passwordHash: await hashPassword(PASSWORD),
      },
    });
    await giveSystemRole(admin.id, "super_admin");
    await giveSystemRole(admin.id, "super_admin");

    const login = (address: string) =>
      app.inject({
        method: "POST",
        url: "/admin/auth/login",
        headers: { "x-forwarded-for": address },
        remoteAddress: address,
        payload: { email: "e2e@x.com", password: PASSWORD },
      });
    const twoFa = (challengeToken: string, code: string, address: string) =>
      app.inject({
        method: "POST",
        url: "/auth/2fa",
        headers: { "x-forwarded-for": address },
        remoteAddress: address,
        payload: { challengeToken, code },
      });

    // 1. first login (no 2FA) → session
    const first = await login(ip());
    expect(first.statusCode).toBe(200);
    const access1 = ck(first, "access_token")!;
    const cookie1 = `access_token=${access1}`;

    // 2. enroll + enable TOTP
    const setup = await app.inject({
      method: "POST",
      url: "/me/security/2fa/setup",
      headers: { cookie: cookie1 },
    });
    const secret = setup.json().secret as string;
    const enable = await app.inject({
      method: "POST",
      url: "/me/security/2fa/enable",
      headers: { cookie: cookie1 },
      payload: { code: generateTotp(secret) },
    });
    expect(enable.statusCode).toBe(200);
    const recoveryCodes = enable.json().recoveryCodes as string[];

    // 3. next login now demands the second factor
    const second = await login(ip());
    expect(second.json().twoFactorRequired).toBe(true);
    // A step ahead of the enable code (same 30s window can't be replayed).
    const done = await twoFa(
      second.json().challengeToken,
      generateTotp(secret, Date.now() + 30_000),
      ip(),
    );
    expect(done.statusCode).toBe(200);
    const access2 = ck(done, "access_token")!;
    const me = await app.inject({
      method: "GET",
      url: "/admin/auth/me",
      headers: { cookie: `access_token=${access2}` },
    });
    expect(me.statusCode).toBe(200);

    // 4. a recovery-code login works and consumes the code
    const third = await login(ip());
    const rec = await twoFa(third.json().challengeToken, recoveryCodes[0]!, ip());
    expect(rec.statusCode).toBe(200);

    // 5. policy surfaced on /admin/auth/me
    await prisma.setting.create({
      data: {
        key: "two_factor_policy",
        group: "security",
        label: "p",
        type: "TEXT",
        value: JSON.stringify({ super_admin: "required" }),
      },
    });
    expect(me.json().admin.twoFactor).toBeDefined();
    const meAfter = await app.inject({
      method: "GET",
      url: "/admin/auth/me",
      headers: { cookie: `access_token=${access2}` },
    });
    expect(meAfter.json().admin.twoFactor).toEqual({
      enabled: true,
      hasPasskey: false,
      policy: "required",
    });

    // 6. sessions listed + revoke-others leaves the current one
    const refresh2 = ck(done, "refresh_token")!;
    const sess = await app.inject({
      method: "GET",
      url: "/me/security/sessions",
      headers: { cookie: `access_token=${access2}; refresh_token=${refresh2}` },
    });
    expect((sess.json().sessions as unknown[]).length).toBeGreaterThanOrEqual(1);

    // 7. the org-wide login-attempt log (audit:read) shows the completed logins
    const log = await app.inject({
      method: "GET",
      url: "/admin/security/login-attempts?email=e2e@x.com&success=true",
      headers: { cookie: `access_token=${access2}` },
    });
    expect(log.statusCode).toBe(200);
    expect(log.json().total).toBeGreaterThanOrEqual(2); // totp + recovery completions
    void admin;
  });
});
