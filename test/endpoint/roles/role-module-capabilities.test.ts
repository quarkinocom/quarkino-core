/**
 * A project module's capability can be granted from the panel (#5: F-233).
 *
 * The role schemas listed the core's capabilities only, so a body naming a
 * capability a project module declares was refused by validation before the
 * service, which already asks the composed registry, could look at it. The
 * capability is registered BEFORE the app is built, as a module's would be.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { addTestCapability, defineCapability, removeTestCapability } =
  await import("../../../src/services/authz/capability-registry.js");
const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asBareAdmin } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { systemRoles } = await import("../../../src/services/authz/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

const MODULE_CAPABILITY = "widgets:manage";

let app: FastifyInstance;
let sequence = 0;
const freshKey = () => `mod_${(sequence += 1)}_${Math.floor(Math.random() * 1e6)}`;

beforeAll(async () => {
  addTestCapability(defineCapability({ key: MODULE_CAPABILITY, grantedTo: [] }));
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  removeTestCapability(MODULE_CAPABILITY);
});
beforeEach(async () => {
  await resetDatabase();
  await syncReference(systemRoles);
});

/** An operator who may manage roles and holds the module's capability. */
async function holder(): Promise<{ cookie: string }> {
  const base = await asBareAdmin(app);
  const role = await prisma.role.create({
    data: {
      key: freshKey(),
      name: "Holder",
      level: 60,
      capabilities: {
        create: ["users:manage", MODULE_CAPABILITY].map((capability) => ({ capability })),
      },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: base.id, roleId: role.id } });
  await invalidateUser(base.id);
  return { cookie: base.cookie! };
}

describe("POST /admin/roles — a project module's capability", () => {
  it("🔴 F-233 — is accepted, scoped or not, and stored", async () => {
    const { cookie } = await holder();
    for (const grant of [MODULE_CAPABILITY, `${MODULE_CAPABILITY}@own`]) {
      const key = freshKey();
      const res = await app.inject({
        method: "POST",
        url: "/admin/roles",
        headers: { cookie },
        payload: { key, name: "Widgets", level: 10, capabilities: [grant] },
      });
      expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
      const stored = await prisma.role.findUniqueOrThrow({
        where: { key },
        include: { capabilities: true },
      });
      // A scope is stored beside the bare name, not inside it.
      expect(stored.capabilities.map((row) => row.capability)).toEqual([MODULE_CAPABILITY]);
    }
  });

  it("a capability nobody declares is still refused by the schema", async () => {
    const { cookie } = await holder();
    const key = freshKey();
    const res = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie },
      payload: { key, name: "Ghost", level: 10, capabilities: ["ghosts:manage"] },
    });
    expectError(res, 400, "REQUEST_VALIDATION");
    expect(await prisma.role.count({ where: { key } })).toBe(0);
  });
});

describe("PUT /admin/roles/{id}/capabilities — a project module's capability", () => {
  it("🔴 F-233 — is accepted and replaces the grant set", async () => {
    const { cookie } = await holder();
    const role = await prisma.role.create({ data: { key: freshKey(), name: "Desk", level: 10 } });
    const res = await app.inject({
      method: "PUT",
      url: `/admin/roles/${role.id}/capabilities`,
      headers: { cookie },
      payload: { capabilities: [MODULE_CAPABILITY] },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const rows = await prisma.roleCapability.findMany({ where: { roleId: role.id } });
    expect(rows.map((row) => row.capability)).toEqual([MODULE_CAPABILITY]);
  });
});
