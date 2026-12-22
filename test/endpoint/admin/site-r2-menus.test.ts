import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

let app: FastifyInstance;
let H: { cookie: string };

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  H = { cookie: (await asAdmin(app)).cookie! };
});

const call = (
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: Record<string, unknown>,
) => app.inject({ method, url, headers: H, ...(payload ? { payload } : {}) });

async function aMenu(slug = "footer") {
  const res = await call("POST", "/admin/menus", { slug, name: "Footer links" });
  expect(res.statusCode).toBe(201);
  return res.json().menu.id as string;
}
async function anItem(menuId: string, label: string, parentId?: string) {
  const res = await call("POST", `/admin/menus/${menuId}/items`, {
    label,
    linkType: "INTERNAL",
    href: `/${label.toLowerCase()}`,
    ...(parentId ? { parentId } : {}),
  });
  expect(res.statusCode).toBe(201);
  return res.json().item.id as string;
}

describe("PATCH /admin/menus/{id}/items/{itemId} — F-409: one patch is one write", () => {
  it("🔴 F-409: when the field write fails, the item is not moved either", async () => {
    const menuId = await aMenu();
    const parent = await anItem(menuId, "Parent");
    const child = await anItem(menuId, "Child");
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "menu_items" ADD CONSTRAINT "f409_probe" CHECK ("label" <> 'boom')`,
    );
    try {
      const res = await call("PATCH", `/admin/menus/${menuId}/items/${child}`, {
        parentId: parent,
        label: "boom",
      });
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      const row = await prisma.menuItem.findUniqueOrThrow({ where: { id: child } });
      expect(row.parentId, "the move was applied although the same patch failed").toBeNull();
      expect(row.label).toBe("Child");
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "menu_items" DROP CONSTRAINT "f409_probe"`);
    }
  });

  it("a move with other fields applies both", async () => {
    const menuId = await aMenu();
    const parent = await anItem(menuId, "Parent");
    const child = await anItem(menuId, "Child");
    const res = await call("PATCH", `/admin/menus/${menuId}/items/${child}`, {
      parentId: parent,
      label: "Renamed",
    });
    expect(res.statusCode).toBe(200);
    const row = await prisma.menuItem.findUniqueOrThrow({ where: { id: child } });
    expect(row.parentId).toBe(parent);
    expect(row.label).toBe("Renamed");
  });
});

describe("PATCH /admin/menus/{id}/items/reorder and DELETE /admin/menus/{id} — F-620, F-621", () => {
  it("🔴 F-620: the reorder is audited against the menu, with the ordered ids", async () => {
    const menuId = await aMenu();
    const a = await anItem(menuId, "A");
    const b = await anItem(menuId, "B");
    const res = await call("PATCH", `/admin/menus/${menuId}/items/reorder`, {
      orderedItemIds: [b, a],
    });
    expect(res.statusCode).toBe(200);
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "menu_item.reorder" } });
    expect(row.targetType).toBe("menu");
    expect(row.targetId).toBe(menuId);
    expect(row.metadata).toMatchObject({ orderedItemIds: [b, a], parentId: null });
  });

  it("🔴 F-621: the audit row of a deleted menu names it", async () => {
    const menuId = await aMenu("footer");
    const res = await call("DELETE", `/admin/menus/${menuId}`);
    expect(res.statusCode).toBe(204);
    const row = await prisma.auditLog.findFirstOrThrow({
      where: { action: "menu.delete", targetId: menuId },
    });
    expect(row.metadata).toMatchObject({ slug: "footer", name: "Footer links" });
  });
});
