import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// deterministic in-memory menu cache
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

// T12.9 — full M12 e2e: build → nest → reorder → disable → fetch → cache → bust.

describe("M12 menu management e2e (T12.9)", () => {
  let app: FastifyInstance;
  let cookie: string;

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
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie });

  it("runs the whole lifecycle deterministically", async () => {
    // 1. create a menu
    const menu = (
      await app.inject({
        method: "POST",
        url: "/admin/menus",
        headers: H(),
        payload: { slug: "header", name: "Header", layout: "MEGA" },
      })
    ).json().menu;

    // 2. nest items: an external link + an internal with an uploaded icon
    const asset = await prisma.asset.create({
      data: {
        kind: "SVG",
        storageKey: "media/i.svg",
        mimeType: "image/svg+xml",
        sizeBytes: 10,
        originalName: "i.svg",
        checksum: "c1",
      },
    });
    const mkItem = (payload: object) =>
      app.inject({ method: "POST", url: `/admin/menus/${menu.id}/items`, headers: H(), payload });

    const shop = (await mkItem({ label: "Shop", href: "/shop", iconAssetId: asset.id })).json()
      .item;
    const bags = (await mkItem({ label: "Bags", href: "/shop/bags", parentId: shop.id })).json()
      .item;
    const shoes = (await mkItem({ label: "Shoes", href: "/shop/shoes", parentId: shop.id })).json()
      .item;
    await mkItem({
      label: "Instagram",
      linkType: "EXTERNAL",
      href: "https://instagram.com/example",
    });

    // 3. reorder Shop's children: Shoes before Bags
    const reordered = await app.inject({
      method: "PATCH",
      url: `/admin/menus/${menu.id}/items/reorder`,
      headers: H(),
      payload: { parentId: shop.id, orderedItemIds: [shoes.id, bags.id] },
    });
    expect(reordered.statusCode).toBe(200);

    // 4. disable one child
    await app.inject({
      method: "PATCH",
      url: `/admin/menus/${menu.id}/items/${bags.id}`,
      headers: H(),
      payload: { isActive: false },
    });

    // 5. public fetch by slug — tree, omission, icon resolution
    const pub1 = await app.inject({ method: "GET", url: "/menus/header" });
    expect(pub1.statusCode).toBe(200);
    const body = pub1.json();
    const shopNode = body.items.find((i: { label: string }) => i.label === "Shop");
    expect(shopNode.icon.url).toBe(`http://localhost:4000/media/${asset.id}`);
    expect(shopNode.children.map((c: { label: string }) => c.label)).toEqual(["Shoes"]); // Bags disabled
    const ig = body.items.find((i: { label: string }) => i.label === "Instagram");
    expect(ig.linkType).toBe("EXTERNAL");
    const etag = pub1.headers.etag as string;

    // 6. cache hit → a direct DB change is NOT reflected until a bust
    await prisma.menuItem.update({ where: { id: shoes.id }, data: { label: "Sneakers" } });
    const cached = await app.inject({ method: "GET", url: "/menus/header" });
    expect(
      cached.json().items.find((i: { label: string }) => i.label === "Shop").children[0].label,
    ).toBe("Shoes"); // stale (served from cache)
    // and revalidation returns 304 for the unchanged etag
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/menus/header",
          headers: { "if-none-match": etag },
        })
      ).statusCode,
    ).toBe(304);

    // 7. an admin edit busts the cache → fresh nav + new etag
    await app.inject({
      method: "PATCH",
      url: `/admin/menus/${menu.id}/items/${shoes.id}`,
      headers: H(),
      payload: { label: "Sneakers" },
    });
    const pub2 = await app.inject({ method: "GET", url: "/menus/header" });
    expect(
      pub2.json().items.find((i: { label: string }) => i.label === "Shop").children[0].label,
    ).toBe("Sneakers");
    expect(pub2.headers.etag).not.toBe(etag);
  });
});
