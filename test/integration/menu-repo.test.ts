import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  createMenu,
  createMenuItem,
  deleteMenu,
  deleteMenuItem,
  findMenuBySlug,
  listItems,
  listMenusPage,
  reorderItems,
  updateMenu,
  updateMenuItem,
} from "../../src/repositories/menu/menu.repository.js";
import { composeFirstParty } from "../helpers/composition.js";

// A menu write states content.menu.changed, and the event catalogue is the modules': this file
// calls the repository with no app, so it composes them (M76 D76.4).
await composeFirstParty();

// T12.1 — Menu / MenuItem repository against real Postgres. Verifies the
// adjacency-list foundation: round-trip, unique slug, cascade deletes, and the
// icon-asset set-null relation.

async function makeAsset() {
  return prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey: `media/${Math.random().toString(36).slice(2)}.png`,
      mimeType: "image/png",
      sizeBytes: 128,
      originalName: "icon.png",
      checksum: Math.random().toString(36).slice(2),
    },
  });
}

describe("menu repository (T12.1)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("creates a menu + a 2-level item tree and reads it back ordered by sortOrder", async () => {
    const menu = await createMenu({ slug: "header", name: "Header", location: "header" });
    expect(menu.layout).toBe("STANDARD"); // default
    expect(menu.isActive).toBe(true);
    expect(menu.locale).toBeNull();

    const shop = await createMenuItem({
      menuId: menu.id,
      label: "Shop",
      linkType: "INTERNAL",
      href: "/shop",
    });
    // 🔴 #936: `sortOrder` is no longer an input. The create appends within the
    // PARENT, so "New in" is 0 and "Bags" is 1 by the order they are made in —
    // and `shop` is 0 among the roots, in a different scope. The read still has
    // to sort, which is what the assertion below is for.
    await createMenuItem({
      menuId: menu.id,
      parentId: shop.id,
      label: "New in",
      href: "/shop/new",
    });
    await createMenuItem({
      menuId: menu.id,
      parentId: shop.id,
      label: "Bags",
      href: "/shop/bags",
    });

    const items = await listItems(menu.id);
    expect(items).toHaveLength(3);
    expect(items.find((i) => i.id === shop.id)?.sortOrder).toBe(0);
    const children = items.filter((i) => i.parentId === shop.id);
    expect(children.map((c) => [c.label, c.sortOrder])).toEqual([
      ["New in", 0],
      ["Bags", 1],
    ]);
    expect(children.every((c) => c.menuId === menu.id)).toBe(true);
  });

  it("enforces a unique slug", async () => {
    await createMenu({ slug: "footer", name: "Footer" });
    await expect(createMenu({ slug: "footer", name: "Footer 2" })).rejects.toThrow();
  });

  it("updates mutable menu + item fields", async () => {
    const menu = await createMenu({ slug: "main", name: "Main" });
    const updated = await updateMenu(menu.id, { layout: "MEGA", isActive: false });
    expect(updated.layout).toBe("MEGA");
    expect(updated.isActive).toBe(false);
    expect(updated.slug).toBe("main"); // untouched

    const item = await createMenuItem({ menuId: menu.id, label: "About", href: "/about" });
    const editedItem = await updateMenuItem(item.id, { label: "About us", isActive: false });
    expect(editedItem.label).toBe("About us");
    expect(editedItem.isActive).toBe(false);
  });

  it("cascades: deleting a menu removes its items; deleting a parent removes its subtree", async () => {
    const menu = await createMenu({ slug: "nav", name: "Nav" });
    const parent = await createMenuItem({ menuId: menu.id, label: "Parent", linkType: "NONE" });
    const child = await createMenuItem({
      menuId: menu.id,
      parentId: parent.id,
      label: "Child",
      href: "/child",
    });

    await deleteMenuItem(parent.id);
    expect(await prisma.menuItem.findUnique({ where: { id: child.id } })).toBeNull();

    const other = await createMenuItem({ menuId: menu.id, label: "Other", href: "/other" });
    await deleteMenu(menu.id);
    expect(await prisma.menuItem.findUnique({ where: { id: other.id } })).toBeNull();
    expect(await findMenuBySlug("nav")).toBeNull();
  });

  it("set-nulls iconAssetId when the referenced asset is deleted", async () => {
    const menu = await createMenu({ slug: "iconic", name: "Iconic" });
    const asset = await makeAsset();
    const item = await createMenuItem({
      menuId: menu.id,
      label: "Home",
      href: "/",
      iconAssetId: asset.id,
    });
    expect(item.iconAssetId).toBe(asset.id);

    await prisma.asset.delete({ where: { id: asset.id } });
    const after = await prisma.menuItem.findUnique({ where: { id: item.id } });
    expect(after).not.toBeNull();
    expect(after?.iconAssetId).toBeNull();
  });

  it("reorders siblings transactionally, scoped to the menu", async () => {
    const menu = await createMenu({ slug: "reorder", name: "Reorder" });
    const a = await createMenuItem({ menuId: menu.id, label: "A", href: "/a" });
    const b = await createMenuItem({ menuId: menu.id, label: "B", href: "/b" });
    const c = await createMenuItem({ menuId: menu.id, label: "C", href: "/c" });
    // The create appends (#936), so these ARE 0,1,2 without being told — which
    // a test that only reorders cannot distinguish from the column default that
    // used to tie all three at 0.
    expect([a.sortOrder, b.sortOrder, c.sortOrder]).toEqual([0, 1, 2]);

    await reorderItems(menu.id, null, [c.id, a.id, b.id]);
    const items = await listItems(menu.id);
    const byId = new Map(items.map((i) => [i.id, i.sortOrder]));
    expect(byId.get(c.id)).toBe(0);
    expect(byId.get(a.id)).toBe(1);
    expect(byId.get(b.id)).toBe(2);

    // 🔴 #975: the sibling set is per PARENT, and the guard reads it here rather
    // than taking the service's word for it — so the parent is an argument now.
    // An id from another menu is refused outright; it used to update nothing and
    // still consume an index, which is how a foreign id shifted a whole level.
    const other = await createMenu({ slug: "other-menu", name: "Other" });
    const stray = await createMenuItem({ menuId: other.id, label: "S", href: "/s" });
    await expect(reorderItems(menu.id, null, [stray.id])).rejects.toMatchObject({
      messageKey: "menu.all_ids_must_be_existing_siblings",
    });
    expect((await prisma.menuItem.findUnique({ where: { id: stray.id } }))?.sortOrder).toBe(0);

    // And a subset of this menu's own items is refused too, which is the half
    // that used to renumber part of the level and leave the rest behind.
    await expect(reorderItems(menu.id, null, [a.id, b.id])).rejects.toMatchObject({
      statusCode: 400,
    });
    expect((await listItems(menu.id)).map((i) => i.id)).toEqual([c.id, a.id, b.id]);
  });

  it("lists menus in creation order, with the total across all pages", async () => {
    await createMenu({ slug: "first", name: "First" });
    await createMenu({ slug: "second", name: "Second" });
    const all = await listMenusPage({ skip: 0, take: 20 });
    expect(all.rows.map((m) => m.slug)).toEqual(["first", "second"]);
    expect(all.total).toBe(2);

    // `total` counts every matching row, never the length of the page (#531).
    const firstPage = await listMenusPage({ skip: 0, take: 1 });
    expect(firstPage.rows.map((m) => m.slug)).toEqual(["first"]);
    expect(firstPage.total).toBe(2);
  });
});
