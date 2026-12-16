import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// Deterministic, isolated menu cache (no live Redis, no cross-test bleed).
// The one in-memory Redis stand-in (#664) — the hand-rolled double here omitted
// `scan`, and a bust that calls it is swallowed by the cache's `catch {}`.
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T12.6 — public menu read (single + multi-slug), active tree, icon resolution.

describe("public menu read (T12.6)", () => {
  let app: FastifyInstance;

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
    fakeRedis.store.clear();
  });

  async function seedHeader() {
    const menu = await prisma.menu.create({
      data: { slug: "header", name: "Header", location: "header", layout: "MEGA" },
    });
    const shop = await prisma.menuItem.create({
      data: { menuId: menu.id, label: "Shop", href: "/shop", sortOrder: 0 },
    });
    await prisma.menuItem.create({
      data: { menuId: menu.id, parentId: shop.id, label: "Bags", href: "/shop/bags", sortOrder: 1 },
    });
    await prisma.menuItem.create({
      data: { menuId: menu.id, parentId: shop.id, label: "New", href: "/shop/new", sortOrder: 0 },
    });
    // a disabled item (with a child) must be omitted entirely
    const hidden = await prisma.menuItem.create({
      data: { menuId: menu.id, label: "Secret", href: "/secret", isActive: false, sortOrder: 1 },
    });
    await prisma.menuItem.create({
      data: { menuId: menu.id, parentId: hidden.id, label: "Sub", href: "/sub" },
    });
    return menu;
  }

  it("returns the nested active tree ordered by sortOrder, disabled items omitted", async () => {
    await seedHeader();
    const res = await app.inject({ method: "GET", url: "/menus/header" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("max-age");

    const body = res.json();
    expect(body).toMatchObject({ slug: "header", layout: "MEGA" });
    expect(body.items).toHaveLength(1); // "Secret" (disabled) omitted
    expect(body.items[0].label).toBe("Shop");
    expect(body.items[0].children.map((c: { label: string }) => c.label)).toEqual(["New", "Bags"]);
  });

  it("resolves icons: uploaded asset → /media url, slug → passthrough", async () => {
    const menu = await prisma.menu.create({ data: { slug: "icons", name: "Icons" } });
    const asset = await prisma.asset.create({
      data: {
        kind: "SVG",
        storageKey: "media/x.svg",
        mimeType: "image/svg+xml",
        sizeBytes: 10,
        originalName: "x.svg",
        checksum: "c1",
      },
    });
    await prisma.menuItem.create({
      data: { menuId: menu.id, label: "Home", href: "/", iconAssetId: asset.id, sortOrder: 0 },
    });
    await prisma.menuItem.create({
      data: { menuId: menu.id, label: "Star", href: "/star", iconSlug: "star", sortOrder: 1 },
    });

    const body = (await app.inject({ method: "GET", url: "/menus/icons" })).json();
    expect(body.items[0].icon.url).toBe(`http://localhost:4000/media/${asset.id}`);
    expect(body.items[1].icon).toEqual({ slug: "star" });
  });

  it("404s an unknown or inactive menu (single)", async () => {
    expect((await app.inject({ method: "GET", url: "/menus/nope" })).statusCode).toBe(404);
    await prisma.menu.create({ data: { slug: "off", name: "Off", isActive: false } });
    expect((await app.inject({ method: "GET", url: "/menus/off" })).statusCode).toBe(404);
  });

  it("returns several menus in one keyed payload; a missing slug is omitted (not 500)", async () => {
    await seedHeader();
    await prisma.menu.create({ data: { slug: "footer", name: "Footer" } });

    const res = await app.inject({ method: "GET", url: "/menus?slugs=header,footer,ghost" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(["footer", "header"]);
    expect(body.header.slug).toBe("header");
    expect(body.ghost).toBeUndefined();
  });
});
