import { beforeEach, describe, expect, it } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * Roles as data (M33 T33.1a).
 *
 * The cases that proved the enum→rows migration lived here until #537 dropped
 * the column: their premise — an admin carrying a legacy tier and no assignment
 * — can no longer be written. What they proved is not lost; it was proved when
 * the migration ran, against the real database, and the sets those roles carry
 * are pinned literally in `test/unit/system-roles.test.ts`.
 *
 * What remains is the behaviour of the tables themselves.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setRoleAssignmentExpiry } = await import("../../src/services/authz/role-admin.service.js");
const { systemRoles } = await import("../../src/services/authz/reference-data.js");
const { SYSTEM_ROLES } = await import("../../src/services/authz/system-roles.js");
const { syncReference } = await import("../helpers/reference.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/** The union of the grants of every role this user holds — the NEW answer. */

describe("roles as data (M33 T33.1a)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await syncReference(systemRoles);
  });

  it("seeds exactly seven system roles, none deletable by accident", async () => {
    const roles = await prisma.role.findMany({ orderBy: { sortOrder: "asc" } });
    expect(roles.map((r) => r.key)).toEqual([
      "developer",
      "super_admin",
      "editor",
      "fulfillment",
      "support",
      // #182 C1: the helpdesk's two, seeded with the kernel so that a role can
      // name them before the module is switched on.
      "support_agent",
      "support_lead",
    ]);
    expect(roles.every((r) => r.isSystem)).toBe(true);
  });

  it("writes exactly the grants each role spec declares", async () => {
    for (const spec of SYSTEM_ROLES) {
      const held = await prisma.roleCapability.findMany({
        where: { role: { key: spec.key } },
        select: { capability: true },
      });
      expect(held.map((h) => h.capability).sort()).toEqual([...spec.capabilities].sort());
    }
  });

  it("reconciles a grant that was added or removed behind the code's back", async () => {
    const editor = await prisma.role.findUniqueOrThrow({ where: { key: "editor" } });
    await prisma.roleCapability.create({
      data: { roleId: editor.id, capability: "orders:manage" },
    });
    await prisma.roleCapability.delete({
      where: { roleId_capability: { roleId: editor.id, capability: "content:manage" } },
    });

    await syncReference(systemRoles);

    const held = await prisma.roleCapability.findMany({
      where: { roleId: editor.id },
      select: { capability: true },
    });
    expect(held.map((h) => h.capability).sort()).toEqual(
      [...SYSTEM_ROLES.find((r) => r.key === "editor")!.capabilities].sort(),
    );
  });

  it("never reconciles a role the operator created", async () => {
    const custom = await prisma.role.create({
      data: { key: "warehouse", name: "Warehouse", level: 40 },
    });
    await prisma.roleCapability.create({
      data: { roleId: custom.id, capability: "orders:manage" },
    });

    await syncReference(systemRoles);

    const held = await prisma.roleCapability.findMany({ where: { roleId: custom.id } });
    expect(held.map((h) => h.capability)).toEqual(["orders:manage"]);
    expect((await prisma.role.findUniqueOrThrow({ where: { key: "warehouse" } })).isSystem).toBe(
      false,
    );
  });

  it("keeps an operator's rename but restores the system flag and the level", async () => {
    await prisma.role.update({
      where: { key: "support" },
      data: { name: "Customer care", isSystem: false, level: 5 },
    });
    await syncReference(systemRoles);

    const support = await prisma.role.findUniqueOrThrow({ where: { key: "support" } });
    expect(support.name).toBe("Customer care"); // the operator's word stands
    expect(support.isSystem).toBe(true); // …but it stays undeletable
    expect(support.level).toBe(40); // …and it cannot be quietly promoted
  });

  it("refuses a duplicated grant — the composite key IS the rule", async () => {
    const editor = await prisma.role.findUniqueOrThrow({ where: { key: "editor" } });
    await expect(
      prisma.roleCapability.create({
        data: { roleId: editor.id, capability: "content:manage" },
      }),
    ).rejects.toThrow();
  });
});

describe("a grant's window leaves a record (#756)", () => {
  it("🔴 records an expiry being set and then removed", async () => {
    // `RoleAssignment.expiresAt` is tracked with its values, and it is the whole
    // of a grant's window. Extending one is a privilege change that left no
    // trace at all — in a file that already captured the grant being given and
    // taken away — and an expiry pushed out is the quietest way to keep a
    // capability somebody was meant to lose.
    const user = await prisma.user.create({
      data: { email: `grant-${Date.now()}@example.test`, role: "ADMIN" },
    });
    const role = await prisma.role.findUniqueOrThrow({ where: { key: "editor" } });
    await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
    // The actor has to OUTRANK the role being bound — a grant cannot be
    // rewritten by somebody it would not let you overrule.
    const actor = await prisma.user.create({
      data: { email: `actor-${Date.now()}@example.test`, role: "ADMIN" },
    });
    await giveSystemRole(actor.id, "super_admin");

    const until = new Date(Date.now() + 7 * 24 * 3600 * 1000);
    await setRoleAssignmentExpiry(user.id, role.id, until, actor.id);

    const bound = await prisma.changeRecord.findMany({
      where: { targetType: "role_assignment" },
      orderBy: { occurredAt: "asc" },
      include: { fields: true },
    });
    const set = bound[bound.length - 1]!.fields.find((f) => f.field === "expiresAt");
    expect(set, "setting an expiry recorded nothing").toBeDefined();
    expect(set!.oldValue, "the grant was unbounded before").toBeNull();
    expect(set!.newValue).not.toBeNull();

    // …and taking it off again, which is the direction that hands somebody a
    // permanent grant and is therefore the one worth being able to evidence.
    await setRoleAssignmentExpiry(user.id, role.id, null, actor.id);

    const after = await prisma.changeRecord.findMany({
      where: { targetType: "role_assignment" },
      orderBy: { occurredAt: "asc" },
      include: { fields: true },
    });
    const cleared = after[after.length - 1]!.fields.find((f) => f.field === "expiresAt");
    expect(cleared!.oldValue, "the record must say what the window WAS").not.toBeNull();
    expect(cleared!.newValue, "…and that it is now unbounded").toBeNull();
  });
});
