import { beforeEach, describe, expect, it } from "vitest";
import { capabilitiesOfSystemRole } from "../helpers/actors.js";
import type {} from "../../src/generated/prisma/enums.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * "What may this user do", from rows (M33 T33.1b).
 *
 * Two properties carry this task. The union must not launder a developer-tier
 * capability through a second role, and the cache must never serve a stale
 * positive — a revoked admin who keeps working until a TTL expires is a hole,
 * not a slow page. Both are asserted directly rather than inferred.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { systemRoles } = await import("../../src/services/authz/reference-data.js");
const { SYSTEM_ROLES } = await import("../../src/services/authz/system-roles.js");
const { syncReference } = await import("../helpers/reference.js");
const {
  resolveCapabilities,
  resolveCapabilitiesUncached,
  userHasCapability,
  invalidateUser,
  invalidateRole,
} = await import("../../src/services/authz/capability-resolver.js");
const { effectiveTtlSeconds, getCachedCapabilities } =
  await import("../../src/lib/cache/capability-cache.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

async function makeAdmin(_legacy: unknown, tag: string) {
  // A bare admin: these tests assign the roles they mean, explicitly.
  return prisma.user.create({ data: { email: `${tag}@x.com`, role: "ADMIN" } });
}

async function assign(userId: string, roleKey: string) {
  const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
  await prisma.roleAssignment.create({ data: { userId, roleId: role.id } });
  await invalidateUser(userId);
  return role;
}

describe("capability resolution from rows (M33 T33.1b)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await syncReference(systemRoles);
  });

  it("resolves the union of every role the user holds", async () => {
    const user = await makeAdmin(null, "union");
    await prisma.roleAssignment.deleteMany({ where: { userId: user.id } });
    await assign(user.id, "editor");
    await assign(user.id, "fulfillment");

    const resolved = (await resolveCapabilities(user.id)).sort();
    expect(resolved).toEqual(
      [
        ...new Set([
          ...capabilitiesOfSystemRole("editor"),
          ...capabilitiesOfSystemRole("fulfillment"),
        ]),
      ].sort(),
    );
  });

  it("revoking one role leaves the other's grants intact", async () => {
    const user = await makeAdmin(null, "revoke");
    await assign(user.id, "editor");
    const fulfillment = await assign(user.id, "fulfillment");

    await prisma.roleAssignment.delete({
      where: { userId_roleId: { userId: user.id, roleId: fulfillment.id } },
    });
    await invalidateUser(user.id);

    expect((await resolveCapabilities(user.id)).sort()).toEqual(
      [...capabilitiesOfSystemRole("editor")].sort(),
    );
  });

  it("a second role cannot launder a developer-tier capability", async () => {
    const user = await makeAdmin(null, "launder");
    await assign(user.id, "super_admin");
    await assign(user.id, "editor");

    const resolved = await resolveCapabilities(user.id);
    // Two roles, neither of which grants the developer tier — so neither does
    // their union. Nothing is inferred from a role's name or its level.
    expect(resolved).not.toContain("instance:manage");
    expect(resolved).not.toContain("locales:manage");
    expect(resolved).toContain("users:manage");

    await assign(user.id, "developer");
    expect(await resolveCapabilities(user.id)).toContain("instance:manage");
  });

  it("a cache miss resolves exactly what the database says", async () => {
    const user = await makeAdmin(null, "miss");
    await assign(user.id, "support");
    await invalidateUser(user.id);

    expect((await resolveCapabilities(user.id)).sort()).toEqual(
      (await resolveCapabilitiesUncached(user.id)).sort(),
    );
  });

  it("serves a warm key without touching the database — and drops it on a bust", async () => {
    const user = await makeAdmin(null, "warm");
    await assign(user.id, "editor");

    const warm = await resolveCapabilities(user.id);
    expect(warm.sort()).toEqual([...capabilitiesOfSystemRole("editor")].sort());
    expect(await getCachedCapabilities(user.id)).not.toBeNull();

    // Delete every assignment WITHOUT busting. A resolver that queried would
    // now return nothing; still seeing EDITOR proves it did not query at all.
    await prisma.roleAssignment.deleteMany({ where: { userId: user.id } });
    expect((await resolveCapabilities(user.id)).sort()).toEqual(warm.sort());

    // And the bust is what makes the next request see the truth.
    await invalidateUser(user.id);
    expect(await resolveCapabilities(user.id)).toEqual([]);
  });

  it("a grant revoked on a role reaches every holder's VERY NEXT request", async () => {
    const a = await makeAdmin(null, "holder-a");
    const b = await makeAdmin(null, "holder-b");
    const editor = await assign(a.id, "editor");
    await assign(b.id, "editor");

    // Warm both.
    expect(await userHasCapability(a.id, "content:manage")).toBe(true);
    expect(await userHasCapability(b.id, "content:manage")).toBe(true);

    await prisma.roleCapability.delete({
      where: { roleId_capability: { roleId: editor.id, capability: "content:manage" } },
    });
    await invalidateRole(editor.id);

    // Authorisation is never eventually-consistent: no TTL is waited out.
    expect(await userHasCapability(a.id, "content:manage")).toBe(false);
    expect(await userHasCapability(b.id, "content:manage")).toBe(false);
    expect(await userHasCapability(a.id, "media:manage")).toBe(true);
  });

  it("deleting a role removes exactly that role's grants from its holders", async () => {
    const user = await makeAdmin(null, "deleted-role");
    await assign(user.id, "editor");
    const fulfillment = await assign(user.id, "fulfillment");
    expect(await userHasCapability(user.id, "orders:manage")).toBe(true);

    // Busted BEFORE the delete — afterwards no assignment remains to say whose
    // answer changed.
    await invalidateRole(fulfillment.id);
    await prisma.role.delete({ where: { id: fulfillment.id } });

    expect(await userHasCapability(user.id, "orders:manage")).toBe(false);
    expect(await userHasCapability(user.id, "content:manage")).toBe(true);
  });

  it("denies a grant row holding a string that is not in the vocabulary", async () => {
    const user = await makeAdmin(null, "unknown-grant");
    const role = await prisma.role.create({ data: { key: "odd", name: "Odd", level: 10 } });
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "orders:destroy_everything" },
    });
    await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
    await invalidateUser(user.id);

    // An unrecognised permission is never a permission.
    expect(await resolveCapabilities(user.id)).toEqual([]);
  });

  it("an unknown user resolves to nothing rather than to everything", async () => {
    expect(await resolveCapabilities("nobody")).toEqual([]);
  });
});

