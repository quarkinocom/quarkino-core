import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T12.2 — admin menu CRUD.

describe("admin menu CRUD (T12.2)", () => {
  let app: FastifyInstance;
  let adminCookie: string;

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
  });

  const H = () => ({ cookie: adminCookie });
  const create = (payload: object) =>
    app.inject({ method: "POST", url: "/admin/menus", headers: H(), payload });

  it("creates a menu (201), rejects a duplicate slug (409) and a malformed slug (400)", async () => {
    const res = await create({ slug: "header", name: "Header", location: "header" });
    expect(res.statusCode).toBe(201);
    expect(res.json().menu).toMatchObject({ slug: "header", layout: "STANDARD", isActive: true });

    expect((await create({ slug: "header", name: "Header 2" })).statusCode).toBe(409);
    expect((await create({ slug: "Header Menu", name: "Bad" })).statusCode).toBe(400);
  });

  it("returns a menu with its assembled item tree", async () => {
    const menu = await prisma.menu.create({ data: { slug: "main", name: "Main" } });
    const shop = await prisma.menuItem.create({
      data: { menuId: menu.id, label: "Shop", href: "/shop", sortOrder: 0 },
    });
    await prisma.menuItem.create({
      data: { menuId: menu.id, parentId: shop.id, label: "Bags", href: "/shop/bags", sortOrder: 1 },
    });
    await prisma.menuItem.create({
      data: { menuId: menu.id, parentId: shop.id, label: "New", href: "/shop/new", sortOrder: 0 },
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/menus/${menu.id}`,
      headers: H(),
    });
    expect(res.statusCode).toBe(200);
    const tree = res.json().menu.items;
    expect(tree).toHaveLength(1);
    expect(tree[0].label).toBe("Shop");
    expect(tree[0].children.map((c: { label: string }) => c.label)).toEqual(["New", "Bags"]);
  });

  it("lists menus, updates mutable fields, and deletes (cascading items)", async () => {
    await create({ slug: "footer", name: "Footer" });
    const list = await app.inject({ method: "GET", url: "/admin/menus", headers: H() });
    expect(list.json().menus).toHaveLength(1);

    const menu = await prisma.menu.findUniqueOrThrow({ where: { slug: "footer" } });
    await prisma.menuItem.create({ data: { menuId: menu.id, label: "Terms", href: "/terms" } });

    const patch = await app.inject({
      method: "PATCH",
      url: `/admin/menus/${menu.id}`,
      headers: H(),
      payload: { name: "Site footer", layout: "MULTI_COLUMN", isActive: false },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().menu).toMatchObject({
      name: "Site footer",
      layout: "MULTI_COLUMN",
      isActive: false,
      slug: "footer",
    });

    const del = await app.inject({
      method: "DELETE",
      url: `/admin/menus/${menu.id}`,
      headers: H(),
    });
    expect(del.statusCode).toBe(204);
    expect(await prisma.menu.count()).toBe(0);
    expect(await prisma.menuItem.count()).toBe(0);
  });

  it("404s an unknown menu on GET/PATCH/DELETE", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/admin/menus/nope", headers: H() })).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/admin/menus/nope",
          headers: H(),
          payload: { name: "x" },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "DELETE", url: "/admin/menus/nope", headers: H() })).statusCode,
    ).toBe(404);
  });

  it("audits every mutation", async () => {
    const res = await create({ slug: "nav", name: "Nav" });
    const id = res.json().menu.id;
    await app.inject({
      method: "PATCH",
      url: `/admin/menus/${id}`,
      headers: H(),
      payload: { name: "Nav 2" },
    });
    await app.inject({ method: "DELETE", url: `/admin/menus/${id}`, headers: H() });

    const actions = (await prisma.auditLog.findMany({ where: { targetType: "menu" } })).map(
      (a) => a.action,
    );
    expect(actions).toEqual(expect.arrayContaining(["menu.create", "menu.update", "menu.delete"]));
  });

  it("guards the surface: 401 unauthenticated, 403 for a non-menus admin (SUPPORT)", async () => {
    expect((await app.inject({ method: "GET", url: "/admin/menus" })).statusCode).toBe(401);

    const support = await prisma.user.create({
      data: { email: "support@x.com", role: "ADMIN" },
    });
    await giveSystemRole(support.id, "support");
    const cookie = `access_token=${app.jwt.sign({ userId: support.id })}`;
    expect(
      (await app.inject({ method: "GET", url: "/admin/menus", headers: { cookie } })).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/admin/menus",
          headers: { cookie },
          payload: { slug: "x", name: "X" },
        })
      ).statusCode,
    ).toBe(403);
  });
});
