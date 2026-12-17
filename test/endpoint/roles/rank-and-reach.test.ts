import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * #5, the grant path (F-025, F-026, F-027, F-033): what an operator may hand
 * out, to whom, and what a role's deletion does to the grants it moves.
 */

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asBareAdmin } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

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

let sequence = 0;
async function role(level: number, capabilities: string[] = []): Promise<string> {
  sequence += 1;
  const created = await prisma.role.create({
    data: { key: `rank_${sequence}_${Math.floor(Math.random() * 1e6)}`, name: "Role", level },
  });
  if (capabilities.length > 0) {
    await prisma.roleCapability.createMany({
      data: capabilities.map((capability) => ({ roleId: created.id, capability })),
    });
  }
  return created.id;
}

/** An operator with `users:manage`, and the level their role sits at. */
async function operator() {
  const actor = await asAdmin(app, ["users:manage"]);
  const { role: held } = await prisma.roleAssignment.findFirstOrThrow({
    where: { userId: actor.id },
    select: { role: { select: { level: true } } },
  });
  return { ...actor, level: held.level };
}

async function grant(userId: string, roleId: string, expiresAt: Date | null = null) {
  await prisma.roleAssignment.create({ data: { userId, roleId, expiresAt } });
  await invalidateUser(userId);
}

describe("PATCH /admin/users/{id}/role — 🔴 F-025: promoting an account outranks the grants it kept", () => {
  it("a lower operator cannot revive a demoted senior with a password of their choice", async () => {
    const actor = await operator();
    const senior = await prisma.user.create({ data: { email: "demoted-senior@x.com" } });
    await grant(senior.id, await role(actor.level + 10));

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${senior.id}/role`,
      headers: { cookie: actor.cookie },
      payload: { role: "ADMIN", password: "a-fresh-strong-passphrase" },
    });
    expect(res.statusCode).toBe(403);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: senior.id } });
    expect(row.role).toBe("CUSTOMER");
    expect(row.passwordHash).toBeNull();
  });

  it("an account holding nothing above the actor is still promoted", async () => {
    const actor = await operator();
    const junior = await prisma.user.create({ data: { email: "junior@x.com" } });
    await grant(junior.id, await role(actor.level - 10));

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/users/${junior.id}/role`,
      headers: { cookie: actor.cookie },
      payload: { role: "ADMIN", password: "a-fresh-strong-passphrase" },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("PUT /admin/users/{id}/roles — 🔴 F-026: handing out a role hands out what it carries", () => {
  it("a role ranked below the actor but carrying a capability they lack is refused", async () => {
    const actor = await operator();
    const target = await asBareAdmin(app);
    const carrying = await role(actor.level - 10, ["instance:manage"]);

    const res = await app.inject({
      method: "PUT",
      url: `/admin/users/${target.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [carrying] },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.roleAssignment.count({ where: { userId: target.id } })).toBe(0);
  });

  it("a role the actor already gave stays when the set is replaced", async () => {
    // Keeping a grant gives nothing: a set that still names it is not refused
    // for what it carries, or an operator could never edit such a person's roles.
    const actor = await operator();
    const target = await asBareAdmin(app);
    const carrying = await role(actor.level - 10, ["instance:manage"]);
    const plain = await role(actor.level - 10, ["users:manage"]);
    await grant(target.id, carrying);

    const res = await app.inject({
      method: "PUT",
      url: `/admin/users/${target.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [carrying, plain] },
    });
    expect(res.statusCode).toBe(200);
  });

  it("reassigning a deleted role's people onto a role carrying more than the actor is refused", async () => {
    const actor = await operator();
    const leaving = await role(actor.level - 10);
    const richer = await role(actor.level - 10, ["instance:manage"]);
    await grant((await asBareAdmin(app)).id, leaving);

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${leaving}?reassignTo=${richer}`,
      headers: { cookie: actor.cookie },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.role.count({ where: { id: leaving } })).toBe(1);
  });
});

describe("PATCH /admin/users/{id}/roles/{roleId} — 🔴 F-026: a later end date hands out more of the role", () => {
  it("extending a grant carrying a capability the actor lacks is refused; bringing it nearer is not", async () => {
    const actor = await operator();
    const target = await asBareAdmin(app);
    const carrying = await role(actor.level - 10, ["instance:manage"]);
    const friday = new Date(Date.now() + 3 * 86_400_000);
    await grant(target.id, carrying, friday);

    for (const expiresAt of ["2099-01-01T00:00:00.000Z", null]) {
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/users/${target.id}/roles/${carrying}`,
        headers: { cookie: actor.cookie },
        payload: { expiresAt },
      });
      expect(res.statusCode, String(expiresAt)).toBe(403);
    }
    const nearer = await app.inject({
      method: "PATCH",
      url: `/admin/users/${target.id}/roles/${carrying}`,
      headers: { cookie: actor.cookie },
      payload: { expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    });
    expect(nearer.statusCode).toBe(200);
  });
});

describe("GET /admin/users/{id}/roles — 🔴 F-027: an erased account has no roles to read or replace", () => {
  it("answers 404 for both", async () => {
    const actor = await operator();
    const erased = await asBareAdmin(app);
    await prisma.user.update({ where: { id: erased.id }, data: { deletedAt: new Date() } });

    const read = await app.inject({
      method: "GET",
      url: `/admin/users/${erased.id}/roles`,
      headers: { cookie: actor.cookie },
    });
    expect(read.statusCode).toBe(404);

    const replace = await app.inject({
      method: "PUT",
      url: `/admin/users/${erased.id}/roles`,
      headers: { cookie: actor.cookie },
      payload: { roleIds: [await role(actor.level - 10)] },
    });
    expect(replace.statusCode).toBe(404);
    expect(await prisma.roleAssignment.count({ where: { userId: erased.id } })).toBe(0);
  });
});

describe("DELETE /admin/roles/{id} — 🔴 F-033: a reassignment keeps each grant's end date, and moves no lapsed one", () => {
  it("a bounded grant stays bounded, a lapsed one is not revived", async () => {
    const actor = await operator();
    const leaving = await role(actor.level - 10);
    const onto = await role(actor.level - 10);
    const [contractor, former] = [await asBareAdmin(app), await asBareAdmin(app)];
    const friday = new Date(Date.now() + 3 * 86_400_000);
    await grant(contractor.id, leaving, friday);
    await grant(former.id, leaving, new Date(Date.now() - 86_400_000));

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/roles/${leaving}?reassignTo=${onto}`,
      headers: { cookie: actor.cookie },
    });
    expect(res.statusCode).toBe(204);

    const moved = await prisma.roleAssignment.findMany({ where: { roleId: onto } });
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatchObject({ userId: contractor.id, expiresAt: friday });
  });
});
