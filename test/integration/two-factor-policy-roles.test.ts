import { beforeEach, describe, expect, it } from "vitest";
import {} from "../helpers/actors.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The 2FA policy, keyed by role (#537).
 *
 * The map's keys used to be `AdminRole` enum values. Roles are rows now, and a
 * user may hold several — which the enum could not express — so the combining
 * rule is stated rather than inherited: the STRONGEST mode among the roles that
 * have an entry wins, a role with no entry is silent, and only when no role
 * speaks does the broader `UserRole` key answer.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { resolvePolicyFor, resolveTwoFactorStatus, roleKeysOf, TWO_FACTOR_POLICY_KEY } =
  await import("../../src/services/security/two-factor-policy.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

async function policy(map: Record<string, string>) {
  await prisma.setting.create({
    data: {
      key: TWO_FACTOR_POLICY_KEY,
      group: "security",
      label: "2FA policy",
      type: "TEXT",
      value: JSON.stringify(map),
    },
  });
}

async function adminHolding(keys: string[], tag: string) {
  const user = await prisma.user.create({
    data: { email: `${tag}@x.com`, role: "ADMIN" },
  });
  for (const key of keys) {
    const role = await prisma.role.upsert({
      where: { key },
      update: {},
      create: { key, name: key, level: 10 },
    });
    await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
  }
  return user;
}

describe("two-factor policy resolves from roles (#537)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("reads the mode of the role the admin holds", async () => {
    await policy({ developer: "required", super_admin: "optional", ADMIN: "off" });
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["developer"] })).toBe("required");
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["super_admin"] })).toBe("optional");
  });

  it("the STRONGEST mode wins across several roles", async () => {
    await policy({ developer: "required", editor: "off", support: "optional" });
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["editor", "developer"] })).toBe(
      "required",
    );
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["editor", "support"] })).toBe(
      "optional",
    );
    // Order must not matter.
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["developer", "editor"] })).toBe(
      "required",
    );
  });

  it("a role with NO entry is silent — it cannot weaken a role that has one", async () => {
    // The custom-role question the enum-shaped map could not answer.
    await policy({ developer: "required", ADMIN: "off" });
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["warehouse", "developer"] })).toBe(
      "required",
    );
  });

  it("falls through to the broad UserRole entry when no role speaks", async () => {
    await policy({ developer: "required", ADMIN: "optional", CUSTOMER: "off" });
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["warehouse"] })).toBe("optional");
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: [] })).toBe("optional");
    expect(await resolvePolicyFor({ role: "CUSTOMER", roleKeys: [] })).toBe("off");
  });

  it("defaults to off when nothing matches at all", async () => {
    await policy({ developer: "required" });
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["warehouse"] })).toBe("off");
    expect(await resolvePolicyFor({ role: "CUSTOMER", roleKeys: [] })).toBe("off");
  });

  it("a missing or malformed policy can never accidentally demand 2FA", async () => {
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["developer"] })).toBe("off");
    await prisma.setting.create({
      data: {
        key: TWO_FACTOR_POLICY_KEY,
        group: "security",
        label: "2FA policy",
        type: "TEXT",
        value: "{not json",
      },
    });
    expect(await resolvePolicyFor({ role: "ADMIN", roleKeys: ["developer"] })).toBe("off");
  });

  it("resolves an admin's own roles end to end", async () => {
    await policy({ editor: "optional", developer: "required", ADMIN: "off" });
    const user = await adminHolding(["editor", "developer"], "both");

    expect((await roleKeysOf(user.id)).sort()).toEqual(["developer", "editor"]);
    const status = await resolveTwoFactorStatus({
      id: user.id,
      role: "ADMIN",
      twoFactorEnabledAt: null,
    });
    expect(status).toEqual({ enabled: false, hasPasskey: false, policy: "required" });
  });

  it("a customer is answered without asking for roles they cannot hold", async () => {
    await policy({ CUSTOMER: "optional" });
    const shopper = await prisma.user.create({ data: { email: "s@x.com", role: "CUSTOMER" } });
    expect(
      await resolveTwoFactorStatus({ id: shopper.id, role: "CUSTOMER", twoFactorEnabledAt: null }),
    ).toEqual({ enabled: false, hasPasskey: false, policy: "optional" });
  });

  it("🔴 #127: a passkey counts as an enrolled factor, as sign-in counts it", async () => {
    const holder = await prisma.user.create({ data: { email: "pk@x.com", role: "CUSTOMER" } });
    expect(
      await resolveTwoFactorStatus({ id: holder.id, role: "CUSTOMER", twoFactorEnabledAt: null }),
    ).toEqual({ enabled: false, hasPasskey: false, policy: "off" });
    await prisma.webAuthnCredential.create({
      data: { userId: holder.id, credentialId: "pk-1", publicKey: "AQ==" },
    });
    expect(
      await resolveTwoFactorStatus({ id: holder.id, role: "CUSTOMER", twoFactorEnabledAt: null }),
    ).toEqual({ enabled: true, hasPasskey: true, policy: "off" });
  });
});
