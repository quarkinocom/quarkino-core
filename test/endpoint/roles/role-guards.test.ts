import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The four guards on the grant path (M33 T33.1d).
 *
 * Without these, "edit roles" silently means "become a developer" — so every
 * one is written as a deliberate attempt rather than as a happy path with a
 * negative tacked on. An actor tries each of the four routes on purpose.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asBareAdmin, asDeveloper } = await import("../../helpers/actors.js");
const { systemRoles } = await import("../../../src/services/authz/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { mayImpersonate, assertMayImpersonate, resolveActorAuthority } =
  await import("../../../src/services/authz/guards.js");

let app: FastifyInstance;
let seq = 0;
const freshKey = () => `k_${(seq += 1)}_${Math.floor(Math.random() * 1e6)}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

/**
 * An admin whose authority comes from ROWS rather than from the legacy column,
 * so a test can place them at any level with any grant set — which is what the
 * level guard needs and what `asAdmin` cannot express.
 */
async function actorWithRole(options: {
  level: number;
  capabilities: string[];
  key?: string;
}): Promise<{ cookie: string; id: string; roleId: string }> {
  const base = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: options.key ?? freshKey(),
      name: "Custom",
      level: options.level,
      capabilities: {
        create: options.capabilities.map((raw) => {
          const [capability, scope] = raw.split("@");
          return { capability: capability!, ...(scope ? { scope } : {}) };
        }),
      },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: base.id, roleId: role.id } });
  await invalidateUser(base.id);
  return { cookie: base.cookie, id: base.id, roleId: role.id };
}

describe("guard 1 — nobody grants what they do not hold (T33.1d)", () => {
  it("refuses a role created with a capability the actor lacks", async () => {
    const actor = await actorWithRole({ level: 50, capabilities: ["users:manage"] });

    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: actor.cookie },
      payload: { key: freshKey(), name: "Overreach", capabilities: ["settings:manage"] },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.role.findFirst({ where: { name: "Overreach" } })).toBeNull();
  });

  it("refuses the same capability added to an existing role afterwards", async () => {
    const actor = await actorWithRole({ level: 50, capabilities: ["users:manage"] });
    const target = await prisma.role.create({
      data: { key: freshKey(), name: "Target", level: 10 },
    });

    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${target.id}/capabilities`,
      headers: { cookie: actor.cookie },
      payload: { capabilities: ["settings:manage"] },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.roleCapability.count({ where: { roleId: target.id } })).toBe(0);
  });

  it("🔴 F-304: only what is ADDED is judged — a role that already holds what the actor lacks is still editable", async () => {
    const actor = await actorWithRole({
      level: 50,
      capabilities: ["orders:manage", "users:manage"],
    });
    const target = await prisma.role.create({
      data: {
        key: freshKey(),
        name: "Target",
        level: 10,
        capabilities: { create: [{ capability: "settings:manage" }] },
      },
    });
    const put = (capabilities: string[]) =>
      app.inject({
        method: "PUT",
        url: `/admin/roles/${target.id}/capabilities`,
        headers: { cookie: actor.cookie },
        payload: { capabilities },
      });

    // What it holds stays, and what the actor does hold is added: allowed.
    const kept = await put(["settings:manage", "orders:manage"]);
    expect(kept.statusCode, kept.body.slice(0, 200)).toBe(200);
    expect(
      (await prisma.roleCapability.findMany({ where: { roleId: target.id } }))
        .map((r) => r.capability)
        .sort(),
    ).toEqual(["orders:manage", "settings:manage"]);

    // Adding one the actor lacks is still refused, and nothing moved.
    const beyond = await put(["settings:manage", "orders:manage", "shipping:manage"]);
    expect(beyond.statusCode).toBe(403);
    expect(await prisma.roleCapability.count({ where: { roleId: target.id } })).toBe(2);
  });

  it("🔴 F-304: a scope WIDENED on a capability the actor lacks is judged; one kept or narrowed is not", async () => {
    const actor = await actorWithRole({ level: 50, capabilities: ["users:manage"] });
    const target = await prisma.role.create({
      data: {
        key: freshKey(),
        name: "Target",
        level: 10,
        capabilities: { create: [{ capability: "settings:manage" }] },
      },
    });
    const put = (capabilities: string[]) =>
      app.inject({
        method: "PUT",
        url: `/admin/roles/${target.id}/capabilities`,
        headers: { cookie: actor.cookie },
        payload: { capabilities },
      });
    const scope = async () =>
      (await prisma.roleCapability.findFirstOrThrow({ where: { roleId: target.id } })).scope;

    expect((await put(["settings:manage@own"])).statusCode).toBe(200);
    expect(await scope()).toBe("own");
    // Back out to unscoped is a widening of what the role reaches.
    expect((await put(["settings:manage"])).statusCode).toBe(403);
    expect(await scope()).toBe("own");
  });

  it("allows exactly what the actor does hold", async () => {
    const actor = await actorWithRole({
      level: 50,
      capabilities: ["users:manage", "orders:manage"],
    });
    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: actor.cookie },
      payload: { key: freshKey(), name: "Fine", capabilities: ["orders:manage"], level: 10 },
    });
    expect(res.statusCode).toBe(201);
  });

  it("refuses a super-admin granting a developer-only capability", async () => {
    // The tier ceiling needs no rule of its own: a super-admin does not hold
    // `instance:manage`, so guard 1 already refuses them granting it.
    // A real super-admin, named as one: the claim is precisely that a
    // super-admin does NOT hold `instance:manage`, so the actor has to be the
    // role rather than something that resolved to it (#1014).
    const superAdmin = await asAdmin(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: superAdmin.cookie },
      payload: { key: freshKey(), name: "Root", capabilities: ["instance:manage"] },
    });
    expect(res.statusCode).toBe(403);
  });

  it("lets a developer grant it, because a developer holds it", async () => {
    const dev = await asDeveloper(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: dev.cookie },
      payload: { key: freshKey(), name: "Root", capabilities: ["instance:manage"], level: 90 },
    });
    expect(res.statusCode).toBe(201);
  });
});

