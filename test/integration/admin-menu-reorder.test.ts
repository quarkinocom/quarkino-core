import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T12.4 — reorder within a parent + reparent (deeper cases).

describe("admin menu reorder + reparent (T12.4)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let menuId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    menuId = (await prisma.menu.create({ data: { slug: "header", name: "Header" } })).id;
  });

  const H = () => ({ cookie: adminCookie });
  const reorder = (body: object) =>
    app.inject({
      method: "PATCH",
      url: `/admin/menus/${menuId}/items/reorder`,
      headers: H(),
      payload: body,
    });

  async function mkItem(label: string, sortOrder: number, parentId: string | null = null) {
    return prisma.menuItem.create({
      data: { menuId, label, href: `/${label}`, sortOrder, parentId },
    });
  }

  it("reorders root siblings and reflects the new order in the tree", async () => {
    const a = await mkItem("a", 0);
    const b = await mkItem("b", 1);
    const c = await mkItem("c", 2);

    const res = await reorder({ orderedItemIds: [c.id, a.id, b.id] });
    expect(res.statusCode).toBe(200);
    expect(res.json().menu.items.map((i: { label: string }) => i.label)).toEqual(["c", "a", "b"]);

    const rows = await prisma.menuItem.findMany({ where: { menuId } });
    const byId = new Map(rows.map((r) => [r.id, r.sortOrder]));
    expect(byId.get(c.id)).toBe(0);
    expect(byId.get(a.id)).toBe(1);
    expect(byId.get(b.id)).toBe(2);
  });

  it("rejects a reorder list with a foreign parent's id (400, atomic — no partial write)", async () => {
    const a = await mkItem("a", 0);
    const b = await mkItem("b", 1);
    const parent = await mkItem("p", 2);
    const nested = await mkItem("n", 0, parent.id); // under a different parent

    const res = await reorder({ orderedItemIds: [b.id, a.id, nested.id] });
    expect(res.statusCode).toBe(400);

    // nothing changed
    const rows = await prisma.menuItem.findMany({ where: { menuId } });
    const byId = new Map(rows.map((r) => [r.id, r.sortOrder]));
    expect(byId.get(a.id)).toBe(0);
    expect(byId.get(b.id)).toBe(1);
  });

  it("reorders a specific parent's children (scoped by parentId)", async () => {
    const parent = await mkItem("p", 0);
    const x = await mkItem("x", 0, parent.id);
    const y = await mkItem("y", 1, parent.id);

    const res = await reorder({ parentId: parent.id, orderedItemIds: [y.id, x.id] });
    expect(res.statusCode).toBe(200);
    const tree = res.json().menu.items;
    expect(tree[0].children.map((c: { label: string }) => c.label)).toEqual(["y", "x"]);
  });

  it("reparents a subtree to a valid new parent; rejects a reparent that would exceed depth", async () => {
    // a → a1 (subtree height 1); b is a root
    const a = await mkItem("a", 0);
    const a1 = await mkItem("a1", 0, a.id);
    const b = await mkItem("b", 1);
    const b1 = await mkItem("b1", 0, b.id); // b now at height 1 too

    // move a (height 1) under b (level 1) → deepest at level 3, ok
    const ok = await app.inject({
      method: "PATCH",
      url: `/admin/menus/${menuId}/items/${a.id}`,
      headers: H(),
      payload: { parentId: b.id },
    });
    expect(ok.statusCode).toBe(200);
    expect((await prisma.menuItem.findUniqueOrThrow({ where: { id: a.id } })).parentId).toBe(b.id);
    expect((await prisma.menuItem.findUniqueOrThrow({ where: { id: a1.id } })).parentId).toBe(a.id);

    // now move a (still height 1) under b1 (which is at level 2) → deepest level 4 → 400
    const tooDeep = await app.inject({
      method: "PATCH",
      url: `/admin/menus/${menuId}/items/${a.id}`,
      headers: H(),
      payload: { parentId: b1.id },
    });
    expect(tooDeep.statusCode).toBe(400);
  });

  it("guards RBAC: a SUPPORT admin cannot reorder (403)", async () => {
    const a = await mkItem("a", 0);
    const support = await prisma.user.create({
      data: { email: "s@x.com", role: "ADMIN" },
    });
    await giveSystemRole(support.id, "support");
    const cookie = `access_token=${app.jwt.sign({ userId: support.id })}`;
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/menus/${menuId}/items/reorder`,
      headers: { cookie },
      payload: { orderedItemIds: [a.id] },
    });
    expect(res.statusCode).toBe(403);
  });
});
