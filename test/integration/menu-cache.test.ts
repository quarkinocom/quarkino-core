import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// The one in-memory Redis stand-in (#664) — a hand-rolled double here omitted
// `scan`, and a bust that calls it is swallowed by the cache's `catch {}`.
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T12.7 — Redis cache + invalidation on write + ETag.

describe("public menu cache (T12.7)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let menuId: string;
  let itemId: string;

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
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const menu = await prisma.menu.create({ data: { slug: "header", name: "Header" } });
    menuId = menu.id;
    itemId = (await prisma.menuItem.create({ data: { menuId, label: "Shop", href: "/shop" } })).id;
  });

  const getHeader = (headers: Record<string, string> = {}) =>
    app.inject({ method: "GET", url: "/menus/header", headers });

  it("serves a second read from cache (stale until busted)", async () => {
    const first = await getHeader();
    expect(first.json().items[0].label).toBe("Shop");
    expect(fakeRedis.store.has("menu:v2:header")).toBe(true);

    // Mutate directly in the DB, bypassing the admin path → no bust.
    await prisma.menuItem.update({ where: { id: itemId }, data: { label: "Changed" } });

    // Still served from cache → the stale label proves the cache is used.
    expect((await getHeader()).json().items[0].label).toBe("Shop");
  });

  it("invalidates the cache on an admin write (fresh nav immediately)", async () => {
    await getHeader(); // populate
    expect(fakeRedis.store.has("menu:v2:header")).toBe(true);

    const patch = await app.inject({
      method: "PATCH",
      url: `/admin/menus/${menuId}/items/${itemId}`,
      headers: { cookie: adminCookie },
      payload: { label: "Boutique" },
    });
    expect(patch.statusCode).toBe(200);
    expect(fakeRedis.store.has("menu:v2:header")).toBe(false); // busted

    expect((await getHeader()).json().items[0].label).toBe("Boutique");
  });

  it("supports ETag / 304 and the ETag changes when the menu changes", async () => {
    const first = await getHeader();
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();

    const revalidated = await getHeader({ "if-none-match": etag });
    expect(revalidated.statusCode).toBe(304);

    // change the menu (busts + new content) → new ETag, no more 304 for the old one
    await app.inject({
      method: "PATCH",
      url: `/admin/menus/${menuId}/items/${itemId}`,
      headers: { cookie: adminCookie },
      payload: { label: "Atelier" },
    });
    const after = await getHeader({ "if-none-match": etag });
    expect(after.statusCode).toBe(200);
    expect(after.headers.etag).not.toBe(etag);
  });
});
