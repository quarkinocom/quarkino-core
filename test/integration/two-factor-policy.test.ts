import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resolvePolicyFor, resolveTwoFactorStatus, TWO_FACTOR_POLICY_KEY } =
  await import("../../src/services/security/two-factor-policy.js");

// T20.5 — the role-based 2FA policy: resolver precedence, safe defaults, and
// surfacing on /me-style + login responses (never a server-side lock).

async function setPolicy(json: string) {
  await prisma.setting.create({
    data: {
      key: TWO_FACTOR_POLICY_KEY,
      group: "security",
      label: "Two-factor policy",
      type: "TEXT",
      value: json,
    },
  });
}

describe("M20 T20.5 — 2FA policy resolver", () => {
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

  it("defaults to off when no policy is set", async () => {
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["super_admin"] })).toBe("off");
    expect(await resolvePolicyFor({ role: "CUSTOMER" })).toBe("off");
  });

  it("resolves the mode of the role the admin holds, over the broad entry", async () => {
    await setPolicy(
      JSON.stringify({ super_admin: "required", ADMIN: "optional", CUSTOMER: "off" }),
    );
    // A held role key wins over the coarse `role`.
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["super_admin"] })).toBe("required");
    // A role key with no entry in the policy falls back to the role entry.
    //
    // These two used to pass `adminRole: "EDITOR"` / `"FULFILLMENT"`. That field
    // left `TwoFactorPrincipal` with the enum #537 dropped, so the object was
    // simply ignored and the assertion proved nothing about a fallback — it
    // proved that an unknown property is discarded. `roleKeys` is the mechanism
    // that survived, so the intent is now expressed in it.
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["editor"] })).toBe("optional");
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["fulfillment"] })).toBe("optional");
    // customer
    expect(await resolvePolicyFor({ role: "CUSTOMER" })).toBe("off");
  });

  it("falls back to off on malformed JSON or bad modes", async () => {
    await setPolicy("{ not valid json");
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["super_admin"] })).toBe("off");
    await prisma.setting.update({
      where: { key: TWO_FACTOR_POLICY_KEY },
      data: { value: JSON.stringify({ super_admin: "sometimes" }) },
    });
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["super_admin"] })).toBe("off");
  });

  it("reflects the enrolment flag from twoFactorEnabledAt", async () => {
    // `id` is part of the signature: a customer short-circuits before it is
    // used, but omitting it described a call the function does not accept.
    expect(await resolveTwoFactorStatus({ id: "usr_probe", role: "CUSTOMER" })).toEqual({
      enabled: false,
      hasPasskey: false,
      policy: "off",
    });
    expect(
      await resolveTwoFactorStatus({
        id: "usr_probe",
        role: "CUSTOMER",
        twoFactorEnabledAt: new Date(),
      }),
    ).toEqual({ enabled: true, hasPasskey: false, policy: "off" });
  });
});

describe("M20 T20.5 — policy surfaced on /me-style responses", () => {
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

  it("GET /admin/me carries twoFactor and reflects the policy Setting", async () => {
    const superAdmin = await prisma.user.create({
      data: { email: "sa@x.com", role: "ADMIN" },
    });
    await giveSystemRole(superAdmin.id, "super_admin");
    // The policy is read from the roles the account HOLDS (#537).
    await giveSystemRole(superAdmin.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: superAdmin.id })}`;

    const before = await app.inject({ method: "GET", url: "/admin/auth/me", headers: { cookie } });
    expect(before.statusCode).toBe(200);
    expect(before.json().admin.twoFactor).toEqual({
      enabled: false,
      hasPasskey: false,
      policy: "off",
    });

    await setPolicy(JSON.stringify({ super_admin: "required" }));
    const after = await app.inject({ method: "GET", url: "/admin/auth/me", headers: { cookie } });
    // A required policy changes the surfaced value but does NOT block the request
    // (the admin still gets a full 200 session — the frontend enforces, not us).
    expect(after.statusCode).toBe(200);
    expect(after.json().admin.twoFactor).toEqual({
      enabled: false,
      hasPasskey: false,
      policy: "required",
    });
  });

  it("GET /me/profile carries twoFactor for a customer", async () => {
    await setPolicy(JSON.stringify({ CUSTOMER: "optional" }));
    const user = await prisma.user.create({ data: { email: "vip@x.com" } });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;

    const res = await app.inject({ method: "GET", url: "/me/profile", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().profile.twoFactor).toEqual({
      enabled: false,
      hasPasskey: false,
      policy: "optional",
    });
  });
});
