import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T12.3 — admin menu item CRUD (links, icon, config, disable) + tree guards.

describe("admin menu item CRUD (T12.3)", () => {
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
  const post = (mId: string, payload: object) =>
    app.inject({ method: "POST", url: `/admin/menus/${mId}/items`, headers: H(), payload });

  it("creates a top-level and a nested item; rejects a foreign parent and over-depth", async () => {
    const top = await post(menuId, { label: "Shop", href: "/shop" });
    expect(top.statusCode).toBe(201);
    const topId = top.json().item.id;

    const child = await post(menuId, { label: "Bags", href: "/shop/bags", parentId: topId });
    expect(child.statusCode).toBe(201);
    const childId = child.json().item.id;

    // level 3 (top→child→grandchild) is allowed; a 4th level is not.
    const grand = await post(menuId, { label: "Totes", href: "/x", parentId: childId });
    expect(grand.statusCode).toBe(201);
    const great = await post(menuId, {
      label: "Deep",
      href: "/y",
      parentId: grand.json().item.id,
    });
    expect(great.statusCode).toBe(400);

    // a parentId from a different menu is rejected
    const other = await prisma.menu.create({ data: { slug: "footer", name: "Footer" } });
    const otherItem = await prisma.menuItem.create({
      data: { menuId: other.id, label: "X", href: "/x" },
    });
    expect(
      (await post(menuId, { label: "Bad", href: "/z", parentId: otherItem.id })).statusCode,
    ).toBe(400);
  });

  it("validates link shape per linkType", async () => {
    // 422 since #939: a bad FIELD on this surface is one envelope,
    // `VALIDATION_FAILED` with `details.fields`, so the panel can mark it. The
    // endpoint scenarios in test/endpoint/admin/menus-and-items.test.ts assert
    // the field names; this walk asserts the status.
    expect((await post(menuId, { label: "NoHref", linkType: "INTERNAL" })).statusCode).toBe(422);
    expect((await post(menuId, { label: "NoHref", linkType: "EXTERNAL" })).statusCode).toBe(422);
    expect(
      (await post(menuId, { label: "Heading", linkType: "NONE", href: "/oops" })).statusCode,
    ).toBe(422);
    expect((await post(menuId, { label: "Heading", linkType: "NONE" })).statusCode).toBe(201);
    expect(
      (await post(menuId, { label: "Ext", linkType: "EXTERNAL", href: "https://x.com" }))
        .statusCode,
    ).toBe(201);
  });

  it("enforces the icon rules", async () => {
    // both sources at once → 422, naming both fields
    expect(
      (await post(menuId, { label: "I", href: "/i", iconSlug: "star", iconAssetId: "a1" }))
        .statusCode,
    ).toBe(422);
    // an asset the caller NAMED and that does not exist → 422 with the field,
    // never a 404: the resource this request addresses is the menu item (§6.3).
    expect(
      (await post(menuId, { label: "I", href: "/i", iconAssetId: "missing" })).statusCode,
    ).toBe(422);
    // a real asset → 201
    const asset = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: "media/icon.png",
        mimeType: "image/png",
        sizeBytes: 10,
        originalName: "icon.png",
        checksum: "abc",
      },
    });
    const ok = await post(menuId, { label: "I", href: "/i", iconAssetId: asset.id });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().item.iconAssetId).toBe(asset.id);
  });

  it("updates fields, disables, and reparents", async () => {
    const a = (await post(menuId, { label: "A", href: "/a" })).json().item;
    const b = (await post(menuId, { label: "B", href: "/b" })).json().item;

    const patch = await app.inject({
      method: "PATCH",
      url: `/admin/menus/${menuId}/items/${b.id}`,
      headers: H(),
      payload: { label: "B2", isActive: false, parentId: a.id },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().item).toMatchObject({ label: "B2", isActive: false });
    const stored = await prisma.menuItem.findUniqueOrThrow({ where: { id: b.id } });
    expect(stored.parentId).toBe(a.id);
    expect(stored.isActive).toBe(false);

    // a cycle (move A under its own descendant B) is rejected
    const cycle = await app.inject({
      method: "PATCH",
      url: `/admin/menus/${menuId}/items/${a.id}`,
      headers: H(),
      payload: { parentId: b.id },
    });
    expect(cycle.statusCode).toBe(400);
  });

  it("deletes an item and its descendants", async () => {
    const parent = (await post(menuId, { label: "P", linkType: "NONE" })).json().item;
    const child = (await post(menuId, { label: "C", href: "/c", parentId: parent.id })).json().item;

    const del = await app.inject({
      method: "DELETE",
      url: `/admin/menus/${menuId}/items/${parent.id}`,
      headers: H(),
    });
    expect(del.statusCode).toBe(204);
    expect(await prisma.menuItem.findUnique({ where: { id: child.id } })).toBeNull();
  });

  it("404s an item that doesn't belong to the menu; audits mutations; guards RBAC", async () => {
    const other = await prisma.menu.create({ data: { slug: "footer", name: "Footer" } });
    const otherItem = await prisma.menuItem.create({
      data: { menuId: other.id, label: "X", href: "/x" },
    });
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/admin/menus/${menuId}/items/${otherItem.id}`,
          headers: H(),
        })
      ).statusCode,
    ).toBe(404);

    const created = (await post(menuId, { label: "Audited", href: "/a" })).json().item;
    const actions = (await prisma.auditLog.findMany({ where: { targetType: "menu_item" } })).map(
      (a) => a.action,
    );
    expect(actions).toContain("menu_item.create");

    // a SUPPORT admin lacks menus:manage → 403
    const support = await prisma.user.create({
      data: { email: "s@x.com", role: "ADMIN" },
    });
    await giveSystemRole(support.id, "support");
    const cookie = `access_token=${app.jwt.sign({ userId: support.id })}`;
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/admin/menus/${menuId}/items/${created.id}`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("🔴 #349: a new label is not refused for an address stored under an older rule", async () => {
    const old = await prisma.menuItem.create({
      data: { menuId, label: "Old", linkType: "EXTERNAL", href: "http//typo.example" },
    });
    const patch = (payload: object) =>
      app.inject({
        method: "PATCH",
        url: `/admin/menus/${menuId}/items/${old.id}`,
        headers: H(),
        payload,
      });
    const renamed = await patch({ label: "New" });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(renamed.json().item).toMatchObject({ label: "New", href: "http//typo.example" });
    // The whole form sent back is no change of the address either.
    const form = { label: "Newer", linkType: "EXTERNAL", href: "http//typo.example" };
    expect((await patch(form)).statusCode).toBe(200);
    // A change of it is judged, and so is a change of what it is read as.
    expect((await patch({ href: "http//other.example" })).statusCode).toBe(422);
    expect((await patch({ linkType: "INTERNAL" })).statusCode).toBe(422);
  });
});