describe("an admin holding no role can do nothing (#537)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await syncReference(systemRoles);
  });

  it("resolves to nothing — there is no column to fall back to", async () => {
    // The transition shim that answered from `adminRole` is gone with the
    // column. An account with no assignment is an account with no access, which
    // is why every path that creates an admin now gives them a role.
    const orphan = await prisma.user.create({
      data: { email: "orphan@x.com", role: "ADMIN" },
    });
    expect(await resolveCapabilitiesUncached(orphan.id)).toEqual([]);
    expect(await userHasCapability(orphan.id, "users:manage")).toBe(false);
  });

  it("gains exactly the role's grants the moment one is assigned", async () => {
    const user = await prisma.user.create({ data: { email: "later@x.com", role: "ADMIN" } });
    expect(await resolveCapabilities(user.id)).toEqual([]);

    await assign(user.id, "support");

    expect((await resolveCapabilities(user.id)).sort()).toEqual(
      [...SYSTEM_ROLES.find((r) => r.key === "support")!.capabilities].sort(),
    );
  });
});

describe("the cache TTL is expiry-aware before anything expires (IDEA-33.3)", () => {
  const now = new Date("2026-08-22T12:00:00.000Z");

  it("uses the standard TTL when no grant expires", () => {
    expect(effectiveTtlSeconds(null, now)).toBe(60);
  });

  it("expires with the grant when the grant goes first", () => {
    expect(effectiveTtlSeconds(new Date("2026-08-22T12:00:20.000Z"), now)).toBe(20);
  });

  it("does not extend past the standard TTL for a far-future expiry", () => {
    expect(effectiveTtlSeconds(new Date("2027-01-01T00:00:00.000Z"), now)).toBe(60);
  });

  it("keeps an already-expired entry only long enough to be replaced", () => {
    expect(effectiveTtlSeconds(new Date("2026-08-22T11:59:00.000Z"), now)).toBe(1);
  });
});
