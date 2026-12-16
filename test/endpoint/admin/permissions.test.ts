import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * `GET /admin/permissions` — the matrix the panel renders (M33 T33.2d).
 *
 * Two properties carry this endpoint. A content type created a moment ago is in
 * the answer, because that is what makes "add a type from the panel" a complete
 * act rather than one that needs a deploy. And the developer tier is FLAGGED
 * rather than omitted: a caller who cannot see why a permission is absent is a
 * caller who files a bug.
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, giveSystemRole } = await import("../../helpers/actors.js");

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

interface Catalog {
  groups: {
    key: string;
    label: string;
    resources: {
      key: string;
      label: string;
      developerOnly: boolean;
      actions: { key: string; label: string; permission: string }[];
    }[];
  }[];
}

async function fetchCatalog(
  cookie: string,
  query = "",
): Promise<{
  body: Catalog;
  res: ReturnType<FastifyInstance["inject"]> extends Promise<infer R> ? R : never;
}> {
  const res = await app.inject({
    method: "GET",
    url: `/admin/permissions${query}`,
    headers: { cookie },
  });
  return { body: res.json() as Catalog, res };
}

const allResources = (c: Catalog) => c.groups.flatMap((g) => g.resources);

describe("GET /admin/permissions — the catalog the panel renders (M33 T33.2d)", () => {
  it("serves the grouped matrix to a holder of roles.view", async () => {
    const admin = await asAdmin(app, []);
    await giveSystemRole(admin.id, "super_admin");
    const { body, res } = await fetchCatalog(admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(body.groups.length).toBeGreaterThan(3);
    const orders = allResources(body).find((r) => r.key === "orders");
    expect(orders).toBeDefined();
    expect(orders!.actions.map((a) => a.permission)).toContain("orders.process");
  });

  it("is closed to a guest and to an admin who may not see roles", async () => {
    expect((await app.inject({ method: "GET", url: "/admin/permissions" })).statusCode).toBe(401);

    const weak = await asAdminWithout(app, "users:manage");
    const res = await app.inject({
      method: "GET",
      url: "/admin/permissions",
      headers: { cookie: weak.cookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it("FLAGS the developer tier rather than omitting it", async () => {
    // A super-admin does not hold the install tier, and still sees that it
    // exists — the panel decides whether to hide the row or disable it.
    const admin = await asAdmin(app, []);
    await giveSystemRole(admin.id, "super_admin");
    const { body } = await fetchCatalog(admin.cookie);

    const instance = allResources(body).find((r) => r.key === "instance");
    expect(instance, "instance must be present, not omitted").toBeDefined();
    expect(instance!.developerOnly).toBe(true);
    expect(allResources(body).find((r) => r.key === "orders")!.developerOnly).toBe(false);
  });

  it("includes a content type created a moment ago — no restart, no migration", async () => {
    const admin = await asAdmin(app, []);
    await giveSystemRole(admin.id, "super_admin");

    const before = await fetchCatalog(admin.cookie);
    expect(allResources(before.body).some((r) => r.key === "content.invented_now")).toBe(false);

    await prisma.contentType.create({
      data: { key: "invented_now", name: "Invented now", kind: "COLLECTION" },
    });

    const after = await fetchCatalog(admin.cookie);
    const fresh = allResources(after.body).find((r) => r.key === "content.invented_now");
    expect(fresh, "a type created after boot must appear").toBeDefined();
    expect(fresh!.actions.map((a) => a.permission)).toContain("content.invented_now.publish");
    // Its label is the operator's own word for it, not a catalog string.
    expect(fresh!.label).toBe("Invented now");
  });

  it("localises the structural labels, and sets Content-Language", async () => {
    const admin = await asAdmin(app, []);
    await giveSystemRole(admin.id, "super_admin");

    const en = await fetchCatalog(admin.cookie);
    const fa = await fetchCatalog(admin.cookie, "?locale=fa");

    expect(fa.res.headers["content-language"]).toBe("fa");

    const orderLabel = (c: Catalog) => allResources(c).find((r) => r.key === "orders")!.label;
    expect(orderLabel(en.body)).toBe("Orders");
    expect(orderLabel(fa.body)).toBe("سفارش‌ها");

    const viewLabel = (c: Catalog) =>
      allResources(c)
        .find((r) => r.key === "orders")!
        .actions.find((a) => a.key === "view")!.label;
    expect(viewLabel(en.body)).toBe("View");
    expect(viewLabel(fa.body)).toBe("مشاهده");
  });

  it("degrades a missing translation to the baseline, never to a key or a 500", async () => {
    const admin = await asAdmin(app, []);
    await giveSystemRole(admin.id, "super_admin");
    // An unknown locale must not blank the grid.
    const { body, res } = await fetchCatalog(admin.cookie, "?locale=zz");
    expect(res.statusCode).toBe(200);
    const orders = allResources(body).find((r) => r.key === "orders")!;
    expect(orders.label).toBe("Orders");
    for (const action of orders.actions) {
      expect(action.label, action.key).not.toMatch(/^authz\./);
      expect(action.label.trim()).not.toBe("");
    }
  });

  it("every permission it advertises is one the catalog would accept", async () => {
    // The grid is what an operator clicks to build a role. A permission on it
    // that the boot guard would reject is a role nobody can save.
    const { isDeclaredPermission } = await import("../../../src/services/authz/catalog.js");
    const admin = await asAdmin(app, []);
    await giveSystemRole(admin.id, "super_admin");
    await prisma.contentType.create({
      data: { key: "essay", name: "Essay", kind: "COLLECTION" },
    });

    const { body } = await fetchCatalog(admin.cookie);
    for (const resource of allResources(body)) {
      for (const action of resource.actions) {
        expect(isDeclaredPermission(action.permission), action.permission).toBe(true);
      }
    }
  });
});