describe("guard 1, the install tier — a capability no role holds by default (#5: F-232)", () => {
  // `UNASSIGNED_BY_DEFAULT` is held by no seeded role, developer included, so
  // "grant only what you hold" made every one of them a gate nobody could
  // open. The install tier, which holds `instance:manage`, decides to hand one
  // out; everybody else still grants only what they hold.

  it("🔴 F-232 — the install tier grants one, and the person given the role can use it", async () => {
    const dev = await asDeveloper(app);
    const key = freshKey();
    const created = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: dev.cookie },
      payload: {
        key,
        name: "Auditors",
        level: 10,
        capabilities: ["history:search", "users:manage"],
      },
    });
    expect(created.statusCode, created.body.slice(0, 300)).toBe(201);
    const role = await prisma.role.findUniqueOrThrow({
      where: { key },
      include: { capabilities: true },
    });
    expect(role.capabilities.map((row) => row.capability).sort()).toEqual([
      "history:search",
      "users:manage",
    ]);
    // The grant is an act somebody performed, and the log says who.
    await prisma.auditLog.findFirstOrThrow({
      where: { actorId: dev.id, action: "role.create", targetId: role.id },
    });

    // Assigning it is granting it, and the same tier may.
    const person = await asBareAdmin(app);
    const assigned = await app.inject({
      method: "PUT",
      url: `/admin/users/${person.id}/roles`,
      headers: { cookie: dev.cookie },
      payload: { roleIds: [role.id] },
    });
    expect(assigned.statusCode, assigned.body.slice(0, 300)).toBe(200);
    expect(await prisma.roleAssignment.count({ where: { userId: person.id } })).toBe(1);
    await invalidateUser(person.id);

    const search = await app.inject({
      method: "POST",
      url: "/admin/history/search",
      headers: { cookie: person.cookie! },
      payload: { targetType: "user", field: "status", value: "DISABLED" },
    });
    expect(search.statusCode, search.body.slice(0, 300)).toBe(200);
  });

  it("🔴 F-232 — the install tier adds one to an existing role", async () => {
    const dev = await asDeveloper(app);
    const target = await prisma.role.create({
      data: { key: freshKey(), name: "Support", level: 10 },
    });
    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${target.id}/capabilities`,
      headers: { cookie: dev.cookie },
      payload: { capabilities: ["supervision:read"] },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(
      (await prisma.roleCapability.findMany({ where: { roleId: target.id } })).map(
        (row) => row.capability,
      ),
    ).toEqual(["supervision:read"]);
  });

  it("a super-admin, who does not hold one, still may not grant it", async () => {
    const superAdmin = await asAdmin(app);
    const key = freshKey();
    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: superAdmin.cookie },
      payload: { key, name: "Auditors", level: 10, capabilities: ["history:search"] },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.role.count({ where: { key } })).toBe(0);
  });

  it("the install tier still may not create a role at its own level", async () => {
    const dev = await asDeveloper(app);
    const key = freshKey();
    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: dev.cookie },
      payload: { key, name: "Peer", level: 100, capabilities: ["history:search"] },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.role.count({ where: { key } })).toBe(0);
  });

  it("whoever holds one passes it on like any other capability", async () => {
    const holder = await actorWithRole({
      level: 50,
      capabilities: ["users:manage", "history:search"],
    });
    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: holder.cookie },
      payload: { key: freshKey(), name: "Juniors", level: 10, capabilities: ["history:search"] },
    });
    expect(res.statusCode).toBe(201);
  });
});

describe("guard 2 — an actor may only act on a role below their own (T33.1d)", () => {
  it("refuses editing a role ranked above the actor", async () => {
    const actor = await actorWithRole({ level: 40, capabilities: ["users:manage"] });
    const above = await prisma.role.create({
      data: { key: freshKey(), name: "Above", level: 80 },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/roles/${above.id}`,
      headers: { cookie: actor.cookie },
      payload: { name: "Renamed" },
    });
    expect(res.statusCode).toBe(403);
    expect((await prisma.role.findUniqueOrThrow({ where: { id: above.id } })).name).toBe("Above");
  });

  it("refuses assigning a role ranked above the actor", async () => {
    const actor = await actorWithRole({ level: 40, capabilities: ["users:manage"] });
    const above = await prisma.role.create({
      data: { key: freshKey(), name: "Above", level: 80 },
    });
    const victim = await asBareAdmin(app);

    const res = await app.inject({
      method: "PUT",
      url: `/admin/users/${victim.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [above.id] },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.roleAssignment.count({ where: { userId: victim.id } })).toBe(0);
  });

  it("refuses STRIPPING a role ranked above the actor — the quiet escalation", async () => {
    // Removing the super-admin's role would leave the level-40 operator as the
    // most powerful account standing. Both directions are guarded.
    const actor = await actorWithRole({ level: 40, capabilities: ["users:manage"] });
    const above = await prisma.role.create({
      data: { key: freshKey(), name: "Above", level: 80 },
    });
    const powerful = await asBareAdmin(app);
    await prisma.roleAssignment.create({ data: { userId: powerful.id, roleId: above.id } });

    const res = await app.inject({
      method: "PUT",
      url: `/admin/users/${powerful.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [] },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.roleAssignment.count({ where: { userId: powerful.id } })).toBe(1);
  });

  it("refuses a role CREATED at or above the actor's level", async () => {
    const actor = await actorWithRole({ level: 50, capabilities: ["users:manage"] });
    for (const level of [50, 90]) {
      const res = await app.inject({
        method: "POST",
        url: "/admin/roles",
        headers: { cookie: actor.cookie },
        payload: { key: freshKey(), name: "Ladder", level },
      });
      expect(res.statusCode, `level ${level}`).toBe(403);
    }
  });

  it("refuses PROMOTING a role to the actor's own level", async () => {
    const actor = await actorWithRole({ level: 50, capabilities: ["users:manage"] });
    const below = await prisma.role.create({
      data: { key: freshKey(), name: "Below", level: 10 },
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/roles/${below.id}`,
      headers: { cookie: actor.cookie },
      payload: { level: 50 },
    });
    expect(res.statusCode).toBe(403);
    expect((await prisma.role.findUniqueOrThrow({ where: { id: below.id } })).level).toBe(10);
  });

  it("refuses an actor editing THEIR OWN role — the subtle case", async () => {
    // An operator widening the role they themselves hold is the case a subset
    // check run against the post-edit set would wave through. Their own role is
    // at their own level, so guard 2 refuses it before guard 1 is even reached.
    const actor = await actorWithRole({ level: 50, capabilities: ["users:manage"] });

    const rename = await app.inject({
      method: "PATCH",
      url: `/admin/roles/${actor.roleId}`,
      headers: { cookie: actor.cookie },
      payload: { name: "Promoted" },
    });
    expect(rename.statusCode).toBe(403);

    const widen = await app.inject({
      method: "PUT",
      url: `/admin/roles/${actor.roleId}/capabilities`,
      headers: { cookie: actor.cookie },
      payload: { capabilities: ["users:manage", "orders:manage"] },
    });
    expect(widen.statusCode).toBe(403);
    expect(await prisma.roleCapability.count({ where: { roleId: actor.roleId } })).toBe(1);
  });

  /**
   * The deletion query string (#965).
   *
   * `DELETE /admin/roles/:id?reassignTo=<other>` moves every holder of the
   * deleted role onto the named one. That is an assignment, and until this
   * wave it was the only assignment path in the system that did not run
   * `assertOutranks` — so a level-40 operator could delete a role they owned
   * and land its holders, themselves included, on `developer`.
   *
   * Written as three cases rather than one, because the interesting parts are
   * what did NOT happen: the people did not move, and the role did not go.
   */
  it("refuses reassigning holders ONTO a role ranked above the actor", async () => {
    const actor = await actorWithRole({ level: 40, capabilities: ["users:manage"] });
    const doomed = await prisma.role.create({
      data: { key: freshKey(), name: "Doomed", level: 10 },
    });
    const above = await prisma.role.create({
      data: { key: freshKey(), name: "Above", level: 80 },
    });
    const holder = await asBareAdmin(app);
    await prisma.roleAssignment.create({ data: { userId: holder.id, roleId: doomed.id } });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${doomed.id}?reassignTo=${above.id}`,
      headers: { cookie: actor.cookie },
    });

    expect(res.statusCode).toBe(403);
    // The three things the status code does not say. A guard that refuses
    // after the write has already landed refuses nothing.
    expect(await prisma.roleAssignment.count({ where: { roleId: above.id } })).toBe(0);
    expect(await prisma.roleAssignment.count({ where: { roleId: doomed.id } })).toBe(1);
    expect(await prisma.role.findUnique({ where: { id: doomed.id } })).not.toBeNull();
  });

  it("allows the same reassignment onto a role BELOW the actor", async () => {
    const actor = await actorWithRole({ level: 40, capabilities: ["users:manage"] });
    const doomed = await prisma.role.create({
      data: { key: freshKey(), name: "Doomed", level: 10 },
    });
    const below = await prisma.role.create({
      data: { key: freshKey(), name: "Below", level: 20 },
    });
    const holder = await asBareAdmin(app);
    await prisma.roleAssignment.create({ data: { userId: holder.id, roleId: doomed.id } });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${doomed.id}?reassignTo=${below.id}`,
      headers: { cookie: actor.cookie },
    });

    expect(res.statusCode).toBe(204);
    expect(await prisma.roleAssignment.count({ where: { roleId: below.id } })).toBe(1);
    expect(await prisma.role.findUnique({ where: { id: doomed.id } })).toBeNull();
  });

  it("answers 404 for an unknown target BEFORE it answers 403 for a high one", async () => {
    // The refusal ORDER is a disclosure. If the rank check ran first, a caller
    // could tell a role that outranks them from a role that does not exist by
    // reading the status code — which is a directory of the instance's roles,
    // handed out one guess at a time.
    const actor = await actorWithRole({ level: 40, capabilities: ["users:manage"] });
    const doomed = await prisma.role.create({
      data: { key: freshKey(), name: "Doomed", level: 10 },
    });
    const holder = await asBareAdmin(app);
    await prisma.roleAssignment.create({ data: { userId: holder.id, roleId: doomed.id } });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${doomed.id}?reassignTo=role_does_not_exist`,
      headers: { cookie: actor.cookie },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("guard 3 — a system role's key is an address (T33.1d)", () => {
  it("refuses deleting a system role", async () => {
    await syncReference(systemRoles);
    const dev = await asDeveloper(app);
    const editor = await prisma.role.findUniqueOrThrow({ where: { key: "editor" } });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${editor.id}`,
      headers: { cookie: dev.cookie },
    });
    expect(res.statusCode).toBe(409);
    expect(await prisma.role.findUnique({ where: { id: editor.id } })).not.toBeNull();
  });

  it("refuses re-keying one, even from a service caller that skips the schema", async () => {
    await syncReference(systemRoles);
    const dev = await asDeveloper(app);
    const editor = await prisma.role.findUniqueOrThrow({ where: { key: "editor" } });
    const { updateRoleForAdmin } =
      await import("../../../src/services/authz/role-admin.service.js");

    await expect(updateRoleForAdmin(editor.id, { key: "editors" }, dev.id)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect((await prisma.role.findUniqueOrThrow({ where: { id: editor.id } })).key).toBe("editor");
  });

  it("still lets a system role be renamed — a name is a label", async () => {
    await syncReference(systemRoles);
    const dev = await asDeveloper(app);
    const editor = await prisma.role.findUniqueOrThrow({ where: { key: "editor" } });

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/roles/${editor.id}`,
      headers: { cookie: dev.cookie },
      payload: { name: "Content team" },
    });
    expect(res.statusCode).toBe(200);
    expect((await prisma.role.findUniqueOrThrow({ where: { id: editor.id } })).key).toBe("editor");
  });
});

describe("guard 4 — the instance is never locked out of itself (T33.1d)", () => {
  /**
   * The reachable version of this. An operator who holds `users:manage` but NOT
   * `instance:manage` can still REVOKE it from someone else's role — guard 1
   * governs giving, not taking. If that someone is the last account able to
   * administer the instance, the API would have removed its own administrator.
   */
  async function anInstanceWithExactlyOneAdministrator() {
    const actor = await actorWithRole({ level: 90, capabilities: ["users:manage"] });
    const holder = await asBareAdmin(app);
    const rootRole = await prisma.role.create({
      data: {
        key: freshKey(),
        name: "Root",
        level: 50,
        capabilities: { create: [{ capability: "instance:manage" }] },
      },
    });
    await prisma.roleAssignment.create({ data: { userId: holder.id, roleId: rootRole.id } });
    await invalidateUser(holder.id);
    return { actor, holder, rootRole };
  }

  it("refuses revoking the last instance:manage grant", async () => {
    const { actor, rootRole } = await anInstanceWithExactlyOneAdministrator();

    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${rootRole.id}/capabilities`,
      headers: { cookie: actor.cookie },
      payload: { capabilities: [] },
    });
    expect(res.statusCode).toBe(409);
    // Rolled back: the transaction wrote, counted, and undid itself.
    expect(
      await prisma.roleCapability.count({
        where: { roleId: rootRole.id, capability: "instance:manage" },
      }),
    ).toBe(1);
  });

  it("refuses unassigning the last administrator", async () => {
    const { actor, holder } = await anInstanceWithExactlyOneAdministrator();

    const res = await app.inject({
      method: "PUT",
      url: `/admin/users/${holder.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [] },
    });
    expect(res.statusCode).toBe(409);
    expect(await prisma.roleAssignment.count({ where: { userId: holder.id } })).toBe(1);
  });

  it("refuses deleting the last role that grants it", async () => {
    const { actor, rootRole } = await anInstanceWithExactlyOneAdministrator();
    const spare = await prisma.role.create({ data: { key: freshKey(), name: "Spare", level: 10 } });

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${rootRole.id}?reassignTo=${spare.id}`,
      headers: { cookie: actor.cookie },
    });
    expect(res.statusCode).toBe(409);
    expect(await prisma.role.findUnique({ where: { id: rootRole.id } })).not.toBeNull();
  });

  it("allows the same change when a SECOND administrator exists", async () => {
    const { actor, rootRole } = await anInstanceWithExactlyOneAdministrator();
    const second = await asBareAdmin(app);
    const otherRoot = await prisma.role.create({
      data: {
        key: freshKey(),
        name: "Root two",
        level: 50,
        capabilities: { create: [{ capability: "instance:manage" }] },
      },
    });
    await prisma.roleAssignment.create({ data: { userId: second.id, roleId: otherRoot.id } });
    await invalidateUser(second.id);

    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${rootRole.id}/capabilities`,
      headers: { cookie: actor.cookie },
      payload: { capabilities: [] },
    });
    expect(res.statusCode).toBe(200);
  });

  it("does not blockade an instance that never had an administrator", async () => {
    // The rule is "no change may REMOVE the last holder", not "there must always
    // be one". A fresh install with no developer provisioned would otherwise
    // have every role write refused — a worse lock-out than the one prevented.
    expect(
      await prisma.user.count({
        where: {
          roleAssignments: {
            some: { role: { capabilities: { some: { capability: "instance:manage" } } } },
          },
        },
      }),
    ).toBe(0);

    const actor = await actorWithRole({ level: 90, capabilities: ["users:manage"] });
    const role = await prisma.role.create({ data: { key: freshKey(), name: "Any", level: 10 } });
    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${role.id}/capabilities`,
      headers: { cookie: actor.cookie },
      payload: { capabilities: [] },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("the audit answers WHAT changed, not that something did (IDEA-33.5)", () => {
  it("records actor, action, target role and the before/after grant sets", async () => {
    const actor = await actorWithRole({
      level: 90,
      capabilities: ["users:manage", "orders:manage", "content:manage"],
    });
    const role = await prisma.role.create({
      data: {
        key: freshKey(),
        name: "Desk",
        level: 10,
        capabilities: { create: [{ capability: "content:manage" }] },
      },
    });

    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${role.id}/capabilities`,
      headers: { cookie: actor.cookie },
      payload: { capabilities: ["orders:manage"] },
    });
    expect(res.statusCode).toBe(200);

    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "role.capabilities_change", targetId: role.id },
      orderBy: { createdAt: "desc" },
    });
    expect(entry.actorId).toBe(actor.id);
    expect(entry.targetType).toBe("role");
    expect(entry.metadata).toMatchObject({
      before: ["content:manage"],
      after: ["orders:manage"],
      granted: ["orders:manage"],
      revoked: ["content:manage"],
    });
  });

  it("records a role creation and an assignment with their actor", async () => {
    const actor = await actorWithRole({ level: 90, capabilities: ["users:manage"] });
    const created = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: actor.cookie },
      payload: { key: freshKey(), name: "Desk", level: 10 },
    });
    const roleId = created.json().role.id;
    const target = await asBareAdmin(app);
    await app.inject({
      method: "PUT",
      url: `/admin/users/${target.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [roleId] },
    });

    const create = await prisma.auditLog.findFirstOrThrow({
      where: { action: "role.create", targetId: roleId },
    });
    expect(create.actorId).toBe(actor.id);

    const assign = await prisma.auditLog.findFirstOrThrow({
      where: { action: "user.roles_change", targetId: target.id },
    });
    expect(assign.actorId).toBe(actor.id);
    expect(assign.metadata).toMatchObject({ roleIds: [roleId] });
  });
});

/**
 * Guard 5 — may A impersonate B (#154, for M34 T34.1b).
 *
 * There is no endpoint yet: T34.1b writes it, and this exists so that when it
 * does, the comparison it calls is already proved. The guard is driven over
 * REAL rows through `resolveActorAuthority`, because the risk is not the
 * comparison — it is whether the level and the capability set that reach it are
 * the ones the database holds.
 */
describe("guard 5 — may A impersonate B (#154)", () => {
  const authorityOf = (id: string) => resolveActorAuthority(id);

  it("allows an actor to act as somebody ranked strictly below them", async () => {
    const actor = await actorWithRole({ level: 50, capabilities: ["users:manage"] });
    const target = await actorWithRole({ level: 40, capabilities: ["orders:manage"] });

    expect(mayImpersonate(await authorityOf(actor.id), await authorityOf(target.id))).toBe(
      "allowed",
    );
  });

  it("refuses an EQUAL rank — two peers impersonating each other defeats attribution", async () => {
    const actor = await actorWithRole({ level: 40, capabilities: ["users:manage"] });
    const peer = await actorWithRole({ level: 40, capabilities: ["orders:manage"] });

    expect(mayImpersonate(await authorityOf(actor.id), await authorityOf(peer.id))).toBe(
      "not_outranked",
    );
    // And the other way round, so the answer is not an artefact of the order.
    expect(mayImpersonate(await authorityOf(peer.id), await authorityOf(actor.id))).toBe(
      "not_outranked",
    );
  });

  it("refuses somebody ranked above", async () => {
    const actor = await actorWithRole({ level: 30, capabilities: ["users:manage"] });
    const senior = await actorWithRole({ level: 80, capabilities: ["users:manage"] });

    expect(mayImpersonate(await authorityOf(actor.id), await authorityOf(senior.id))).toBe(
      "not_outranked",
    );
  });

  it("refuses yourself, however high you rank", async () => {
    const actor = await actorWithRole({ level: 100, capabilities: ["instance:manage"] });
    expect(mayImpersonate(await authorityOf(actor.id), await authorityOf(actor.id))).toBe("self");
  });

  it("allows an account holding no role at all — a customer ranks at zero", async () => {
    const actor = await actorWithRole({ level: 40, capabilities: ["users:manage"] });
    const customer = await asBareAdmin(app);

    expect(mayImpersonate(await authorityOf(actor.id), await authorityOf(customer.id))).toBe(
      "allowed",
    );
  });

  describe("the install tier is never impersonable", () => {
    it("refuses it even to an actor ranked above the developer role", async () => {
      // Nobody outranks 100 in practice; this actor does, so the refusal
      // cannot be the level comparison in disguise.
      const actor = await actorWithRole({ level: 200, capabilities: ["users:manage"] });
      const developer = await actorWithRole({ level: 100, capabilities: ["instance:manage"] });

      expect(mayImpersonate(await authorityOf(actor.id), await authorityOf(developer.id))).toBe(
        "install_tier_is_never_impersonable",
      );
    });

    it("keys on the CAPABILITY, not on the role's name", async () => {
      // The probe against an implementation that looked for `key === "developer"`.
      // A role called "Helpdesk" that grants `locales:manage` is an install-tier
      // account whatever it is called.
      const actor = await actorWithRole({ level: 200, capabilities: ["users:manage"] });
      const disguised = await actorWithRole({
        level: 10,
        capabilities: ["locales:manage"],
        key: "helpdesk",
      });

      expect(mayImpersonate(await authorityOf(actor.id), await authorityOf(disguised.id))).toBe(
        "install_tier_is_never_impersonable",
      );
    });
  });

  it("refuses with ONE message, which does not disclose the target's rank", async () => {
    const actor = await actorWithRole({ level: 30, capabilities: ["users:manage"] });
    const senior = await actorWithRole({ level: 80, capabilities: ["users:manage"] });
    const [a, s] = [await authorityOf(actor.id), await authorityOf(senior.id)];

    expect(() => assertMayImpersonate(a, s)).toThrow();
    try {
      assertMayImpersonate(a, s);
    } catch (error) {
      const thrown = error as { messageKey?: string; params?: Record<string, string> };
      expect(thrown.messageKey).toBe("impersonation.not_permitted_against_this_account");
      // The grant-path guards name the level in their message; this one must
      // not, or a refusal becomes a way to read the org chart.
      expect(JSON.stringify(thrown.params ?? {})).not.toContain("80");
    }

    // And it stays silent when the answer is yes, so the throw above is the
    // guard rather than the function refusing everything.
    const junior = await actorWithRole({ level: 10, capabilities: [] });
    const juniorAuthority = await authorityOf(junior.id);
    expect(() => assertMayImpersonate(a, juniorAuthority)).not.toThrow();
  });
});
