import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { systemRoles } = await import("../../../src/services/authz/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");

/**
 * F-303: a system role's grants, level and sort order are the instance's, and the next
 * sync of the reference data writes them back. An edit answered 200 and lasted until the
 * next deploy, so the panel could not tell a change that held from one that did not.
 * Name and description are the operator's once written, and stay editable.
 */

let app: FastifyInstance;
let cookie: string;
let supportId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await syncReference(systemRoles);
  cookie = (await asAdmin(app)).cookie!;
  supportId = (await prisma.role.findFirstOrThrow({ where: { key: "support" } })).id;
});

const patch = (id: string, payload: object) =>
  app.inject({ method: "PATCH", url: `/admin/roles/${id}`, headers: { cookie }, payload });
const put = (id: string, capabilities: string[]) =>
  app.inject({
    method: "PUT",
    url: `/admin/roles/${id}/capabilities`,
    headers: { cookie },
    payload: { capabilities },
  });
const stored = () => prisma.role.findUniqueOrThrow({ where: { id: supportId } });

describe("PATCH /admin/roles/{id} — F-303: a system role's converging fields are refused", () => {
  it("🔴 F-303: S1 a level or a sort order that the next sync would undo is a 409, and nothing changes", async () => {
    const before = await stored();

    const level = await patch(supportId, { level: before.level - 5 });
    expect(expectError(level, 409).key).toBe("role.system_role_edit_would_be_undone");
    const order = await patch(supportId, { sortOrder: before.sortOrder + 7 });
    expect(expectError(order, 409).key).toBe("role.system_role_edit_would_be_undone");

    const after = await stored();
    expect([after.level, after.sortOrder]).toEqual([before.level, before.sortOrder]);
  });

  it("S2 the name and the description persist, and a level sent unchanged is no edit", async () => {
    const before = await stored();

    const res = await patch(supportId, {
      name: "Helpdesk",
      description: "First line",
      level: before.level,
      sortOrder: before.sortOrder,
    });

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(await stored()).toMatchObject({ name: "Helpdesk", description: "First line" });
  });

  it("S3 a custom role's level and sort order stay editable", async () => {
    const made = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie },
      payload: { key: "desk", name: "Desk", level: 10, sortOrder: 1, capabilities: [] },
    });
    expect(made.statusCode, made.body.slice(0, 200)).toBe(201);
    const id = made.json().role.id as string;

    const res = await patch(id, { level: 20, sortOrder: 9 });

    expect(res.statusCode).toBe(200);
    expect(await prisma.role.findUniqueOrThrow({ where: { id } })).toMatchObject({
      level: 20,
      sortOrder: 9,
    });
  });
});

describe("PUT /admin/roles/{id}/capabilities — F-303: a system role's grants are refused", () => {
  it("🔴 F-303: S1 another set is a 409 and the grants stand; the set it already has is no edit", async () => {
    const held = (await prisma.roleCapability.findMany({ where: { roleId: supportId } })).map(
      (row) => row.capability,
    );
    expect(held.length).toBeGreaterThan(0);

    const changed = await put(supportId, held.slice(1));
    expect(expectError(changed, 409).key).toBe("role.system_role_edit_would_be_undone");
    expect(await prisma.roleCapability.count({ where: { roleId: supportId } })).toBe(held.length);

    expect((await put(supportId, held)).statusCode).toBe(200);
  });
});
