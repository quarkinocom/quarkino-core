import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  mediaRegenerationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asBareAdmin } = await import("../../helpers/actors.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { seedStorageConfig } =
  await import("../../../src/repositories/storage/storage-config.repository.js");

/**
 * The storage capabilities through the role editor (#178, decision 5).
 *
 * They stay with `super_admin` and `developer` by default, and are grantable
 * to any other role like every capability: listed in the editor's catalogue,
 * not developer-only, granted by `PUT /admin/roles/{id}/capabilities`, and
 * then honoured by the storage routes for the role's holders.
 *
 *   R1. the catalogue lists each, held by default by the developer and the
 *       super-admin only, and none is developer-only.
 *   R2. 🔴 a super-admin grants them to a role of their own; its holder is
 *       refused before and let in after, and only for what was granted.
 */

const STORAGE = ["storage:status", "storage:configure", "storage:migrate", "media:private_link"];

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ storageRuntime: false });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedStorageConfig("local");
});

describe("GET /admin/roles/capabilities — R1, the storage capabilities listed", () => {
  it("lists every storage capability, held by default by the developer and the super-admin", async () => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/roles/capabilities",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    const rows = res.json().capabilities as {
      key: string;
      grantedTo: string[];
      developerOnly: boolean;
    }[];
    for (const key of STORAGE) {
      const row = rows.find((r) => r.key === key);
      expect(row, key).toBeDefined();
      expect([...row!.grantedTo].sort(), key).toEqual(["developer", "super_admin"]);
      expect(row!.developerOnly, key).toBe(false);
    }
  });
});

describe("PUT /admin/roles/{id}/capabilities — R2, granting them to another role", () => {
  it("🔴 a role granted storage:status reads the status, and only that", async () => {
    const admin = await asAdmin(app);
    const created = await app.inject({
      method: "POST",
      url: "/admin/roles",
      headers: { cookie: admin.cookie },
      payload: { key: `ops_${Date.now()}`, name: "Operations", capabilities: [] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const roleId = created.json().role.id as string;

    const holder = await asBareAdmin(app);
    await prisma.roleAssignment.create({ data: { userId: holder.id, roleId } });
    await invalidateUser(holder.id);
    const status = () =>
      app.inject({
        method: "GET",
        url: "/admin/storage/status",
        headers: { cookie: holder.cookie },
      });
    const locations = () =>
      app.inject({
        method: "PUT",
        url: "/admin/storage/private-location",
        headers: { cookie: holder.cookie },
        payload: { location: null },
      });
    expect((await status()).statusCode).toBe(403);

    const granted = await app.inject({
      method: "PUT",
      url: `/admin/roles/${roleId}/capabilities`,
      headers: { cookie: admin.cookie },
      payload: { capabilities: ["storage:status"] },
    });
    expect(granted.statusCode, granted.body).toBe(200);
    expect(granted.json().role.capabilities).toContain("storage:status");
    const stored = await prisma.roleCapability.findMany({ where: { roleId } });
    expect(stored.map((row) => row.capability)).toEqual(["storage:status"]);

    expect((await status()).statusCode).toBe(200);
    expect((await locations()).statusCode).toBe(403);

    const configure = await app.inject({
      method: "PUT",
      url: `/admin/roles/${roleId}/capabilities`,
      headers: { cookie: admin.cookie },
      payload: { capabilities: ["storage:status", "storage:configure", "storage:migrate"] },
    });
    expect(configure.statusCode, configure.body).toBe(200);
    expect((await locations()).statusCode).toBe(200);
    const migrations = await app.inject({
      method: "GET",
      url: "/admin/storage/migrations",
      headers: { cookie: holder.cookie },
    });
    expect(migrations.statusCode, migrations.body).toBe(200);
  });
});
